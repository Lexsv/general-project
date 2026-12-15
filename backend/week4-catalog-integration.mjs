import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDevManagerMock } from "../shared/dev-manager-mock.ts";
import { createSessionServer } from "../tests/admin-server.mjs";
import { policyDigest, reviewedReadBinding } from "./mcp-execution-policy.mjs";
import { remote, start, stop } from "./test-fixtures/mcp-peer.mjs";

async function fixture(t, complete, reviews = []) {
  const dir = await mkdtemp(join(tmpdir(), "week4-catalog-"));
  const file = join(dir, "fixture.sqlite");
  const mock = createDevManagerMock("fixture");
  const app = createSessionServer(file, {
    credentialStore: {status: async () => false},
    executionOptions: {readMcpPolicy: () => [], readActionContracts: () => reviews},
    invariantAdapter: () => ({...mock, complete: input => {
      if (input.memoryProposal || !input.tools.some(tool => tool.kind === "mcp")) return mock.complete(input);
      return complete(input);
    }}),
  });
  const base = await start(app);
  const db = new DatabaseSync(file);
  t.after(async () => { await stop(app); db.close(); await rm(dir, {recursive:true}); });
  async function api(path, data, method = data === undefined ? "GET" : "POST") {
    const res = await fetch(base + "/api/" + path, {method, headers:{
      "content-type":"application/json", origin:base, "x-day18-ui":"review",
    }, body:data === undefined ? undefined : JSON.stringify(data)});
    assert.ok(res.ok, path + " " + res.status);
    return res.json();
  }
  return {
    db, api,
    async add(peer, name) {
      const connection = await api("mcp-connections", {...peer.config,name});
      const path = "mcp-connections/" + connection.connectionId;
      await api(path + "/refresh", {});
      return {id:connection.connectionId, path, tools:(await api(path)).tools};
    },
    async chat(connections) {
      const session = (await api("week3/sessions", {})).id;
      for (const c of connections) await api("week4/sessions/" + session + "/" + c.path, undefined, "PUT");
      return session;
    },
    async turn(session, question = "Look up the available observations and stations.") {
      const id = randomUUID();
      await api("week4/sessions/" + session + "/invariant-turn", {
        turnId:id, question, execute:true, provider:"openai", model:"fixture",
      });
      return db.prepare("SELECT id,state,safety,error,display FROM week4_operations WHERE run_id=? AND kind='tool' ORDER BY rowid")
        .all(id).map(row => ({...row,error:JSON.parse(row.error),display:JSON.parse(row.display)}));
    },
  };
}

const coverage = {
  name:"coverage", description:"Lists available datasets keyed by resolution.",
  inputSchema:{type:"object",additionalProperties:false,properties:{
    network:{type:"string"}, resolutions:{type:"array",items:{type:"string"}},
  },required:["network"]},
  outputSchema:{type:"object",propertyNames:{enum:["10_minutes","daily"]}},
  annotations:{readOnlyHint:true},
};
const stations = {name:"stations",inputSchema:{type:"object",properties:{},additionalProperties:false}};

