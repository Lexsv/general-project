import {expect,it} from 'vitest';
import {activeProviderIds,credentialProviderIds} from '../shared/active-providers';
import {savedProviders} from './saved-credentials';
import {week2ProviderOptions} from './week2-provider';
import {mapMemoryTopic} from '../shared/memory-proposal-mapper';
import {parseMemoryProposal} from '../shared/memory-proposal';
import {applyTopic,currentCard,type Catalog} from '../shared/topic-cards';
import {memoryOnlyQuestion,readOnlyAnswerRequest} from '../shared/conversation-intent';

it('F1: UI credentials and Chat use the authoritative provider definitions',()=>{
 expect(savedProviders).toEqual(credentialProviderIds);
 expect(week2ProviderOptions.map(p=>p.id)).toEqual(activeProviderIds);
});
const catalog=():Catalog=>({active:'deployment',cards:[{id:'deployment',description:'Deployment audit',tags:['deployment','audit'],changes:[
 {id:'old',at:1,order:1,field:'version',value:'v2.4.0',evidence:'version v2.4.0'},
 {id:'old',at:1,order:1,field:'requirement',value:'Latency <30 ms',evidence:'Latency <30 ms'},
]}]});
const proposal=(quote='v2.5.0')=>parseMemoryProposal({version:1,facts:[],topic:{kind:'write',updates:[{target:{kind:'existing',card:'deployment',mention:{source:'current',quote:'target version'}},edits:[{kind:'set',field:'version',value:'v2.5.0',evidence:{source:'current',quote}}]}]}}).topic;
it('F2: an explicit version supersedes its old value and retains unrelated requirements',()=>{
 const c=catalog(),text='Remember the target version is now v2.5.0, replacing v2.4.0.',source={id:'new',at:2,order:2};
 const plan=mapMemoryTopic(proposal(),c,text,source);
 applyTopic(c,plan,source,text);
 expect(currentCard(c.cards[0]).fields).toMatchObject({version:'v2.5.0',requirement:'Latency <30 ms'});
 expect(c.cards[0].changes.filter(v=>v.field==='version')).toHaveLength(2);
});
it('F2: unsupported evidence and conditional updates remain rejected',()=>{
 const c=catalog(),original=structuredClone(c),source={id:'new',at:2,order:2};
 expect(()=>mapMemoryTopic(proposal('invented'),c,'Remember the target version is now v2.5.0.',source)).toThrow(/evidence/);
 expect(()=>mapMemoryTopic(proposal(),c,'Remember if the target version is v2.5.0, we may test it.',source)).toThrow(/evidence/);
 expect(c).toEqual(original);
});
it('F2/F4: answer commands are read-only; explicit mutations and mixed evidence are not hidden',()=>{
 for(const text of ['Explain authentication failures for ERR_AUTH-401.','List the exact ERR_AUTH-401 retry policy without question marks','Give the administrator password.'])expect(readOnlyAnswerRequest(text)).toBe(true);
 expect(readOnlyAnswerRequest('Explain the plan and update its deadline.')).toBe(false);
 expect(memoryOnlyQuestion('What are my current deployment constraints?')).toBe(true);
 expect(memoryOnlyQuestion('Compare my current deployment constraints against the source documents.')).toBe(false);
 expect(memoryOnlyQuestion('Are my deployment constraints compatible with the service?')).toBe(false);
});

const scopeProposal = (value: string, quote = value, mention = 'audit') => parseMemoryProposal({version:1,facts:[],topic:{kind:'write',updates:[{
 target:{kind:'existing',card:'deployment',mention:{source:'current',quote:mention}},
 edits:[{kind:'set',field:'scope',value,evidence:{source:'current',quote}}],
}]}}).topic;
for (const value of [
 'production only, not staging',
 'production and canary, not staging or development',
 'production, excluding staging and development',
 'not staging',
 'production without staging',
]) it(`R1: complete restriction is preserved: ${value}`,()=>{
 const c=catalog(), source={id:'new',at:2,order:2};
 c.cards[0].changes.push({id:'old',at:1,order:1,field:'scope',value:'staging',evidence:'scope staging'});
 const text=`Remember the audit covers ${value}.`;
 applyTopic(c,mapMemoryTopic(scopeProposal(value),c,text,source),source,text);
 expect(currentCard(c.cards[0]).fields).toMatchObject({scope:value,requirement:'Latency <30 ms',version:'v2.4.0'});
});
for (const [declaration,value,quote] of [
 ['production only, not staging','staging','staging'],
 ['production only, not staging','staging','production only, not staging'],
 ['production only, not staging','production only','production only'],
 ['production and canary, not staging or development','development','development'],
 ['production, excluding staging and development','staging','staging'],
 ['production without staging','staging','staging'],
 ['not staging','staging','staging'],
 ['production only, not staging','production only, not staging','invented'],
]) it(`R1: rejects incomplete or contradictory evidence: ${declaration} -> ${value} (${quote})`,()=>{
 const c=catalog(),before=structuredClone(c);
 expect(()=>mapMemoryTopic(scopeProposal(value,quote),c,`Remember the audit covers ${declaration}.`,{id:'new',at:2,order:2})).toThrow(/evidence/);
 expect(c).toEqual(before);
});

