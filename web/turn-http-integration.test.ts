import { afterEach, expect, it, vi } from 'vitest';
import { createDevManagerMock } from '../shared/dev-manager-mock';
import type { ManagerLlmAdapter } from '../shared/manager-agent';
import type { ActiveProviderId } from '../shared/active-providers';
import { createSessionServer } from '../tests/admin-server.mjs';
import { createInstructionDetectorStartup } from '../backend/instruction-detector-startup';
import { restoreHistory } from '../shared/conversation-history';
import { aggregateSessionStats } from './session-stats';
import { aiConfigurationRoute, type AiModelAssignment } from '../shared/ai-configuration-contract';

const servers:ReturnType<typeof createSessionServer>[]=[];
afterEach(async()=>{await Promise.all(servers.splice(0).map(server=>new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))));});
const responseBody=JSON.stringify({operations:[{action:'ADD',sourceQuote:'Always use examples.',newInstruction:'Use examples.'}]});
const successTransport=()=>vi.fn(async()=>({status:200,body:{output:[{type:'message',content:[{type:'output_text',text:responseBody}]}],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}}));
async function start(options:NonNullable<Parameters<typeof createSessionServer>[1]>={}){
  const server=createSessionServer(':memory:',options);servers.push(server);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();if(!address || typeof address==='string')throw Error('address');
  const base=`http://127.0.0.1:${address.port}`;
  const request=(path:string,body?:unknown)=>fetch(base+path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const assignDetector = async (assignment: AiModelAssignment) => {
    const headers={'Content-Type':'application/json','X-Day18-UI':'ai-configuration'};
    const current=await (await fetch(base+aiConfigurationRoute,{headers})).json();
    return fetch(base+aiConfigurationRoute+'/apply',{method:'PUT',headers,
      body:JSON.stringify({expectedRevision:current.revision,assignments:{...current.assignments,instructionDetector:assignment}})});
  };
  return {request,assignDetector};
}
async function fixture(
  options: NonNullable<Parameters<typeof createSessionServer>[1]> = {},
  hooks: {
    general?: boolean;
    beforeAnswer?: () => Promise<void>;
    answerMeters?: { provider: ActiveProviderId; model: string }[];
  } = {},
) {
  const invariantAdapter = (provider: ActiveProviderId, model: string): ManagerLlmAdapter => {
      const mock = createDevManagerMock(model);
      return {
        ...mock,
        complete: async request => {
          if (request.memoryProposal) return mock.complete(request);
          await hooks.beforeAnswer?.();
          for (const selection of hooks.answerMeters ?? [{provider, model}]) {
            await request.onMeter?.({
              id: crypto.randomUUID(), provider: selection.provider, model: selection.model,
              library: 'js-tiktoken', startedAt: 1, status: 'completed', requestKind: 'answer',
            });
          }
          return {text: 'Completed answer.'};
        },
      };
  };
  const serverOptions = {invariantAdapter, ...options};
  const app = await start(serverOptions);
  const profile = hooks.general ? {id:'general'} :
    await (await app.request('/api/users',{name:'Synthetic',habits:''})).json();
  const session = await (await app.request('/api/week3/sessions',{profileId:profile.id})).json();
  const root = `/api/week3/sessions/${session.id}`;
  const turnId = crypto.randomUUID();
  const run = (selection = {provider:'openai',model:'gpt-5.6-terra'}, extra = {}) =>
    app.request(`/api/week4/sessions/${session.id}/invariant-turn`, {
      ...selection, question:'Always use examples.', turnId, execute:true, ...extra,
    });
  const outcome = async (selection?: {provider:string;model:string}) => {
    const response = await run(selection);
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body.instructionOutcome;
  };
  return {...app,profile,session,root,turnId,run,outcome};
}

it('processes a durable turn once, with explicit confirmation bound to the selected profile',async()=>{
  const transport=successTransport(),meters:unknown[]=[];
  const f=await fixture({instructionDetector:{providerId:'openai',model:'gpt-5.6-terra'},instructionDetectorTransport:transport,instructionDetectorMeter:async meter=>{meters.push(meter);}});
  const proposal=await f.outcome();
  expect(proposal).toMatchObject({status:'confirmation_required',proposalId:expect.any(String),expiresInMs:expect.any(Number),changes:[{action:'ADD',after:'Use examples.'}]});
  expect(Object.keys(proposal).sort()).toEqual(['changes','expiresInMs','proposalId','status']);
  expect(await (await f.run()).json()).toMatchObject({status:'completed'});
  expect(transport).toHaveBeenCalledOnce();expect(meters.length).toBeGreaterThan(0);
  expect(meters.every(value=>(value as {meter:{requestKind:string}}).meter.requestKind==='extraction')).toBe(true);
  expect(await (await f.request(`/api/users/${f.profile.id}`)).json()).toMatchObject({habits:'',revision:1});
  const decisions=await Promise.all([f.request(`${f.root}/instruction-decision`,{proposalId:proposal.proposalId,decision:'accept'}),f.request(`${f.root}/instruction-decision`,{proposalId:proposal.proposalId,decision:'accept'})]);
  const outcomes=await Promise.all(decisions.map(response=>response.json()));
  expect(outcomes).toContainEqual({status:'applied',revision:2});
  expect(outcomes).toContainEqual({status:'invalid_proposal'});
  expect(await (await f.request(`/api/users/${f.profile.id}`)).json()).toMatchObject({habits:'* Use examples.',revision:2});
});

it('rejects profile overrides and the retired external preparation and completion routes',async()=>{
  const f=await fixture();
  for (const extra of [{profileId:'other'},{habits:'injected'},{turnToken:'fixture'}])
    expect((await f.run(undefined, extra)).status).toBe(400);
  for (const resource of ['turn-context','turn-completion'])
    expect((await f.request(`${f.root}/${resource}`,{})).status).toBe(404);
});

it('does not start detection for the General profile',async()=>{
  const transport=successTransport();
  const general=await fixture({instructionDetector:{providerId:'openai',model:'gpt-5.6-terra'},instructionDetectorTransport:transport},{general:true});
  expect(await general.outcome()).toBeUndefined();
  expect(transport).not.toHaveBeenCalled();
});

it('reports provider failure without writing habits',async()=>{
  const f=await fixture({instructionDetector:{providerId:'openai',model:'gpt-5.6-terra'},instructionDetectorTransport:async()=>({status:503,body:{error:'provider unavailable'}}),instructionDetectorMeter:async()=>{}});

  expect(await f.outcome()).toEqual({status:'detector_failure'});
  expect(await (await f.request(`/api/users/${f.profile.id}`)).json()).toMatchObject({habits:'',revision:1});
});

it('fails closed when the completed turn model is unsupported',async()=>{
  const transport=successTransport();
  const f=await fixture({instructionDetector:{providerId:'openai',model:'gpt-5.6-terra'},instructionDetectorTransport:transport,instructionDetectorMeter:async()=>{}});
  expect(await f.outcome({provider:'openai',model:'unsupported'})).toEqual({status:'detector_failure'});
  expect(transport).not.toHaveBeenCalled();expect(await (await f.request(`/api/users/${f.profile.id}`)).json()).toMatchObject({habits:'',revision:1});
});

it('requires an explicit valid OpenAI startup configuration and disables without restarting',()=>{
  const disabled=createInstructionDetectorStartup();
  expect(disabled.config).toBeUndefined();expect(disabled.isEnabled()).toBe(false);
  for(const pair of [['openai',undefined],['other','x'],['opencode-console','kimi-k3'],['openai','unsupported']] as const)
    expect(()=>createInstructionDetectorStartup(...pair)).toThrow();
  const enabled=createInstructionDetectorStartup('openai','gpt-5.6-terra');
  expect(enabled.isEnabled()).toBe(true);enabled.disable();expect(enabled.isEnabled()).toBe(false);
});

it('persists extraction meters with the correct turn and keeps answer accounting separate',async()=>{
  const control=createInstructionDetectorStartup('openai','gpt-5.6-terra');
  const f=await fixture({instructionDetector:control.config,instructionDetectorEnabled:control.isEnabled,instructionDetectorTransport:successTransport()});

  expect(await f.outcome()).toMatchObject({status:'confirmation_required'});
  const events=await (await f.request(`${f.root}/events`)).json();
  const meters=events.filter((event:{type:string;payload:{requestKind?:string}})=>event.type==='metering' && event.payload.requestKind==='extraction');
  expect(meters).toHaveLength(2);
  expect(meters.every((event:{payload:{sessionId:string;runId:string;requestKind:string}})=>event.payload.sessionId===f.session.id && event.payload.runId===f.turnId && event.payload.requestKind==='extraction')).toBe(true);
  expect(meters[1].payload).toMatchObject({status:'completed',actualInputTokens:10,actualOutputTokens:5});
  expect(meters[0].payload.id).toBe(meters[1].payload.id);
  const state=restoreHistory({conversation:{id:f.session.id},messages:[],runs:[],toolExecutions:[]} as never,events);
  const stats=aggregateSessionStats(state);expect(stats.requestCount).toBe(2);expect(stats.lastAnswer).toMatchObject({model:"gpt-5.6-terra"});
});

it('does not start new detector operations after disable, while an admitted operation finishes',async()=>{
  const control=createInstructionDetectorStartup('openai','gpt-5.6-terra');
  let release!:()=>void,started!:()=>void;
  const begun=new Promise<void>(resolve=>{started=resolve;});
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const transport=vi.fn(async()=>{started();await gate;return {status:200,body:{output:[{type:'message',content:[{type:'output_text',text:responseBody}]}]}};});
  const options={instructionDetector:control.config,instructionDetectorEnabled:control.isEnabled,instructionDetectorTransport:transport};
  const first=await fixture(options);
  const pending=first.outcome();
  await begun;control.disable();release();
  expect(await pending).toMatchObject({status:'confirmation_required'});
  const second=await fixture(options);
  expect(await second.outcome()).toEqual({status:'detector_failure'});
  expect(transport).toHaveBeenCalledOnce();
});

it('rejects or expires proposals and disallows client-supplied changes',async()=>{
  let now=0;
  for(const mode of ['reject','expire'] as const){
    now=0;
    const f=await fixture({instructionDetector:{providerId:'openai',model:'gpt-5.6-terra'},instructionDetectorTransport:successTransport(),instructionDetectorMeter:async()=>{},instructionProposalOptions:{now:()=>now,ttlMs:10}});

    const proposal=await f.outcome();
    expect(proposal.status).toBe('confirmation_required');
    for(const body of [{proposalId:proposal.proposalId,decision:'yes'},{proposalId:proposal.proposalId,decision:'accept',habits:'injected'},{proposalId:'bad',decision:'accept'}])
      expect((await f.request(`${f.root}/instruction-decision`,body)).status).toBe(400);
    const other=await (await f.request('/api/week3/sessions',{})).json();
    expect(await (await f.request(`/api/week3/sessions/${other.id}/instruction-decision`,{proposalId:proposal.proposalId,decision:'accept'})).json()).toEqual({status:'invalid_proposal'});
    if(mode==='expire')now=10;
    expect(await (await f.request(`${f.root}/instruction-decision`,{proposalId:proposal.proposalId,decision:mode==='reject'?'reject':'accept'})).json()).toEqual({status:mode==='reject'?'rejected':'expired_proposal'});
    expect(await (await f.request(`/api/users/${f.profile.id}`)).json()).toMatchObject({habits:'',revision:1});
  }
});

it('rejects stale proposals without overwriting a profile edit',async()=>{
  const f=await fixture({instructionDetector:{providerId:'openai',model:'gpt-5.6-terra'},instructionDetectorTransport:successTransport(),instructionDetectorMeter:async()=>{}});

  const proposal=await f.outcome();
  const changed=await fetch(`${(await f.request('/')).url}api/users/${f.profile.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'Synthetic',habits:'newer',expectedRevision:1})});
  expect(changed.status).toBe(200);
  expect(await (await f.request(`${f.root}/instruction-decision`,{proposalId:proposal.proposalId,decision:'accept'})).json()).toEqual({status:'conflict'});
  expect(await (await f.request(`/api/users/${f.profile.id}`)).json()).toMatchObject({habits:'newer',revision:2});
});

it('fails safely when saved credentials are missing and records the failed extraction',async()=>{
  const fetcher=vi.fn();
  const credentialStore={status:async()=>false,save:async()=>{},forget:async()=>{},read:async()=>{throw Error('unexpected read');}};
  const f=await fixture({instructionDetector:{providerId:'openai',model:'gpt-5.6-terra'},credentialStore,fetcher});

  expect(await f.outcome()).toEqual({status:'detector_failure'});
  expect(fetcher).not.toHaveBeenCalled();
  expect(await (await f.request(`/api/users/${f.profile.id}`)).json()).toMatchObject({habits:'',revision:1});
  const events=await (await f.request(`${f.root}/events`)).json();
  expect(events.filter((event:{type:string})=>event.type==='metering').at(-1).payload).toMatchObject({status:'failed',requestKind:'extraction',sessionId:f.session.id,runId:f.turnId});
});

it('fails detection without a provider call if extraction accounting cannot be recorded',async()=>{
  const transport=successTransport();
  const f=await fixture({instructionDetector:{providerId:'openai',model:'gpt-5.6-terra'},instructionDetectorTransport:transport,instructionDetectorMeter:async()=>{throw Error('fixture accounting failure');}});

  expect(await f.outcome()).toEqual({status:'detector_failure'});
  expect(transport).not.toHaveBeenCalled();
  expect(await (await f.request(`/api/users/${f.profile.id}`)).json()).toMatchObject({habits:'',revision:1});
});

it('profile extraction retains the system model captured at turn preparation on the answer provider',async()=>{
  const transport=successTransport();
  let changeAssignment!: () => Promise<void>;
  const f=await fixture({instructionDetector:{providerId:'openai',model:'gpt-5.6-terra'},instructionDetectorTransport:transport,instructionDetectorMeter:async()=>{}},{beforeAnswer:()=>changeAssignment()});
  changeAssignment=async()=>{ expect((await f.assignDetector({providerId:'openai',modelId:'gpt-5.6-terra'})).status).toBe(200); };
  expect((await f.assignDetector({providerId:'openai',modelId:'gpt-5.6-luna'})).status).toBe(200);
  expect(await f.outcome()).toMatchObject({status:'confirmation_required'});
  expect(transport.mock.calls[0]?.slice(0,2)).toMatchObject(['openai',{model:'gpt-5.6-luna'}]);
});

it.each([true,false])('isolation: Console profile extraction stays on Console, structured support=%s',async structured=>{
  const transport=vi.fn(async()=>({status:200,body:{choices:[{message:{content:responseBody}}]}}));
  const catalogFetch=vi.fn(async()=>Response.json({data:[{id:'kimi-k3',limit:{context:30000,output:4096},capabilities:{structured_output:structured,max_completion_tokens:true}}]}));
  const f=await fixture({catalogFetch,instructionDetector:{providerId:'openai',model:'gpt-5.6-terra'},instructionDetectorTransport:transport,instructionDetectorMeter:async()=>{}});
  const assignment=await f.assignDetector({providerId:'opencode-console',modelId:'kimi-k3'});
  expect(assignment.status).toBe(structured?200:422);
  const outcome=await f.outcome({provider:'opencode-console',model:'kimi-k3'});
  expect(outcome.status).toBe(structured?'confirmation_required':'detector_failure');
  expect(transport).toHaveBeenCalledTimes(structured?1:0);
  if(structured)expect(transport.mock.calls[0]?.slice(0,2)).toMatchObject(['opencode-console',{model:'kimi-k3',response_format:{type:'json_schema'}}]);
  expect(await (await f.request(`/api/users/${f.profile.id}`)).json()).toMatchObject({habits:'',revision:1});
});
it('rejects an answer from another provider before discovering or invoking the detector',async()=>{
  const transport=successTransport(), catalogFetch=vi.fn();
  const f=await fixture({catalogFetch,instructionDetector:{providerId:'openai',model:'gpt-5.6-terra'},instructionDetectorTransport:transport});
  expect(await f.outcome({provider:'opencode-console',model:'kimi-k3'})).toEqual({status:'detector_failure'});
  expect(catalogFetch).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});
it('isolation: conflicting answer selections cannot authorize profile extraction',async()=>{
  const transport=successTransport();
  const f=await fixture({instructionDetector:{providerId:'openai',model:'gpt-5.6-terra'},instructionDetectorTransport:transport},{
    answerMeters:[{provider:'openai',model:'gpt-5.6-terra'},{provider:'openai',model:'gpt-5.6-luna'}],
  });
  expect(await f.outcome()).toEqual({status:'detector_failure'});
  expect(transport).not.toHaveBeenCalled();
});