test("explicit lookup errors supply correction data without clearing uncertain writes or failed prerequisites", async t => {
  let scenario;
  const dispatched = [], reviews = [], partialWrites = [];
  const peer = await remote(t);
  peer.state.pages = [[coverage, stations]];
  peer.state.execute = ({name,arguments:args}) => {
    dispatched.push([name,args]);
    if (args.resolutions?.includes("minute_10")) {
      if (scenario === "potential write") partialWrites.push(args.network);
      return {isError:true,content:[{type:"text",
        text:"Unsupported resolution. Did you mean minute_10? Available resolutions: 10_minutes, daily"}]};
    }
    return {content:[{type:"text",text:"Observed"}],structuredContent:name === "coverage" ? {"10_minutes":[]} : {}};
  };
  const f = await fixture(t, input => {
    const receipts = input.messages.filter(m => m.role === "tool").map(m => JSON.parse(m.content));
    const step = receipts.length;
    if (step === 3 || (scenario === "documented value" && step)) return {text:"See recorded outcomes."};
    const name = step === 2 ? "stations" : "coverage";
    const tool = input.tools.find(tool => tool.originalName === name);
    if (!step) assert.match(tool.description,/Documented result keys: \["10_minutes","daily"\]/);
    let args = {};
    if (step < 2) {
      let value = "minute_10";
      if (step) value = receipts[0].error.diagnostic.split("Available resolutions: ")[1].split(",")[0];
      if (scenario === "documented value") value = JSON.parse(tool.description.split("Documented result keys: ")[1])[0];
      args = {network:step && scenario === "changed target" ? "another" : "observations",resolutions:[value]};
    }
    const dependent = step === 2 && scenario === "dependent";
    return {toolCalls:[{id:"call"+step,toolId:tool.id,providerName:"mcp_"+tool.toolId.replaceAll("-",""),
      arguments:args,...(dependent && {dependsOn:["call0"]})}]};
  }, reviews);
  const connection = await f.add(peer, "Weather fixture");
  function review(name, fields) {
    const tool = connection.tools.find(entry => entry.originalName === name);
    return {connectionId:connection.id,toolId:tool.toolId,revision:1,definition:policyDigest(tool.document),
      safety:"read-only",argumentSchema:tool.document.inputSchema,...fields};
  }
  for (const mode of ["documented value","unreviewed","reviewed","dependent","changed target","potential write"]) await t.test(mode, async () => {
    scenario = mode;
    reviews.length = dispatched.length = partialWrites.length = 0;
    // This read is independently reviewed. The failed coverage result supplies no station prerequisite.
    const unreviewed = mode === "unreviewed" || mode === "documented value";
    if (!unreviewed) reviews.push(review("stations",{independentInputs:true}));
    if (!unreviewed && mode !== "potential write") reviews.push(review("coverage",{correctableFields:["resolutions"]}));
    const rows = await f.turn(await f.chat([connection]));
    if (mode === "documented value") {
      assert.deepEqual(rows.map(row => row.state),["Success"]);
      assert.deepEqual(dispatched,[["coverage",{network:"observations",resolutions:["10_minutes"]}]]);
      return;
    }
    assert.equal(rows.length,3);
    const [first, retry, next] = rows;
    const run = f.db.prepare("SELECT r.state FROM week4_runs r JOIN week4_operations o ON o.run_id=r.id WHERE o.id=?").get(first.id);
    assert.equal(first.state,"Failed");
    assert.equal(first.error.reportedFailure,true);
    const uncertain = unreviewed || mode === "potential write";
    assert.equal(first.error.failureKind,uncertain ? "uncertain_write_outcome" : "read_failure");
    if (uncertain) assert.equal(run.state,"RequiresReview");
    if (mode === "reviewed") assert.equal(run.state,"Completed");
    const corrected = !uncertain && mode !== "changed target";
    assert.equal(retry.state,corrected ? "Success" : "Skipped");
    if (corrected) assert.equal(retry.display.correctsOperation,first.id);
    else assert.deepEqual(retry.error.blockingOperationIds,[first.id]);
    if (uncertain) assert.deepEqual(retry.error.missingEvidence,["fresh_state_verification"]);
    const stationsSkipped = mode === "dependent" || unreviewed;
    assert.equal(next.state,stationsSkipped ? "Skipped" : "Success");
    if (unreviewed) assert.deepEqual(next.error.missingEvidence,["fresh_state_verification"]);
    assert.deepEqual(partialWrites,mode === "potential write" ? ["observations"] : []);
    if (mode === "dependent") {
      assert.equal(next.error.skipReason,"prerequisite_failed");
      assert.deepEqual(next.error.blockingOperationIds,[first.id]);
    }
    assert.deepEqual(dispatched.map(([name,args]) => args.resolutions?.[0] ?? name),
      ["minute_10",...(corrected ? ["10_minutes"] : []),...(stationsSkipped ? [] : ["stations"])]);
  });
});

