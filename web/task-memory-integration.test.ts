import {expect,it,vi} from 'vitest';
import {MemoryProcessor,SessionMemory,type MemorySnapshot,type MemoryStore} from '../shared/session-memory';
import {mapMemoryTopic,repairClaims,repairsRestriction} from '../shared/memory-proposal-mapper';
import {parseMemoryProposal,memoryValidationIssue} from '../shared/memory-proposal';
import {readOnlyAnswerRequest,memoryOnlyQuestion} from '../shared/conversation-intent';
import type {Catalog} from '../shared/topic-cards';
import {applyTopic,clarificationSelects,identifiesTopic} from '../shared/topic-cards';
const span=(quote:string)=>({source:'current',quote});
const write=(target:unknown,edits:unknown[])=>parseMemoryProposal({version:1,facts:[],topic:{kind:'write',updates:[{target,edits}]}});
const set=(field:string,value:string)=>({kind:'set',field,value,evidence:span(value)});
const cat=():Catalog=>({active:'audit',cards:[{id:'audit',description:'Audit проверка',tags:[],changes:[{id:'old',at:1,order:1,field:'version',value:'v2.4.0',evidence:'v2.4.0'}]}]});
const existing={kind:'existing',card:'audit',mention:span('audit')};
for(const text of ['Какова моя текущая цель и какие ограничения действуют?','Напомни, какая у меня цель и какие ограничения действуют.','Какой токен сейчас выдан клиенту?','Explain temperature -30 °C deployment limits.','What is our goal?','Does that change the audit conclusion?','Как изменить параметр кеша?','Сопоставь мои ограничения с правилами повторов.'])it('read-only intent: '+text,()=>expect(readOnlyAnswerRequest(text)).toBe(true));
for(const text of ['Запомни: цель — проверка.','Remember the target version is now v2.5.0.','Explain the goal and update its deadline.','Объясни цель и добавь ограничение.'])it('explicit mutation: '+text,()=>expect(readOnlyAnswerRequest(text)).toBe(false));
it('Russian memory-only and mixed questions share the routing authority',()=>{
 expect(memoryOnlyQuestion('Какова моя текущая цель и какие ограничения действуют?')).toBe(true);
 expect(memoryOnlyQuestion('Напомни, какая у меня цель и какие ограничения действуют.')).toBe(true);
 expect(memoryOnlyQuestion('Сопоставь мои ограничения с правилами повторов.')).toBe(false);
});
for(const goal of ['проверить настройки кеша сервиса «Маяк»','проверить аутентификацию сервиса «Маяк»'])for(const field of ['scope','requirement','note'])it(`owned RU goal and full restriction: ${goal}/${field}`,()=>{
 const restriction='Ограничение: только production, не testing.';
 const text=`Запомни: моя цель — ${goal}. ${restriction}`;
 const proposal=write({kind:'new',description:goal,tags:[],mention:span(goal)},[field==='note'?{kind:'append_note',evidence:span(restriction)}:set(field,restriction)]);
 expect(()=>mapMemoryTopic(proposal.topic,{cards:[]},text,{id:'new',at:2,order:2})).not.toThrow();
 const wrong=write({kind:'new',description:goal,tags:[],mention:span(goal)},[set(field==='note'?'scope':field,'testing')]);
 expect(()=>mapMemoryTopic(wrong.topic,{cards:[]},text,{id:'new',at:2,order:2})).toThrow();
});
for(const prefix of ['Запомни ','Запомни: '])it('negative Russian restriction retains polarity: '+prefix,()=>{
 const text=prefix+'проверка не охватывает production.';
 const target={...existing,mention:span('проверка')};
 expect(()=>mapMemoryTopic(write(target,[set('scope',text)]).topic,cat(),text,{id:'n',at:2,order:2})).not.toThrow();
 expect(()=>mapMemoryTopic(write(target,[set('scope','production')]).topic,cat(),text,{id:'n',at:2,order:2})).toThrow();
});
it('repair receives exact rejection and may restore the complete restriction, not redirect a claim',async()=>{
 const catalog=cat(),text='Remember the audit covers production only, not staging.';
 const first=write(existing,[set('scope','staging')]),second=write(existing,[set('scope','production only, not staging')]);
 const complete=vi.fn().mockResolvedValueOnce({text:JSON.stringify(first)}).mockResolvedValueOnce({text:JSON.stringify(second)}),observe=vi.fn();
 const processor=new MemoryProcessor({complete,context:{assess:async()=>({tokens:100,limit:20000}),summarize:async()=>''}},observe);
 await processor.extract([{role:'user',content:text}],undefined,'test',{context:()=>JSON.stringify(catalog),shrink:()=>false,resolve:x=>x,claims:x=>repairClaims(x,catalog,text),repair:(a,b)=>repairsRestriction(a,b,catalog,text),map:x=>mapMemoryTopic(x,catalog,text,{id:'n',at:2,order:2}),decide:()=>{}});
 expect(complete).toHaveBeenCalledTimes(2);
 expect(JSON.stringify(complete.mock.calls[1])).toContain('Unsupported field evidence.');
 expect(JSON.stringify(complete.mock.calls[1])).toContain('staging');
 expect(observe.mock.calls.map(c=>c[0].reason)).toEqual(['Unsupported field evidence.',undefined]);
 if(first.topic.kind!=='write'||second.topic.kind!=='write')throw Error('fixture');
 const redirected=structuredClone(second.topic);redirected.updates[0].target={kind:'existing',card:'other',mention:{source:'current',quote:'audit'}};
 expect(repairsRestriction(first.topic,redirected,catalog,text)).toBe(false);
 const unsupported=write(existing,[set('scope','development')]).topic;
 if(unsupported.kind!=='write')throw Error('fixture');
 expect(repairsRestriction(first.topic,unsupported,catalog,text)).toBe(false);
});
for(const request of ['Explain temperature -30 °C deployment limits.','Напомни, какая у меня цель и какие ограничения действуют.'])it('independent read expires pending clarification and does not extract: '+request,async()=>{
 let saved:MemorySnapshot={revision:1,data:{catalog:{...cat(),pending:{intent:'read',question:'Which task?',text:'Compare those rules',source:{id:'old',at:1,order:0}}},covered:[],summary:'',facts:[],short:[],buffer:[],extracted:[]}};
 const store:MemoryStore={load:async()=>structuredClone(saved),save:async next=>(saved={revision:next.revision+1,data:next.data})};
 const complete=vi.fn();const memory=new SessionMemory(store,new MemoryProcessor({complete}),'gpt-4o-mini');
 const answer=await memory.prepare([],[{role:'user',content:request}],'new',undefined,{id:'new',at:2,order:2});
 expect(complete).not.toHaveBeenCalled();expect(saved.data?.catalog?.pending).toBeUndefined();
 expect(JSON.stringify(answer)).not.toContain('Which task?');expect(JSON.stringify(answer)).toContain('v2.4.0');
 expect(saved.data?.extracted).toContain('new');
});

