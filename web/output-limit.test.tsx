import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ollamaAdapter } from "../shared/ollama-adapter";
import { ollamaModel } from "../shared/ollama-protocol";
import { outputLimitDiagnostic, capturedThinking, capturedAnswer } from "../shared/completion-diagnostic";
import { technicalStatus } from "../shared/result-status";
import { technicalExplanation } from "../shared/result-explanations";
import { ParticipantDetails } from "./results";
import { tableFixtureRuns } from "./result-table-fixture";
import { filterRunGroups } from "./experiment-results";
import { comparisonCells, comparisonDetails, comparisonDocument } from "./comparison-report-pdf";
import { compareRuns } from "./comparison-report";
import { totals, type Attempt } from "../shared/models";
import { executeWithSavedProvider } from "./saved-provider-execution";

// User-supplied captured envelope; "..." is the supplied reasoning placeholder,
// not a claim to have recovered the original full reasoning trace.
const payload = JSON.parse(readFileSync(new URL("./fixtures/ollama-output-limit.json", import.meta.url), "utf8"));
const model = ollamaModel("fixture:chat", { capabilities: ["completion", "thinking"], model_info: {"general.architecture":"fixture","fixture.context_length":8192} });
const receipt = (body = payload): Attempt => ({id:"captured",status:"incomplete",text:"",ms:1000,usage:{input:40,output:2048},executionParameters:{think:true,options:{num_predict:2048}},evidence:{response:{status:200,representation:"json",body}}});
afterEach(()=>vi.unstubAllGlobals());