test("chat refreshes only authorized expired catalogs and retains the pre-refresh route pins", async t => {
  const offered = new Set();
  let availability;
  const f = await fixture(t, input => {
    const instructions = input.messages.find(message => message.role === "developer" && message.content.includes("Session catalog: "));
    availability = JSON.parse(instructions.content.split("Session catalog: ")[1]);
    for (const item of input.tools.filter(tool => tool.kind === "mcp")) offered.add(item.description.split("\n")[0]);
    return {text:"Catalog inspected."};
  });
  const make = name => ({name,inputSchema:{type:"object"}});
  const connections = [];
  for (const name of ["Linear","Miro","Unavailable","Denied","Other session","Invalidated"]) {
    const peer = await remote(t);
    peer.state.pages = [[make("search"),make("details")]];
    const c = await f.add(peer,name);
    connections.push({...c,peer});
    f.db.prepare("UPDATE mcp_connections SET last_success=? WHERE id=?").run(Date.now()-45*3600000,c.id);
    peer.state.calls.length = 0;
  }
  const [linear,miro,offline,denied,other,invalid] = connections;
  const session = await f.chat([linear,miro,offline,denied,invalid]);
  await f.chat([other]);
  f.db.prepare("INSERT INTO session_mcp_permissions(session_id,connection_id,grants) VALUES(?,?,?)").run(session,denied.id,"[]");
  f.db.prepare("UPDATE mcp_connections SET needs_refresh=1 WHERE id=?").run(invalid.id);
  miro.peer.state.pages = [[make("search"),{...make("details"),description:"Changed"},make("new")]];
  offline.peer.state.status = 503;
  assert.deepEqual(await f.turn(session),[]);
  assert.deepEqual([...offered].sort(),["Linear / details","Linear / search","Miro / search"]);
  const issues = name => availability.find(entry => entry.service === name).issues;
  assert.deepEqual(issues("Unavailable"),["unavailable"]);
  assert.deepEqual(issues("Miro"),["route_changed"]);
  assert.deepEqual(issues("Linear"),[]);
  assert.ok(!availability.some(entry => entry.service === "Other session"));
  for (const c of [linear,miro]) assert.equal(c.peer.state.calls.filter(m=>m==="tools/list").length,1);
  for (const c of [denied,other,invalid]) assert.deepEqual(c.peer.state.calls,[]);
  for (const c of connections) assert.ok(!c.peer.state.calls.includes("tools/call"));
});