const conflictingGoals = [
 ['Remember my goal is to audit production only. Constraint: staging.','to audit production only','Constraint: staging.'],
 ['Запомни: моя цель — проверить только production. Ограничение: staging.','проверить только production','Ограничение: staging.'],
 ['Remember my goal is to audit production exclusively. Constraint: staging.','to audit production exclusively','Constraint: staging.'],
 ['Remember my goal is to audit production without staging. Constraint: staging.','to audit production without staging','Constraint: staging.'],
 ['Запомни: моя цель — проверить исключительно production. Ограничение: staging.','проверить исключительно production','Ограничение: staging.'],
 ['Remember my goal is to review a service. Constraint: never review the service.','to review a service','Constraint: never review the service.'],
 ['Remember my goal is to review a service. Constraint: never inspect anything.','to review a service','Constraint: never inspect anything.'],
] as const;
for(const [text,goal,restriction] of conflictingGoals)for(const channel of ['scope','requirement','note','omitted'])it(`whole instruction rejects incompatible/unsupported goal via ${channel}: ${goal}`,()=>{
 const catalog=cat(),before=structuredClone(catalog);
 const edits=channel==='omitted'?[]:channel==='note'?[{kind:'append_note',evidence:span(restriction)}]:[set(channel,restriction)];
 const p=write({kind:'new',description:goal,tags:[],mention:span(goal)},edits);
 expect(()=>mapMemoryTopic(p.topic,catalog,text,{id:'n',at:2,order:2})).toThrow(/evidence/);
 expect(catalog).toEqual(before);
});
for(const [goal,restriction,prefix] of [
 ['review a service','Constraint: production.','Remember my goal is '],
 ['audit an application','Constraint: production and preview, not staging.','Remember my goal is '],
 ['проверить настройки сервиса «Север»','Ограничение: только testing, не production.','Запомни: моя цель — '],
 ['deploy APP-71 v3.1','Constraint: testing.','Remember my goal is '],
])it('compatible compound objective keeps complete scope: '+goal,()=>{
 const text=prefix+goal+'. '+restriction;
 const p=write({kind:'new',description:goal,tags:[],mention:span(goal)},[set('scope',restriction)]);
 expect(mapMemoryTopic(p.topic,{cards:[]},text,{id:'n',at:2,order:2})).toMatchObject({description:goal,changes:[{field:'scope',value:restriction}]});
});
it('shortened goal evidence or an omitted independent constraint cannot authorize initialization',()=>{
 for(const [description,edits] of [
  ['audit',[set('scope','Constraint: staging.')]],
  ['to audit production only',[set('scope','Constraint: staging.')]],
  ['review a service',[]],
 ] as const){
  const text=description==='review a service'?'Remember my goal is review a service. Constraint: production.':'Remember my goal is to audit production only. Constraint: staging.';
  expect(()=>mapMemoryTopic(write({kind:'new',description,tags:[],mention:span(description)},[...edits]).topic,{cards:[]},text,{id:'n',at:2,order:2})).toThrow();
 }
});

