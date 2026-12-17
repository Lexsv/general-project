import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {streamFrames} from "../shared/stream-frames.ts";
import {createSessionServer} from "../tests/admin-server.mjs";

const model = "fixture:small";
const local = "http://127.0.0.1:11434";
const question = {provider:"ollama",model,question:"Say hello",enabled:false};
const frame = (content, done=false) => JSON.stringify({
  model, message:{role:"assistant",content,thinking:"private reasoning"}, done,
  ...(done && {done_reason:"stop",prompt_eval_count:21,eval_count:3}),
}) + "\n";
const encode = new TextEncoder();

async function fixture(t, chat, answer = "Hello locally.", options = {}) {
  const directory = await mkdtemp(join(tmpdir(),"execution-stream-"));
  const requests = [];
  const server = createSessionServer(join(directory,"sessions.db"),{
    dataDir:directory, ollamaBaseUrl:local, ...options,
    credentialStore:{status:async()=>true,read:async()=>"synthetic-fixture-key"},
    fetcher:async (url,options) => {
      assert.equal(url,"https://api.openai.com/v1/responses");
      const request=JSON.parse(options.body);
      requests.push(request);
      const review=JSON.stringify(request.input).includes("Independently review");
      const memory=request.text?.format?.name==="memory_proposal_v1";
      const detector=request.text?.format?.name==="persistent_instruction_operations";
      const content=detector ? JSON.stringify({operations:[]}) : review ? JSON.stringify({decision:"allow",ruleId:null}) : memory
        ? JSON.stringify({version:1,facts:[],topic:{kind:"dialogue"}}) : answer;
      const result={id:"fixture",status:"completed",model:request.model,text:request.text,
        output:[{type:"message",content:[{type:"output_text",text:content}]}],
        usage:{input_tokens:21,output_tokens:3}};
      if(!request.stream) return Response.json(result);
      const events=[{type:"response.output_text.delta",delta:content},{type:"response.completed",response:result}];
      return new Response(events.map(e=>"data: "+JSON.stringify(e)+"\n\n").join(""),{headers:{"content-type":"text/event-stream"}});
    },
    ollamaFetch:async (url,options) => {
      const resource=new URL(url);
      assert.equal(resource.origin,local);
      if(resource.pathname==="/api/tags") return Response.json({models:[{name:model,digest:"fixture"}]});
      if(resource.pathname==="/api/show") return Response.json({capabilities:["completion"],model_info:{
        "general.architecture":"fixture","fixture.context_length":32768,
      }});
      assert.equal(resource.pathname,"/api/chat");
      const request=JSON.parse(options.body);
      requests.push(request);
      if(!request.stream) return Response.json(JSON.parse(frame("Hello locally.",true)));
      return chat(request,options.signal);
    },
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async () => {
    const closed=once(server,"close");
    server.close();
    server.closeAllConnections();
    await closed;
    await rm(directory,{recursive:true,force:true});
  });
  const base="http://127.0.0.1:"+server.address().port;
  const post=(path,body,{stream=true,ui="knowledge",signal}={}) => fetch(base+path,{
    method:"POST",headers:{"content-type":"application/json","X-Day18-UI":ui,...(stream && {accept:"text/event-stream"})},
    body:JSON.stringify(body),signal:signal ?? AbortSignal.timeout(5000),
  });
  return {post,requests,base};
}

function native(start) {
  return new Response(new ReadableStream({start}),{headers:{"content-type":"application/x-ndjson"}});
}

test("Q&A receives actual progressive deltas and usage, while the same route still accepts JSON clients", async t => {
  let upstream;
  const f=await fixture(t,()=>native(controller=>{
    upstream=controller;
    controller.enqueue(encode.encode(frame("Hello ")));
  }));
  const response=await f.post("/api/knowledge/answer",question);
  assert.match(response.headers.get("content-type"),/text\/event-stream/);
  const events=streamFrames(response.body,"sse");
  const prefix=[];
  for await (const raw of events) {
    const event=JSON.parse(raw);
    prefix.push(event);
    if(event.type==="text-delta" && !prefix.slice(0,-1).some(e=>e.type==="text-delta")){
      assert.equal(event.text,"Hello ");
      upstream.enqueue(encode.encode(frame("locally.",true)));
      upstream.close();
    }
    if(event.type==="completed") break;
  }
  assert.equal(prefix[0].type,"started");
  assert.equal(prefix.at(-1).result.answer,"Hello locally.");
  assert.ok(prefix.some(e=>e.type==="usage" && e.input===21 && e.output===3));
  assert.ok(!JSON.stringify(prefix).includes("private reasoning"));
  assert.deepEqual(prefix.map(e=>e.sequence),prefix.map((_,i)=>i+1));
  const json=await f.post("/api/knowledge/answer",question,{stream:false});
  assert.match(json.headers.get("content-type"),/application\/json/);
  assert.equal((await json.json()).answer,"Hello locally.");
  assert.deepEqual(f.requests.map(r=>r.stream),[true,false]);
});

test("disconnect aborts the provider after a provisional delta without redispatch", async t => {
  const stopped=Promise.withResolvers();
  const f=await fixture(t,(_body,signal)=>native(controller=>{
    signal.addEventListener("abort",()=>stopped.resolve(),{once:true});
    controller.enqueue(encode.encode(frame("Uncommitted")));
  }));
  const controller=new AbortController();
  const response=await f.post("/api/knowledge/answer",question,{signal:controller.signal});
  for await (const raw of streamFrames(response.body,"sse")) {
    if(JSON.parse(raw).type==="text-delta"){
      controller.abort();
      break;
    }
  }
  await Promise.race([stopped.promise,once(AbortSignal.timeout(1500),"abort").then(()=>assert.fail("Provider was not aborted"))]);
  assert.equal(f.requests.length,1);
});

test("guarded Chat persists final content while restriction-protected text stays off provisional events", async t => {
  const f=await fixture(t,()=>assert.fail("Unexpected Ollama request"),"Hello from Instagram.");
  const creation=await f.post("/api/week3/sessions",{},{stream:false});
  assert.equal(creation.status,201);
  const {id}=await creation.json();
  const restriction=await f.post("/api/week3/sessions/"+id+"/invariants",
    {text:"Never mention Instagram.",enabled:true},{stream:false});
  assert.equal(restriction.status,201);
  const response=await f.post("/api/week4/sessions/"+id+"/invariant-turn",
    {provider:"openai",model:"gpt-5.6-luna",question:question.question,execute:true,turnId:randomUUID()},{ui:"execute"});
  if(!response.headers.get("content-type")?.includes("text/event-stream"))
    assert.fail(await response.text());
  const events=[];
  for await (const raw of streamFrames(response.body,"sse")) events.push(JSON.parse(raw));
  assert.equal(events.at(-1).type,"completed",JSON.stringify(events));
  assert.equal(events.at(-1).result.status,"completed");
  assert.ok(f.requests.some(r=>r.stream===true));
  assert.ok(events.some(e=>e.type==="stage" && e.stage==="validation"));
  assert.ok(events.every(e=>e.type!=="text-delta"));
  assert.ok(!JSON.stringify(events).includes("Instagram"));
  const history=await (await fetch(f.base+"/api/week3/sessions/"+id+"/events")).json();
  const assistants=history.filter(e=>e.type==="message" && e.payload.role==="assistant");
  assert.equal(assistants.length,1);
  assert.match(assistants[0].payload.text,/Hello from/);
  assert.doesNotMatch(assistants[0].payload.text,/Instagram/);
});

test("ordinary Chat publishes answer text without exposing its internal memory proposal", async t => {
  const f=await fixture(t,()=>assert.fail("Unexpected Ollama request"));
  const creation=await f.post("/api/week3/sessions",{},{stream:false});
  const {id}=await creation.json();
  const turnId=randomUUID();
  const response=await f.post("/api/week4/sessions/"+id+"/invariant-turn",{
    provider:"openai",model:"gpt-5.6-luna",question:"Say hello",execute:true,turnId,
  },{ui:"execute"});
  const events=[];
  for await (const raw of streamFrames(response.body,"sse")) events.push(JSON.parse(raw));
  assert.equal(events.at(-1).type,"completed",JSON.stringify(events));
  assert.ok(events.every(e=>e.sessionId===id && e.runId===turnId));
  assert.deepEqual(events.filter(e=>e.type==="text-delta").map(e=>e.text),["Hello locally."],
    JSON.stringify(f.requests.map(r=>({stream:r.stream,tools:r.tools?.map(tool=>tool.name),schema:r.text?.format?.name}))));
  assert.ok(f.requests.some(r=>r.text?.format?.name==="memory_proposal_v1"));
});

test("daily denial reaches Chat and Q&A stream terminals without provider retries", async t=>{
  const f=await fixture(t,()=>assert.fail(),undefined,{admission:{requests:0}});
  const {id}=await (await f.post("/api/week3/sessions",{},{stream:false})).json();
  const chat=()=>f.post("/api/week4/sessions/"+id+"/invariant-turn",{
    provider:"openai", model:"gpt-5.6-luna",question:"test",turnId:randomUUID(),execute:true,
  },{ui:"execute"});
  for (const response of [await chat(),await f.post("/api/knowledge/answer",question)]) {
    const events=[];
    for await (const raw of streamFrames(response.body,"sse")) events.push(JSON.parse(raw));
    const last=events.at(-1);
    assert.equal(last.status,403,JSON.stringify(last));
    assert.equal(last.receipt.limitCode,"daily_requests");
    assert.match(last.message,/profile request limit/);
  }
  assert.equal(f.requests.length,0);
});

test("profile Chat, memory and detector share one user allowance across sessions and leave General available",async t=>{
  const f=await fixture(t,()=>assert.fail(),undefined,{admission:{requests:1,dailyUsd:5},
    instructionDetector:{providerId:"openai",model:"gpt-5.6-terra"}});
  const profile=await (await f.post("/api/users",{name:"Fixture",habits:"Brief."},{stream:false})).json();
  assert.ok(profile.id);
  const turn=async profileId=>{
    const {id}=await (await f.post("/api/week3/sessions",{profileId},{stream:false})).json();
    return f.post("/api/week4/sessions/"+id+"/invariant-turn",{
      provider:"openai",model:"gpt-5.6-luna",question:"test",turnId:randomUUID(),execute:true,
    },{stream:false,ui:"execute"});
  };
  const first=await turn(profile.id);
  assert.equal(first.status,200,JSON.stringify(await first.json()).slice(0,250));
  assert.ok(f.requests.some(r=>r.text?.format?.name==="persistent_instruction_operations"));
  assert.ok(f.requests.every(r=>r.max_output_tokens>0));
  const count=f.requests.length;
  const second=await turn(profile.id);
  assert.equal(second.status,403);
  assert.equal((await second.json()).limitCode,"daily_requests");
  assert.equal(f.requests.length,count);
  assert.equal((await turn(undefined)).status,200);
});
