import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { estimateContextInput } from "../shared/token-meter.ts";
import { createSessionServer } from "../tests/admin-server.mjs";
import { remote, start, stop } from "./test-fixtures/mcp-peer.mjs";

test("connected dialogue survives a large dependent workflow and restoration without duplicating the write", async t => {
  const model = "gpt-5.6-terra";
  const question = "Use the review guide to create one fixture board, verify it, and return its link.";
  const followUp = "Which board did we verify?";
  const prior = "Use the blue review queue.";
  const summary = "The fixture team reviews diagrams.";
  const fact = { subject: "Project", attribute: "name", value: "Cedar", status: "confirmed", sources: ["fixture"] };
  const url = "https://fixture.invalid/boards/17";
  const guide = "Fixture guide paragraph. ".repeat(800);
  const templates = Array.from({length:48}, (_, i) => ({
    index:i, resource:{identifiers:{templateId:"template-"+i}}, description:"Review layout for fixture group "+i,
  }));
  const peer = await remote(t);
  const calls = [];
  peer.state.pages = [["read_guide", "create_board", "verify_board", "unrelated"].map(name => ({
    name, description: name, inputSchema: { type: "object", additionalProperties: false,
      properties: { id: { type: "string" } }, required: ["id"] },
  }))];
  peer.state.execute = ({name, arguments: args}) => {
    calls.push([name, args.id]);
    const result = name === "read_guide" ? { catalog:{templates}, selected:8 } : { data:{result:{id:"board-17",url}} };
    const content = [{type:"text",text:JSON.stringify(result)}];
    if (name === "read_guide") content.push({type:"text",text:guide}, {type:"text",text:"Verify the board using its returned identifier."});
    return { structuredContent: result, content };
  };
  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  const metrics = [];
  const directory = await mkdtemp(join(tmpdir(), "d20-mcp-memory-"));
  const options = {
    executionOptions: { readMcpPolicy: () => [] },
    credentialStore: { status: async () => true, read: async () => "fixture-only" },
    fetcher: async (_url, {body}) => {
      const request = JSON.parse(body);
      const messages = request.input;
      if (messages.some(m => m.content === followUp)) {
        assert.ok(messages.some(m => m.role === "assistant" && m.content === "Verified "+url));
        assert.ok(messages.some(m => m.content?.includes(summary)));
        assert.ok(messages.some(m => m.content?.includes(fact.value)));
        assert.ok(!body.includes(guide));
        return Response.json({model,output:[{type:"message",content:[{type:"output_text",text:url}]}]});
      }
      const args = messages.filter(m => m.type === "function_call");
      const results = messages.filter(m => m.type === "function_call_output");
      assert.deepEqual(args.map(m => m.call_id), results.map(m => m.call_id));
      const stages = ["read_guide", "create_board", "verify_board"];
      const previous = results.length ? JSON.parse(results.at(-1).output).output.structuredContent : undefined;
      const name = stages[results.length];
      const output = name ? { type: "function_call", name: request.tools.find(tool => tool.description.startsWith("Context fixture / "+name+"\n")).name,
        call_id: "step-"+results.length, arguments: JSON.stringify({id: previous?.catalog
          ? previous.catalog.templates[previous.selected].resource.identifiers.templateId : previous?.data.result.id ?? "guide-1"}) }
        : { type: "message", content: [{type: "output_text", text: "Verified "+previous.data.result.url}] };
      const memory = messages.filter(m => m.content?.includes(summary) || m.content?.includes(fact.value));
      assert.equal(memory.length, 2);
      const history = messages.filter(m => m.content === prior);
      assert.equal(history.length, 1);
      assert.equal(messages.filter(m => m.content === question).length, 1);
      let uncompressedBytes = bytes(request);
      if (results.length) {
        const read = JSON.parse(results[0].output);
        assert.equal(read.outcome,"Success");
        const [mirror, repeated, instructions] = read.output.content;
        assert.deepEqual(mirror.textRepresentation,{jsonOf:"output.structuredContent"});
        assert.deepEqual(read.output.structuredContent.catalog.templates, templates);
        assert.equal(repeated.textRepresentation.repeat.unit.repeat(repeated.textRepresentation.repeat.count),guide);
        assert.equal(instructions.text,"Verify the board using its returned identifier.");
        assert.ok(!results[0].output.includes(guide));
        const original = {...read,output:{...read.output,content:[
          {type:"text",text:JSON.stringify(read.output.structuredContent)}, {type:"text",text:guide}, instructions,
        ]}};
        uncompressedBytes += bytes({...results[0],output:JSON.stringify(original)}) - bytes(results[0]);
        assert.ok(bytes(request) < uncompressedBytes/2);
      }
      const instructions = messages.filter(m => !m.type && !memory.includes(m) && !history.includes(m));
      assert.ok(request.tools.some(tool => tool.description.startsWith("Context fixture / unrelated\n")));
      // Numeric observations of synthetic transport bodies only. No provider usage is supplied.
      metrics.push({ bytes: bytes(request), uncompressedBytes, definitions: bytes(request.tools), count: request.tools.length,
        schemas: request.tools.reduce((n,tool) => n+bytes(tool.parameters),0),
        args: args.reduce((n,m) => n+bytes(m),0), results: results.reduce((n,m) => n+bytes(m),0),
        memory: memory.reduce((n,m) => n+bytes(m),0), history: bytes(history[0]),
        instructions: instructions.reduce((n,m) => n+bytes(m),0),
        inputTokens: (await estimateContextInput(model,request)).estimatedInputTokens,
        outputTokens: (await estimateContextInput(model,[output])).estimatedInputTokens });
      return Response.json({model,output:[output]});
    },
  };
  const open = () => createSessionServer(join(directory, "fixture.sqlite"), options);
  let app = open(), base = await start(app);
  t.after(async () => { await stop(app); await rm(directory, { recursive: true }); });
  const api = async (path, body, method) => {
    const res = await fetch(base+"/api/"+path,{method:method ?? (body ? "POST" : "GET"),
      headers:{"content-type":"application/json",origin:base,"x-day18-ui":"execute"},body:body && JSON.stringify(body)});
    const value = await res.json();
    assert.ok(res.ok, String(res.status)+" "+JSON.stringify(value)); return value;
  };
  const session = (await api("week3/sessions", {})).id;
  const other = (await api("week3/sessions", {})).id;
  const prefix = "week3/sessions/"+session;
  const task = "week4/sessions/"+session;
  const message = {id:"prior-message",conversationId:session,runId:"prior-run",createdAt:1,role:"user",type:"text",text:prior};
  await api(prefix+"/events",{id:"event-message",sessionId:session,type:"message",payload:message});
  await api(prefix+"/events",{id:"event-run",sessionId:session,type:"run",payload:{
    id:message.runId,conversationId:session,agentId:"manager-agent",status:"completed",startedAt:1,endedAt:2,messageIds:[message.id],toolExecutionIds:[]}});
  await api(prefix+"/memory",{revision:0,data:{summary,facts:[fact],short:[],buffer:[],covered:[],extracted:[]}}, "PUT");
  const conn = (await api("mcp-connections", {...peer.config,name:"Context fixture"})).connectionId;
  await api("mcp-connections/"+conn+"/refresh", {});
  await api(task+"/mcp-connections/"+conn,undefined,"PUT");
  const command = {turnId:randomUUID(),provider:"openai",model,question,execute:true};
  await api(task+"/invariant-turn",command);
  t.diagnostic(JSON.stringify(metrics));
  assert.equal(metrics.length, 4);
  assert.deepEqual(calls, [["read_guide","guide-1"],["create_board","template-8"],["verify_board","board-17"]]);
  const operations = await api(task+"/execution-journal");
  const readOperation = operations.find(row => row.name === "read_guide" && row.runId === command.turnId);
  const journalResult = JSON.parse((await api(task+"/execution-journal/"+readOperation.id)).result);
  assert.equal(journalResult.content[0].text,JSON.stringify(journalResult.structuredContent));
  assert.equal(journalResult.content[1].text,guide);
  const snapshot = await api(prefix+"/memory");
  assert.equal(snapshot.data.summary,summary);
  assert.deepEqual(snapshot.data.facts,[fact]);
  assert.deepEqual(snapshot.data.short.flatMap(g=>g.messages.map(m=>m.content)),[prior,question,"Verified "+url]);
  await stop(app);
  app = open(); base = await start(app);
  assert.deepEqual(await api(prefix+"/memory"),snapshot);
  assert.equal((await api("week3/sessions/"+other+"/memory")).data,null);
  await api(task+"/invariant-turn",command);
  assert.equal(calls.length,3);
  assert.equal(metrics.length,4);
  assert.deepEqual(await api(prefix+"/memory"),snapshot);
  await api(task+"/invariant-turn",{...command,turnId:randomUUID(),question:followUp});
  assert.deepEqual((await api(prefix+"/memory")).data.short.at(-1).messages.map(m=>m.content),[followUp,url]);
  assert.equal(calls.length,3);
});