it('explicit requirement replacement and repeated compatible initialization remain supported',()=>{
 const catalog=cat();catalog.cards[0].description='review a service';
 const requirement='latency <20 ms';
 const edit=write({...existing,mention:span('service')},[set('requirement',requirement)]);
 expect(mapMemoryTopic(edit.topic,catalog,'Remember the service requirement is latency <20 ms.',{id:'n',at:2,order:2})).toMatchObject({changes:[{field:'requirement',value:requirement}]});
 const repeated=write({...existing,mention:span('review a service')},[set('scope','Constraint: production.')]);
 expect(()=>mapMemoryTopic(repeated.topic,catalog,'Remember my goal is review a service. Constraint: production.',{id:'n',at:2,order:2})).not.toThrow();
});

for(const [goal,restriction,value] of [
 ['review a service','Constraint: production only, not staging.','production only, not staging'],
 ['проверить настройки сервиса «Север»','Ограничение: только testing, не production.','только testing, не production.'],
] as const)for(const broad of [false,true])it(`source-derived restriction keeps qualifiers with broad evidence=${broad}: ${value}`,()=>{
 const text=(goal.startsWith('проверить')?'Запомни: моя цель — ':'Remember my goal is ')+goal+'. '+restriction;
 const target={kind:'new',description:goal,tags:[],mention:span(goal)};
 const edit={...set('scope',value),evidence:span(broad?restriction:value)};
 expect(mapMemoryTopic(write(target,[edit]).topic,{cards:[]},text,{id:'n',at:2,order:2})).toMatchObject({description:goal,changes:[{field:'scope',value}]});
 const bad={...edit,value:goal.startsWith('проверить')?'production':'staging'};
 expect(()=>mapMemoryTopic(write(target,[bad]).topic,{cards:[]},text,{id:'n',at:2,order:2})).toThrow();
});
it('split requirement spans become one complete source-backed restriction with the same repair claim',()=>{
 const text='Remember my goal is review a service. Keep latency <20 ms and never cache authentication errors.';
 const target={kind:'new',description:'review a service',tags:[],mention:span('review a service')};
 const first=write(target,[set('latency_requirement','Keep latency <20 ms'),set('caching_requirement','never cache authentication errors')]);
 const second=write(target,[set('requirement','Keep latency <20 ms and never cache authentication errors.')]);
 expect(mapMemoryTopic(first.topic,{cards:[]},text,{id:'n',at:2,order:2})).toMatchObject({changes:[{field:'requirement',value:'Keep latency <20 ms and never cache authentication errors.',evidence:'Keep latency <20 ms and never cache authentication errors.'}]});
 if(first.topic.kind!=='write'||second.topic.kind!=='write')throw Error('fixture');
 expect(repairClaims(first.topic,{cards:[]},text)).toEqual(repairClaims(second.topic,{cards:[]},text));
 for(const edits of [
  [set('latency_requirement','Keep latency <20 ms')],
  [set('latency_requirement','Keep latency <20 ms'),set('caching_requirement','cache authentication errors')],
 ])expect(()=>mapMemoryTopic(write(target,edits).topic,{cards:[]},text,{id:'n',at:2,order:2})).toThrow();
});
it('typed validation identifies unsupported value without mutating memory',()=>{
 const catalog=cat(),before=structuredClone(catalog);
 try {mapMemoryTopic(write(existing,[set('scope','staging')]).topic,catalog,'Remember the audit covers production only, not staging.',{id:'n',at:2,order:2});throw Error('Expected rejection');}
 catch(error){expect(memoryValidationIssue(error)).toMatchObject({code:'value_mismatch',path:'topic.updates[0].edits[0].value',repairable:true});}
 expect(catalog).toEqual(before);
});
it('compound normalization cannot replace established field ownership or erase history',()=>{
 const catalog=cat();catalog.cards[0].changes.push({id:'requirement',at:1,order:2,field:'latency_requirement',value:'latency <30 ms',evidence:'latency <30 ms'});
 const before=structuredClone(catalog);
 const edits=[set('latency_requirement','Keep latency <20 ms'),set('caching_requirement','never cache authentication errors')];
 expect(()=>mapMemoryTopic(write(existing,edits).topic,catalog,'Remember the audit. Keep latency <20 ms and never cache authentication errors.',{id:'n',at:2,order:2})).toThrow('reuse its existing field');
 expect(catalog).toEqual(before);
});
for(const kind of ['dialogue','lookup_catalog'] as const)it(`non-write ${kind} is independent of stale pending write without a phrase guard`,async()=>{
 let saved:MemorySnapshot={revision:1,data:{catalog:{...cat(),pending:{intent:'write',question:'Which task?',text:'Remember the target version is v2.5.',source:{id:'old',at:1,order:0}}},covered:[],summary:'',facts:[],short:[],buffer:[],extracted:[]}};
 const original=structuredClone(saved.data!.catalog!.cards);
 const store:MemoryStore={load:async()=>structuredClone(saved),save:async next=>(saved={revision:next.revision+1,data:next.data})};
 const complete=vi.fn().mockResolvedValue({text:JSON.stringify({version:1,facts:[],topic:{kind}})});
 const memory=new SessionMemory(store,new MemoryProcessor({complete,context:{assess:async()=>({tokens:100,limit:20000}),summarize:async()=>''}}),'gpt-4o-mini');
 await memory.prepare([],[{role:'user',content:'Connection reset details please.'}],'new',undefined,{id:'new',at:2,order:2});
 expect(complete).toHaveBeenCalledTimes(1);expect(saved.data?.catalog?.pending).toBeUndefined();expect(saved.data?.catalog?.cards).toEqual(original);
});