test("named-object lookups retain their target across independent MCP reads", async t => {
  const linear = await remote(t), weather = await remote(t);
  const question = 'Find the Linear project named "test" and its details. Look up the station nearest Berlin.';
  const original = {query:"test", limit:50, fields:["id","name","summary","description","url","status",
    "teams","members","milestones","labels","lead","leadTeam","createdAt","updatedAt"]};
  const identity = {query:"test", limit:5, fields:["id","name"]};
  const station = {latitude:52.52, longitude:13.405, rank:1};
  const projects = {name:"list_projects", annotations:{readOnlyHint:true}, inputSchema:{
    type:"object", additionalProperties:false, properties:{
      query:{type:"string"}, limit:{type:"integer",minimum:1,maximum:50}, fields:{type:"array",items:{type:"string"}},
    },
  }};
  const details = {name:"get_project", inputSchema:{type:"object",additionalProperties:false,
    properties:{id:{type:"string"}},required:["id"]}};
  const weatherTool = {name:"stations", inputSchema:{type:"object",additionalProperties:false,
    properties:{latitude:{type:"number"},longitude:{type:"number"},rank:{type:"integer"}},required:Object.keys(station)}};
  linear.state.pages = [[projects,details]];
  weather.state.pages = [[weatherTool]];
  const reviews = [], dispatched = [];
  let mode, steps, partialWrites;
  const success = value => ({content:[{type:"text",text:JSON.stringify(value)}],structuredContent:value});
  linear.state.execute = ({name,arguments:args}) => {
    dispatched.push({name,args});
    if (name === "get_project") {
      assert.equal(args.id,"fixture-project");
      return success({id:args.id,summary:"Fixture details"});
    }
    if (args.limit === 50) {
      if (mode === "uncertain") partialWrites++;
      return {isError:true,content:[{type:"text",text:JSON.stringify({error:"invalid_request",status:400,
        message:"The query is too complex. Complexity: 15885.000000000002. Maximum allowed complexity: 10000."})}]};
    }
    assert.deepEqual(args,identity);
    return success({projects:[{id:"fixture-project",name:"test"}]});
  };
  weather.state.execute = ({name,arguments:args}) => {
    assert.deepEqual(args,station);
    dispatched.push({name,args});
    return success({station:"Berlin fixture"});
  };
  const f = await fixture(t, input => {
    const receipts = input.messages.filter(m=>m.role==="tool").map(m=>JSON.parse(m.content));
    const propose = steps.get(receipts.length);
    if (!propose) return {text:"See the recorded lookup outcomes."};
    const instructions = input.messages.find(m=>m.role==="developer" && m.content.includes("Session catalog: "));
    assert.match(instructions.content,/exact name as the search filter/);
    return {toolCalls:propose(receipts).map(({name,id,args,parents})=>{
      const tool = input.tools.find(item=>item.originalName===name);
      return {id,toolId:tool.id,providerName:"mcp_"+tool.toolId.replaceAll("-",""),arguments:args,dependsOn:parents};
    })};
  },reviews);
  const l = await f.add(linear,"Linear"), w = await f.add(weather,"Wetterdienst");
  const review = (connection,doc) => ({
    connectionId:connection.id, toolId:connection.tools.find(tool=>tool.originalName===doc.name).toolId,
    revision:1, definition:policyDigest(doc), safety:"read-only", argumentSchema:doc.inputSchema,
  });
  const lookup = (id,args) => ({name:projects.name,id,args});
  const observation = {name:weatherTool.name,id:"weather",args:station};
  const detail = (parent,id) => ({name:details.name,id:"details",args:{id},parents:[parent]});
  for (const scenario of ["batch","correction","changed target","removed target","dependent","uncertain"]) {
    await t.test(scenario, async () => {
      mode = scenario;
      const session = await f.chat([l,w]);
      reviews.length = dispatched.length = partialWrites = 0;
      if (mode !== "uncertain") reviews.push({...review(l,projects),correctableFields:["fields","limit"]});
      reviews.push({...review(w,weatherTool),independentInputs:{requestBinding:reviewedReadBinding(session,question,station)}});
      steps = new Map();
      if (mode === "batch") {
        steps.set(0,()=>[observation,lookup("batch-project",identity)]);
        steps.set(2,()=>[lookup("project",identity)]);
        steps.set(3,receipts=>{
          const match = receipts[2].output.structuredContent.projects.find(p=>p.name===identity.query);
          return [detail("project",match.id)];
        });
      } else {
        steps.set(0,()=>[lookup("failed",original)]);
        steps.set(1,()=>[observation]);
        steps.set(2,()=>{
          if (mode === "dependent") return [detail("failed","unverified")];
          if (mode === "changed target") return [lookup("retry",{...identity,query:"another"})];
          if (mode === "removed target") return [lookup("retry",{limit:5,fields:identity.fields})];
          return [lookup("retry",identity)];
        });
        if (mode === "uncertain") steps.set(3,()=>[lookup("repeat",original)]);
      }
      const rows = await f.turn(session,question);
      if (mode === "batch") {
        assert.deepEqual(rows.map(row=>row.state),["Skipped","Skipped","Success","Success"]);
        assert.ok(rows.slice(0,2).every(row=>row.error.skipReason==="batch_independence_unproven"));
        assert.deepEqual(dispatched,[{name:projects.name,args:identity},{name:details.name,args:{id:"fixture-project"}}]);
        assert.deepEqual(rows[3].display.prerequisites,[rows[2].id]);
        return;
      }
      const [failed,independent,retry] = rows;
      assert.equal(failed.state,"Failed");
      assert.equal(independent.state,"Success");
      assert.equal(failed.error.failureKind,mode==="uncertain" ? "uncertain_write_outcome" : "read_failure");
      assert.equal(retry.state,mode==="correction" ? "Success" : "Skipped");
      assert.deepEqual(dispatched,[{name:projects.name,args:original},{name:weatherTool.name,args:station},
        ...(mode==="correction" ? [{name:projects.name,args:identity}] : [])]);
      if (mode==="correction") assert.equal(retry.display.correctsOperation,failed.id);
      else {
        assert.ok(!retry.display.correctsOperation);
        assert.deepEqual(retry.error.blockingOperationIds,[failed.id]);
        if (mode==="dependent") assert.equal(retry.error.skipReason,"prerequisite_failed");
        if (mode==="uncertain") {
          assert.deepEqual(retry.error.missingEvidence,["fresh_state_verification"]);
          assert.equal(partialWrites,1);
        }
      }
    });
  }
});