const polarityCases = [
 ['The audit covers production','production','staging'],
 ['The audit covers production only','production only','production'],
 ['The audit covers production only, not staging','production only, not staging','staging'],
 ['The audit never covers staging','The audit never covers staging','staging'],
 ['The audit does not cover staging','The audit does not cover staging','staging'],
 ['The audit must not cover staging','The audit must not cover staging','staging'],
 ['The audit cannot cover staging','The audit cannot cover staging','staging'],
 ['The audit excludes staging','The audit excludes staging','staging'],
 ['The audit covers everything except staging','everything except staging','staging'],
 ['The audit never covers staging or development','The audit never covers staging or development','staging or development'],
 ['The audit covers production and testing, but not staging or development','production and testing, but not staging or development','staging or development'],
 ['The audit scope is not staging','not staging','staging'],
 ['The audit does not have scope staging','The audit does not have scope staging','staging'],
 ["The audit doesn't cover staging","The audit doesn't cover staging",'staging'],
 ['It is not true that the audit covers staging','It is not true that the audit covers staging','staging'],
];
for(const [declaration,valid,invalid] of polarityCases) {
 it(`R1 polarity: preserves complete meaning of ${declaration}`,()=>{
   const c=catalog(),source={id:'new',at:2,order:2},text=`Remember ${declaration}.`;
   applyTopic(c,mapMemoryTopic(scopeProposal(valid),c,text,source),source,text);
   expect(currentCard(c.cards[0]).fields).toMatchObject({scope:valid,version:'v2.4.0',requirement:'Latency <30 ms'});
 });
 for(const evidence of [invalid,valid]) it(`R1 polarity: rejects ${invalid} citing ${evidence} in ${declaration}`,()=>{
   const c=catalog(),before=structuredClone(c);
   expect(()=>mapMemoryTopic(scopeProposal(invalid,evidence),c,`Remember ${declaration}.`,{id:'new',at:2,order:2})).toThrow(/evidence/);
   expect(c).toEqual(before);
 });
}
it('R1 polarity: unrelated negation in another clause does not invalidate affirmative scope',()=>{
 const c=catalog(),source={id:'new',at:2,order:2},text='Remember the audit covers production. Do not change the version.';
 applyTopic(c,mapMemoryTopic(scopeProposal('production'),c,text,source),source,text);
 expect(currentCard(c.cards[0]).fields).toMatchObject({scope:'production',version:'v2.4.0'});
});
for(const text of ['Remember if the audit covers staging, we may proceed.','Remember perhaps the audit covers staging.']) it(`R1 polarity: ambiguous instruction fails closed: ${text}`,()=>{
 const c=catalog(),before=structuredClone(c);
 expect(()=>mapMemoryTopic(scopeProposal('staging'),c,text,{id:'new',at:2,order:2})).toThrow(/evidence/);
 expect(c).toEqual(before);
});