it.each(["", "Partial final answer"])("maps native length completion without losing output or accounting (%s)", async text=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({...payload,message:{...payload.message,content:text}}));
 const result=await ollamaAdapter(()=>model,fetcher)("",{settings:{model:model.id,maxTokens:2048},instructions:"Synthetic",input:"Question"});
 const attempt={id:"new",...result};
 expect(result).toMatchObject({status:"incomplete",incompleteReason:"max_output_tokens",text,usage:{output:2048}});
 expect(outputLimitDiagnostic(attempt)).toEqual({code:"OUTPUT_LIMIT_REACHED",nativeReason:"length",httpStatus:200});
 expect(technicalStatus(attempt)).toBe("output-limit-reached");
 expect(technicalExplanation(attempt)).toContain(text?"partial answer is preserved":"before producing a final answer");
 expect(capturedThinking(attempt)).toBe("...");
 expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string).options.num_predict).toBe(2048);
 expect(fetcher).toHaveBeenCalledTimes(1);
});
it.each([
 ["succeeded",{...payload,done_reason:"stop"},undefined,"succeeded"],
 ["timed-out",payload,undefined,"timed-out"],
 ["failed",payload,{category:"timeout",summary:"Timeout"},"timed-out"],
 ["failed",payload,{category:"server",summary:"Unavailable"},"failed"],
 ["incomplete",{...payload,done_reason:undefined},undefined,"incomplete"],
 ["incomplete",{...payload,done:false},undefined,"incomplete"],
 ["incomplete",{eval_count:2048},undefined,"incomplete"],
] as const)("keeps %s / %j distinct",(status,body,failure,expected)=>{
 const a={...receipt(body),status,failure} as Attempt;
 expect(technicalStatus(a)).toBe(expected);expect(outputLimitDiagnostic(a)).toBeUndefined();
});
it("does not label HTTP errors or missing historical evidence as output-limit termination",()=>{
 const a=receipt();a.evidence!.response={status:503,body:payload};expect(outputLimitDiagnostic(a)).toBeUndefined();
 delete a.evidence;expect(technicalStatus(a)).toBe("incomplete");expect(capturedThinking(a)).toBeUndefined();
 a.incompleteReason="max_output_tokens";expect(outputLimitDiagnostic(a)?.code).toBe("OUTPUT_LIMIT_REACHED");expect(outputLimitDiagnostic(a)?.nativeReason).toBeUndefined();
});
it.each([
 ["openai",{status:"incomplete",incomplete_details:{reason:"max_output_tokens"},output:[{type:"message",content:[{type:"output_text",text:"Partial"}]}]}],
 ["opencode-console",{choices:[{message:{content:"Partial"},finish_reason:"length"}]}],
] as const)("preserves supported %s proxy completion metadata and partial output",async(provider,body)=>{
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json(body)));
 const attempt={id:'proxy',...await executeWithSavedProvider(provider,{model:'explicit-model',maxTokens:2048},'Role','Question')};
 expect(attempt).toMatchObject({status:'incomplete',text:'Partial',incompleteReason:'max_output_tokens'});
 expect(outputLimitDiagnostic(attempt)?.code).toBe('OUTPUT_LIMIT_REACHED');
});
it("projects captured historical partial output and reasoning independently without mutating receipts",()=>{
 const a=receipt({...payload,message:{content:"Partial original",thinking:"Actual synthetic thinking"}});
 const before=JSON.stringify(a);expect(capturedAnswer(a)).toBe("Partial original");expect(capturedThinking(a)).toBe("Actual synthetic thinking");
 expect(JSON.stringify(a)).toBe(before);expect(a.text).toBe("");
 expect(capturedThinking(receipt({usage:{reasoning_tokens:20}}))).toBeUndefined();
});
it("keeps details, prior attempts, filters and report diagnostics consistent without changing evaluation or totals",()=>{
 const run=structuredClone(tableFixtureRuns()[0]);run.results=run.results.slice(0,1);const result=run.results[0];
 result.expert.name="Synthetic expert";
 result.attempts=[{...receipt(),id:'prior'},receipt({...payload,message:{...payload.message,thinking:'**Synthetic reasoning**'}})];
 const before=JSON.stringify(run),usage=totals(result.attempts);
 const html=renderToStaticMarkup(<ParticipantDetails run={run} result={result} disabled refresh={()=>{}} retry={()=>{}}/>);
 expect(html).toContain('Technical status: Output Limit Reached');expect(html).toContain('Not evaluated');
 expect(html).toContain('OUTPUT_LIMIT_REACHED');expect(html).toContain('HTTP status');expect(html).toContain('Native completion reason');
 expect(html).toContain('2,048');expect(html).toContain('Thinking / Reasoning');expect(html).toContain('Copy reasoning');
 expect(html).toMatch(/aria-expanded="false"[^>]*>[\s\S]*?Thinking \/ Reasoning/);
 expect(html.indexOf('Thinking / Reasoning')).toBeGreaterThan(html.indexOf('Full answer'));
 expect(html.indexOf('Thinking / Reasoning')).toBeLessThan(html.indexOf('Captured role prompt'));
 expect(html.lastIndexOf('Response')).toBeGreaterThan(html.lastIndexOf('Attempt history'));
 expect(filterRunGroups([run],'','output-limit-reached')).toHaveLength(1);
 expect(filterRunGroups([run],'','unsuccessful')).toHaveLength(1);
 expect(filterRunGroups([run],'','timed-out')).toHaveLength(0);
 const rows=compareRuns([run]),details=comparisonDetails([run]);
 expect(rows[0].evaluated).toBe(0);expect(rows[0].output.sum).toBe(2048);
 expect(comparisonCells(rows[0],details).join(' ')).toContain('Output Limit Reached: 1');
 expect(JSON.stringify(comparisonDocument(rows,details,1))).toContain('OUTPUT_LIMIT_REACHED');
 expect(totals(result.attempts)).toEqual(usage);expect(usage.output).toBe(4096);expect(JSON.stringify(run)).toBe(before);
});
it("preserves successful native responses as successful even when token count equals the limit",async()=>{
 const fetcher=vi.fn<typeof fetch>(async()=>Response.json({...payload,done_reason:'stop',message:{content:'Complete'}}));
 const result=await ollamaAdapter(()=>model,fetcher)('',{settings:{model:model.id,maxTokens:2048},input:'Question',instructions:'Role'});
 expect(result.status).toBe('succeeded');expect(outputLimitDiagnostic({id:'complete',...result})).toBeUndefined();
});

it("shows only returned reasoning text/summaries, never encrypted reasoning or token-count substitutes",()=>{
 expect(capturedThinking(receipt({choices:[{message:{reasoning_content:'Returned reasoning'}}]}))).toBe('Returned reasoning');
 expect(capturedThinking(receipt({output:[{type:'reasoning',encrypted_content:'private',summary:[{type:'summary_text',text:'Returned summary'}]}]}))).toBe('Returned summary');
 expect(capturedThinking(receipt({output:[{type:'reasoning',encrypted_content:'private'}],usage:{reasoning_tokens:12}}))).toBeUndefined();
});