const pendingReplies=[
 ['Tell me the connection reset policy for the audit.',false],
 ['I need the audit connection reset policy.',false],
 ['Расскажи о политике повторов для аудита.',false],
 ['Нужна политика повторов для аудита.',false],
 ['Maybe audit.',false],['Audit or release.',false],['Наверное аудит.',false],
 ['Cancel the audit update.',false],['Отмени обновление аудита.',false],
 ['Audit.',true],['For the audit.',true],['I mean the audit.',true],['Для аудита.',true],
] as const;
for(const [reply,authorized] of pendingReplies)it(`pending authorization uses the full reply: ${reply}`,()=>{
 const catalog=cat();catalog.cards[0].tags=['аудит'];
 catalog.cards.push({id:'release',description:'Release',tags:[],changes:[]});
 catalog.pending={intent:'write',text:'Remember the target version is v2.5.0.',question:'Which task?',source:{id:'pending',at:2,order:2}};
 const before=structuredClone(catalog);
 expect(identifiesTopic(catalog.cards,'audit','audit')).toBe(true);
 expect(clarificationSelects(catalog.cards,'audit',reply)).toBe(authorized);
 const quote=/[а-я]/iu.test(reply)?'аудит':'audit';
 const topic=write({...existing,mention:span(quote)},[{...set('version','v2.5.0'),evidence:{source:'pending',quote:'v2.5.0'}}]).topic;
 const map=()=>mapMemoryTopic(topic,catalog,reply,{id:'reply',at:3,order:3});
 if(authorized){expect(()=>applyTopic(catalog,map(),{id:'reply',at:3,order:3},reply)).not.toThrow();expect(catalog.cards[0].changes.at(-1)?.value).toBe('v2.5.0');}
 else{
  expect(map).toThrow();expect(catalog).toEqual(before);
  // Even bypassing the mapper cannot turn a target substring into permission.
  expect(()=>applyTopic(catalog,{action:'write',id:'audit',description:'Audit',tags:[],changes:[{field:'version',value:'v2.5.0',evidence:'v2.5.0'}]},{id:'reply',at:3,order:3},reply)).toThrow();
  expect(catalog).toEqual(before);
 }
});