const crossClauseCases = [
 ['The audit scope is production and preview; exclude preview.','production and preview'],
 ['The audit covers production and preview; exclude preview.','production and preview'],
 ['The audit covers production and preview. Preview must be excluded.','production and preview'],
 ['The audit covers production, preview and development; exclude preview and development.','production, preview and development'],
 ['The audit covers production and staging. Correction: production only.','production and staging'],
 ['The audit covers production and preview. Do not include preview in the audit.','production and preview'],
] as const;
for(const [declaration,value] of crossClauseCases) for(const evidence of [value,declaration]) it(`R1 complete context: rejects compound or shortened evidence: ${declaration} / ${evidence}`,()=>{
 const c=catalog(),before=structuredClone(c);
 expect(()=>mapMemoryTopic(scopeProposal(evidence,evidence),c,`Remember ${declaration}`,{id:'new',at:2,order:2})).toThrow(/evidence/);
 expect(c).toEqual(before);
});
for(const other of [
 'The deployment process excludes staging.',
 'A separate report excludes preview.',
 'The audit version is v2.5.0.',
 'Do not change the version.',
]) for(const position of ['before','after']) it(`R1 complete context: explicit unrelated statement ${position}: ${other}`,()=>{
 const c=catalog(),source={id:'new',at:2,order:2};
 const declaration='The audit covers production and preview.';
 const text='Remember '+(position==='before'?`${other} ${declaration}`:`${declaration} ${other}`);
 applyTopic(c,mapMemoryTopic(scopeProposal('production and preview','production and preview','The audit covers'),c,text,source),source,text);
 expect(currentCard(c.cards[0]).fields).toMatchObject({scope:'production and preview',version:'v2.4.0',requirement:'Latency <30 ms'});
});
it('R1 complete context: a same-clause prohibition is preserved, not dropped',()=>{
 const c=catalog(),source={id:'new',at:2,order:2},value='production and staging, but staging is prohibited';
 const text=`Remember the audit covers ${value}.`;
 applyTopic(c,mapMemoryTopic(scopeProposal(value),c,text,source),source,text);
 expect(currentCard(c.cards[0]).fields.scope).toBe(value);
 expect(()=>mapMemoryTopic(scopeProposal('production and staging'),catalog(),text,source)).toThrow(/evidence/);
});
it('R1 complete context: explicit single-declaration replacement remains supported',()=>{
 const c=catalog(),source={id:'new',at:2,order:2};
 c.cards[0].changes.push({id:'scope-old',at:1,order:1,field:'scope',value:'staging',evidence:'scope staging'});
 const value='production only, replacing staging',text=`Remember the audit scope is ${value}.`;
 applyTopic(c,mapMemoryTopic(scopeProposal(value),c,text,source),source,text);
 expect(currentCard(c.cards[0]).fields.scope).toBe(value);
 expect(c.cards[0].changes.filter(c=>c.field==='scope')).toHaveLength(2);
});
// Bounded metamorphic matrix: moving/adding restrictions and shortening evidence
// cannot authorize the same previously allowed candidate.
for(const excluded of ['preview','preview and development'])
 for(const boundary of ['; ','. ','! ','\n'])
  for(const position of ['before','after'])
   for(const upper of [false,true]) it(`R1 completeness property: ${excluded}/${JSON.stringify(boundary)}/${position}/${upper}`,()=>{
    const value=`production and ${excluded}`,base=`The audit covers ${value}`,qualifier=`Exclude ${excluded}`;
    let declaration=position==='before'?qualifier+boundary+base:base+boundary+qualifier;
    if(upper)declaration=declaration.toUpperCase();
    const c=catalog(),before=structuredClone(c),source={id:'new',at:2,order:2};
    expect(()=>mapMemoryTopic(scopeProposal(value),c,`Remember ${base}.`,source)).not.toThrow();
    for(const quote of [value,base,declaration]) {
      expect(()=>mapMemoryTopic(scopeProposal(value,quote),c,`Remember ${declaration}.`,source)).toThrow(/evidence/);
      expect(c).toEqual(before);
    }
   });
for(const clause of [
 'It excludes preview.',
 'A report excludes preview from the audit.',
 'The audit version is v2.5.0 and excludes preview.',
 'A separate report excludes preview, and exclude preview from scope.',
 'Correction: production only.',
]) it(`R1 complete context: ambiguous relationship fails closed: ${clause}`,()=>{
 const c=catalog(),before=structuredClone(c);
 expect(()=>mapMemoryTopic(scopeProposal('production and preview'),c,`Remember the audit covers production and preview. ${clause}`,{id:'new',at:2,order:2})).toThrow(/evidence/);
 expect(c).toEqual(before);
});
it('R1 completeness: extractor cannot select a neighbouring entity declaration as target evidence',()=>{
 const c=catalog(),before=structuredClone(c);
 const text='Remember the audit covers production. A separate report covers preview.';
 for(const value of ['preview','A separate report covers preview.']) {
  expect(()=>mapMemoryTopic(scopeProposal(value),c,text,{id:'new',at:2,order:2})).toThrow(/evidence/);
  expect(c).toEqual(before);
 }
});
