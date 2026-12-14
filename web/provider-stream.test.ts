import {describe,expect,it,vi} from "vitest";
import {collectProviderStream,type ProviderStreamProtocol} from "../shared/provider-stream";
import {billingUsage,tokenCost} from "../shared/token-billing";
import {streamFrames} from "../shared/stream-frames";
import {executionReporter,readExecutionResponse} from "../shared/execution-stream-client";
import {reduceExecution,type ExecutionEvent,type ProviderStreamEvent} from "../shared/execution-events";

function fixture(content:string, mime:string, split=false) {
  const bytes=new TextEncoder().encode(content);
  return new Response(new ReadableStream({
    start(controller) {
      if(split) for(const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      else controller.enqueue(bytes);
      controller.close();
    },
  }),{headers:{"content-type":mime}});
}
const sse = (...records:unknown[])=>records.map(record=>"data: "+(record==="[DONE]"?record:JSON.stringify(record))+"\r\n\r\n").join("");

function coalesced(protocol:ProviderStreamProtocol) {
  if (protocol === "responses") return fixture(sse(
    {type:"response.output_text.delta",delta:"first"},
    {usage:{input_tokens:40,output_tokens:10}},
    {type:"response.output_text.delta",delta:"last"},
    {type:"response.completed",response:{status:"completed",output:[{type:"message",content:[{type:"output_text",text:"firstlast"}]}]}},
  ),"text/event-stream");
  if (protocol === "chat") return fixture(sse(
    {choices:[{index:0,delta:{content:"first"}}]},
    {usage:{prompt_tokens:40,completion_tokens:10}},
    {choices:[{index:0,delta:{content:"last"},finish_reason:"stop"}]},"[DONE]",
  ),"text/event-stream");
  return fixture([
    {model:"fixture",message:{content:"first"}},
    {model:"fixture",prompt_eval_count:40,eval_count:10},
    {model:"fixture",message:{content:"last"},done:true},
  ].map(row=>JSON.stringify(row)).join("\n"),"application/x-ndjson");
}

describe.each(["responses","chat","ollama"] as const)("coalesced %s frames",protocol=>{
  it.each(["text-delta","usage"] as const)("stops after %s before later text and buffered success",async stopOn=>{
    const controller=new AbortController();
    const events:ProviderStreamEvent[]=[];
    const result=await collectProviderStream(coalesced(protocol),protocol,{text:true,onEvent(event){
      events.push(event);
      if(event.type===stopOn) controller.abort();
    }},controller.signal);
    expect(result.status).toBe(409);
    expect(events.map(event=>event.type)).toEqual(stopOn==="usage"?["text-delta","usage"]:["text-delta"]);
    expect(events[0]).toEqual({type:"text-delta",text:"first"});
    const body=await result.json();
    if(stopOn==="text-delta") expect(body).toEqual({error:"Provider stream did not complete.",...(protocol==="ollama" && {model:"fixture"})});
    else expect(body).toMatchObject(protocol==="ollama" ? {prompt_eval_count:40,eval_count:10} : {
      usage:protocol==="responses" ? {input_tokens:40,output_tokens:10} : {prompt_tokens:40,completion_tokens:10},
    });
  });

  it("preserves a terminal accepted before cancellation",async()=>{
    const controller=new AbortController();
    const result=await collectProviderStream(coalesced(protocol),protocol,{},controller.signal);
    controller.abort();
    expect(result.status).toBe(200);
    expect(await result.text()).toContain("firstlast");
  });
});

it.each(["responses","ollama"] as const)("retains usage but rejects %s success when its terminal receipt triggers Stop",async protocol=>{
  const controller=new AbortController();
  const body = protocol === "responses"
    ? fixture(sse({type:"response.completed",response:{status:"completed",usage:{input_tokens:1,output_tokens:2},output:[]}}),"text/event-stream")
    : fixture(JSON.stringify({model:"fixture",message:{content:"late"},prompt_eval_count:1,eval_count:2,done:true}),"application/x-ndjson");
  const observed:ProviderStreamEvent[]=[];
  const result=await collectProviderStream(body,protocol,{text:true,onEvent(event){observed.push(event);controller.abort();}},controller.signal);
  expect(result.status).toBe(409);
  expect(observed.map(event=>event.type)).toEqual(["usage"]);
  expect(await result.json()).toMatchObject(protocol === "responses" ? {usage:{input_tokens:1,output_tokens:2}} : {prompt_eval_count:1,eval_count:2});
});

describe("native provider streaming",()=>{
  it("decodes split utf8 and CRLF with multi-line and multi-event SSE data",async()=>{
    const response=fixture(": comment\r\ndata: hé\r\ndata: 世界\r\n\r\ndata: next\r\n\r\n","text/event-stream",true);
    const frames=[];
    for await(const value of streamFrames(response.body!,"sse"))frames.push(value);
    expect(frames).toEqual(["hé\n世界","next"]);
  });

  it("publishes Responses text only and keeps usage rather than reasoning",async()=>{
    const events:ProviderStreamEvent[]=[];
    const result=await collectProviderStream(fixture(sse(
      {type:"response.reasoning_summary_text.delta",delta:"secret reasoning"},
      {type:"response.output_text.delta",delta:"Hello"},
      {type:"response.completed",response:{status:"completed",model:"gpt-test",usage:{input_tokens:6,output_tokens:2},
        output:[{type:"reasoning",summary:[{text:"private"}]},{type:"message",content:[{type:"output_text",text:"Hello"}]}]}},
    ),"text/event-stream"),"responses",{text:true,onEvent:e=>{events.push(e);}});
    expect(await result.json()).toMatchObject({usage:{input_tokens:6,output_tokens:2},output:[{type:"message"}]});
    expect(events.filter(e=>e.type==="text-delta")).toEqual([{type:"text-delta",text:"Hello"}]);
    expect(JSON.stringify(events)).not.toContain("reasoning");
  });

  it("assembles Console tool calls privately and retains one final cumulative usage snapshot",async()=>{
    const events:ProviderStreamEvent[]=[];
    const token=(delta:unknown,finish_reason?:string)=>({choices:[{index:0,delta,finish_reason}]});
    const result=await collectProviderStream(fixture(sse(
      token({tool_calls:[{index:0,id:"call",function:{name:"lookup",arguments:'{"q":'}}]}),
      token({tool_calls:[{index:0,function:{arguments:'"private"}'}}]}),
      token({},"tool_calls"),{choices:[],usage:{prompt_tokens:10,completion_tokens:2}},"[DONE]",
    ),"text/event-stream",true),"chat",{text:false,onEvent:e=>{events.push(e);}});
    expect((await result.json()).choices[0].message.tool_calls[0].function).toEqual({name:"lookup",arguments:'{"q":"private"}'});
    expect(events).toEqual([{type:"usage",receipt:{usage:{prompt_tokens:10,completion_tokens:2},model:undefined,service_tier:undefined}}]);
  });

  it("rejects incomplete tools and preserves known failed stream usage",async()=>{
    const result=await collectProviderStream(fixture(sse({
      model:"test",usage:{prompt_tokens:15},choices:[{index:0,delta:{tool_calls:[{index:0,id:"x",function:{name:"tool",arguments:'{"x":'}}]},finish_reason:"tool_calls"}],
    },"[DONE]"),"text/event-stream"),"chat",{});
    expect(result.ok).toBe(false);
    expect(await result.json()).toMatchObject({usage:{prompt_tokens:15}});
  });

  it("collects Ollama NDJSON, including a final frame with no trailing newline",async()=>{
    const input=[{model:"model",message:{content:"é"},done:false,prompt_eval_count:7},{model:"model",message:{content:"雪"},done:true,done_reason:"stop",eval_count:3}];
    const response=await collectProviderStream(fixture(input.map(r=>JSON.stringify(r)).join("\n"),"application/x-ndjson",true),"ollama",{});
    expect(await response.json()).toMatchObject({model:"model",done:true,message:{content:"é雪"},prompt_eval_count:7,eval_count:3});
  });

  it("redacts a credential split across native text frames before emitting",async()=>{
    const output:string[]=[];
    const secret="synthetic-private";
    const response=await collectProviderStream(fixture(sse(
      {type:"response.output_text.delta",delta:"Hello synthetic-"},
      {type:"response.output_text.delta",delta:"private!"},
      {type:"response.completed",response:{status:"completed",output:[{type:"message",content:[{type:"output_text",text:"Hello "+secret+"!"}]}]}},
    ),"text/event-stream"),"responses",{text:true,onEvent:e=>{if(e.type==="text-delta")output.push(e.text);}},undefined,secret);
    expect(output.join("")).toBe("Hello [redacted]!");
    expect(await response.text()).not.toContain(secret);
  });

  it("aborts an upstream reader after receiving a known receipt",async()=>{
    const controller=new AbortController();
    let closed=false;
    const response=new Response(new ReadableStream({
      start(stream){stream.enqueue(new TextEncoder().encode(sse({choices:[],usage:{prompt_tokens:4}})));},
      cancel(){closed=true;},
    }),{headers:{"content-type":"text/event-stream"}});
    const final=await collectProviderStream(response,"chat",{onEvent(){controller.abort();}},controller.signal);
    expect(closed).toBe(true);
    expect(final.status).toBe(409);
    expect(await final.json()).toMatchObject({usage:{prompt_tokens:4}});
  });

  it("does not publish provider events when cancelled before consuming a frame",async()=>{
    const emitted:ProviderStreamEvent[]=[];
    const response=fixture(sse({type:"response.output_text.delta",delta:"uncommitted"}),"text/event-stream");
    const final=await collectProviderStream(response,"responses",{text:true,onEvent:e=>{emitted.push(e);}},AbortSignal.abort());
    expect(final.status).toBe(409);
    expect(emitted).toEqual([]);
  });

  it("rejects oversized frames and unexpected buffered upstream responses",async()=>{
    const oversized=fixture("data: 12345\n\n","text/event-stream");
    await expect(streamFrames(oversized.body!,"sse",undefined,4).next()).rejects.toThrow(/limit/);
    expect((await collectProviderStream(Response.json({choices:[]}),"chat",{})).status).toBe(502);
  });

  it.each([false,true])("releases an open wrong-MIME body and preserves 502 even when cleanup rejects (%s)",async rejects=>{
    const cancel=vi.fn(async()=>{if(rejects) throw Error("Synthetic cleanup failure");});
    const upstream=new Response(new ReadableStream({cancel}),{headers:{"content-type":"application/json"}});
    const result=await collectProviderStream(upstream,"responses",{});
    expect(cancel).toHaveBeenCalledOnce();
    expect(result.status).toBe(502);
    expect(await result.json()).toEqual({error:"Provider did not return the requested native stream."});
  });

  it("leaves non-2xx bodies available for the caller",async()=>{
    const cancel=vi.fn();
    const upstream=new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{"error":"busy"}'));c.close();},cancel}),{status:429});
    expect(await collectProviderStream(upstream,"chat",{})).toBe(upstream);
    expect(await upstream.json()).toEqual({error:"busy"});
    expect(cancel).not.toHaveBeenCalled();
  });

  it.each([false,true])("releases the frame reader after EOF or a source error (%s)",async fails=>{
    const body=new ReadableStream<Uint8Array>({start(c){
      if(fails) c.error(Error("Synthetic upstream error"));
      else {c.enqueue(new TextEncoder().encode('{"message":1}\n'));c.close();}
    }});
    const consume=async()=>{for await(const frame of streamFrames(body,"ndjson"))expect(frame).toBe('{"message":1}');};
    if(fails) await expect(consume()).rejects.toThrow("Synthetic upstream error");
    else await consume();
    expect(body.locked).toBe(false);
  });
});

it.each(["success","failure","cancel"] as const)("retains partial cumulative billing details on %s",async terminal=>{
  const controller=new AbortController();
  const original={prompt_tokens:100,completion_tokens:10,prompt_tokens_details:{cached_tokens:80},completion_tokens_details:{reasoning_tokens:4}};
  const updates={prompt_tokens:100,prompt_tokens_details:{cache_write_tokens:0,cached_tokens:null},completion_tokens_details:{reasoning_tokens:0},ignored:{private:9}};
  const result=await collectProviderStream(fixture(sse(
    {usage:original,choices:[{index:0,delta:{content:"answer"}}]},
    {usage:updates,choices:[{index:0,delta:{},finish_reason:"stop"}]},
    terminal==="failure" ? {error:"synthetic"} : "[DONE]",
  ),"text/event-stream"),"chat",{onEvent(event){
    if(terminal==="cancel" && event.type==="usage" && (event.receipt as {usage?:{completion_tokens_details?:{reasoning_tokens?:number}}}).usage?.completion_tokens_details?.reasoning_tokens===0) controller.abort();
  }},controller.signal);
  expect(result.status).toBe({success:200,failure:502,cancel:409}[terminal]);
  const {usage}=await result.json();
  expect(usage).toEqual({prompt_tokens:100,completion_tokens:10,prompt_tokens_details:{cached_tokens:80,cache_write_tokens:0},completion_tokens_details:{reasoning_tokens:0}});
  const normalized=billingUsage("openai",usage);
  expect(tokenCost(normalized,{currency:"USD",inputPerMillion:2,outputPerMillion:4,cachedInputPerMillion:1,source:"openai-model-page",asOf:"synthetic"})).toBeCloseTo(.00016,10);
});

it("preserves OpenCode billing buckets and starts the next attempt with unknown counters",async()=>{
  const invoke=(...frames:unknown[])=>collectProviderStream(fixture(sse(...frames,"[DONE]"),"text/event-stream"),"chat",{});
  const finish={choices:[{index:0,delta:{content:"answer"},finish_reason:"stop"}]};
  const first=await invoke({usage:{opencode:{estimated:true,tokens:{input:7,output:3,cache_read:80,cache_write_5m:5,cache_write_1h:2,reasoning:1}}}},
    {...finish,usage:{cost:0,opencode:{estimated:false,tokens:{cache_write_5m:0}}}});
  const {usage}=await first.json();
  expect(usage).toEqual({cost:0,opencode:{estimated:false,tokens:{input:7,output:3,cache_read:80,cache_write_5m:0,cache_write_1h:2,reasoning:1}}});
  expect(billingUsage("opencode-console",usage)).toMatchObject({input:89,output:3,cachedInput:80,cacheWriteInput:2,reasoning:1});
  const next=await invoke({...finish,usage:{opencode:{tokens:{output:4}}}});
  expect((await next.json()).usage).toEqual({opencode:{tokens:{output:4}}});
});

it("resets a failed attempt and never appends old text to the next receipt",async()=>{
  const events:ExecutionEvent[]=[];
  const emit=executionReporter(e=>events.push(e),"run");
  emit({type:"started"});
  const one={operationId:"model",attemptId:"one"},two={...one,attemptId:"two"};
  emit({type:"attempt-reset"},one);emit({type:"text-delta",text:"old"},one);
  emit({type:"attempt-reset"},two);emit({type:"text-delta",text:"late"},one);
  emit({type:"text-delta",text:"new"},two);emit({type:"usage",input:5},two);emit({type:"usage",input:8},two);
  emit({type:"usage",input:99},one);
  const state=events.reduce<ReturnType<typeof reduceExecution>|undefined>(reduceExecution,undefined);
  expect(state).toMatchObject({text:"new",usage:{input:8}});
  await expect(readExecutionResponse(fixture(sse(...events),"text/event-stream"),{onEvent:()=>{}})).rejects.toThrow(/disconnected/);
  const buffered=Response.json({status:"completed"});
  expect(await (await readExecutionResponse(buffered,{onEvent:()=>{}})).json()).toEqual({status:"completed"});
});

it.each(["sessionId","runId"] as const)("rejects a Chat stream frame with the wrong %s before forwarding it",async field=>{
  const scope={sessionId:"chat-a",runId:"turn-a"};
  const started={...scope,version:1,type:"started",sequence:1};
  const terminal={...scope,[field]:"other",version:1,type:"completed",sequence:2,result:{status:"completed"}};
  const events:ExecutionEvent[]=[];
  await expect(readExecutionResponse(fixture(sse(started,terminal),"text/event-stream"),{
    scope,onEvent:event=>events.push(event),
  })).rejects.toThrow(/different conversation or turn|sequence is invalid/);
  expect(events).toEqual([started]);
});

it("keeps progress owned by one session and turn even if a late terminal arrives with a newer sequence",()=>{
  const started={version:1 as const,runId:"turn-a",sessionId:"chat-a",type:"started" as const,sequence:1};
  const state=reduceExecution(undefined,started);
  const own=reduceExecution(state,{...started,type:"text-delta",text:"Own text",sequence:2});
  expect(reduceExecution(own,{...started,runId:"turn-b",sessionId:"chat-b",type:"completed",result:null,sequence:5})).toBe(own);
  expect(reduceExecution(own,{...started,type:"stage",stage:"queued",sequence:3})).toMatchObject({stage:"queued",text:""});
});
