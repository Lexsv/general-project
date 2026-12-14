import { retrievalStore } from "./knowledge-retrieval-state";
import { StrategyField } from "./knowledge-base-common";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import type { ReactNode, ReactElement } from "react";
const hooks = vi.hoisted(() => ({ cells: [] as any[], cursor: 0 }));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
  useState: (initial: any) => {
    const i = hooks.cursor++;
    if (!(i in hooks.cells))
      hooks.cells[i] = typeof initial === "function" ? initial() : initial;
    return [
      hooks.cells[i],
      (value: any) => {
        hooks.cells[i] =
          typeof value === "function" ? value(hooks.cells[i]) : value;
      },
    ];
  },
  useRef: (value: any) => {
    const i = hooks.cursor++;
    return hooks.cells[i] ?? (hooks.cells[i] = { current: value });
  },
  useMemo: (fn: any) => fn(),
}));
vi.mock("./knowledge-api", () => ({ answerRequest: vi.fn() }));
import { isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { KnowledgeAnswer, AnswerContent } from "./knowledge-base-answer";
import { DocumentPicker } from "./knowledge-document-picker";
import { answerRequest } from "./knowledge-api";
import { createProviderRegistry } from "../shared/provider-registry";
import type { DocumentRecord } from "../shared/knowledge-ingestion";
import type { ChunkBatch } from "../shared/knowledge-chunk-config";
import type { RagSource } from "../shared/knowledge-rag-config";
import { HybridCandidates } from "./knowledge-hybrid-candidates";
import { ModelSettingsDialog } from "./model-parameters-editor";
import { Alert, Slider, TableCell, TableRow } from "@mui/material";

const doc = {
  document_id: "doc",
  file_name: "synthetic.txt",
  file_type: "Text",
  processing_status: "Ready",
} as DocumentRecord;
const batch = {
  document_id: "doc",
  batch_id: "batch",
  strategy: "Structure-based",
  active: 1,
  integrity: "Passed",
  status: "Approved",
} as ChunkBatch;
const props = {
  docs: [doc],
  batches: [batch],
  registry: createProviderRegistry(),
  defaultModel: "gpt-5.6-luna",
};
const request = vi.mocked(answerRequest);
function nodes(node: ReactNode): ReactElement<Record<string, any>>[] {
  return Array.isArray(node)
    ? node.flatMap(nodes)
    : isValidElement<Record<string, any>>(node)
      ? [node, ...nodes(node.props.children)]
      : [];
}
function render() {
  hooks.cursor = 0;
  return nodes(KnowledgeAnswer(props));
}
function field(label: string) {
  return render().find((n) => n.props.label === label)!;
}
function ask() {
  return render().find((n) => n.props.children === "Ask")!;
}
async function flush() {
  for (let i = 0; i < 15; i++) await Promise.resolve();
}
beforeEach(() => {
  retrievalStore.refresh();
  hooks.cells = [];
  hooks.cursor = 0;
  request.mockReset();
  request.mockResolvedValue({ answer: "mock", sources: [] });
});
afterEach(() => vi.restoreAllMocks());

it("defaults to Vector Search with existing similarity controls and vector eligibility", () => {
  expect(field("Retrieval mode").props.value).toBe("vector");
  expect(field("Vector Top K").props.value).toBe("5");
  expect(field("Enable Similarity Threshold")).toBeDefined();
  expect(ask().props.disabled).toBe(true); // no indexed vectors
});

it("lexical mode enables approved unembedded documents, hides similarity settings and sends its own Top K", async () => {
  field("Enable Similarity Threshold").props.control.props.onChange(null, true);
  field("Retrieval mode").props.onChange({ target: { value: "lexical" } });
  expect(field("Enable Similarity Threshold")).toBeUndefined();
  expect(field("Lexical Top K").props.value).toBe("5");
  expect(ask().props.disabled).toBe(true);
  field("Your question").props.onChange({target:{value:"get_user"}});
  expect(ask().props.disabled).toBe(false);
  field("Lexical Top K").props.onChange({ target: { value: "2" } });
  field("Your question").props.onChange({ target: { value: "get_user" } });
  const picker = render().find((n) => n.type === DocumentPicker)!;
  expect(picker.props.retrievalMode).toBe("lexical");
  picker.props.change(["doc"]);
  ask().props.onClick();
  await flush();
  expect(request.mock.lastCall?.[0]).toEqual(
    expect.objectContaining({
      question: "get_user",
      retrievalMode: "lexical",
      topK: 2,
      threshold: null,
      documentIds: ["doc"],
    }),
  );
  field("Retrieval mode").props.onChange({ target: { value: "vector" } });
  expect(field("Vector Top K").props.value).toBe("5");
  expect(field("Enable Similarity Threshold").props.control.props.checked).toBe(
    true,
  );
});

it("validates lexical Top K, blocks an empty scope and prevents duplicate submissions while busy", async () => {
  field("Retrieval mode").props.onChange({ target: { value: "lexical" } });
  field("Lexical Top K").props.onChange({ target: { value: "0" } });
  expect(ask().props.disabled).toBe(true);
  field("Lexical Top K").props.onChange({ target: { value: "3" } });
  const picker = render().find((n) => n.type === DocumentPicker)!;
  picker.props.change([]);
  expect(ask().props.disabled).toBe(true);
  picker.props.change(["doc"]);
  field("Your question").props.onChange({ target: { value: "ERR_CACHE-409" } });
  let resolve!: (v: any) => void;
  request.mockImplementation(() => new Promise((yes) => (resolve = yes)));
  const button = ask();
  button.props.onClick();
  button.props.onClick();
  await flush();
  expect(request).toHaveBeenCalledTimes(1);
  expect(render().some(n=>n.props.children==="Stop")).toBe(true);
  resolve({ sources: [] });
  await flush();
  expect(ask().props.disabled).toBe(false);
});

it("document picker uses lexical batch availability independently of vector jobs and strategy", () => {
  hooks.cursor = 0;
  const tree = nodes(
    DocumentPicker({
      docs: [doc],
      batches: [batch],
      index: { jobs: [], eligible: [] },
      strategy: "Structure-based",
      retrievalMode: "lexical",
      selection: null,
      change: vi.fn(),
      disabled: false,
    }),
  );
  const picker = tree.find((n) => Array.isArray(n.props.options))!;
  expect(picker.props.value).toEqual([doc]);
  expect(picker.props.getOptionDisabled(doc)).toBe(false);
  hooks.cursor = 0;
  const wrong = nodes(
    DocumentPicker({
      docs: [doc],
      batches: [batch],
      index: { jobs: [], eligible: [] },
      strategy: "Fixed Size",
      retrievalMode: "lexical",
      selection: null,
      change: vi.fn(),
      disabled: false,
    }),
  );
  expect(
    wrong
      .find((n) => Array.isArray(n.props.options))!
      .props.getOptionDisabled(doc),
  ).toBe(true);
});

it("renders lexical source, rank and BM25 precision without a cosine label; vector results retain cosine", () => {
  const source = {
    ref: "S1",
    chunk_id: "c",
    document_id: "doc",
    batch_id: "b",
    file_name: "synthetic.txt",
    title: "Test",
    source: "synthetic.txt",
    section: null,
    page_references: [],
    text: "get_user",
    chunking_strategy: "Fixed Size",
    score: -0.000001,
    rank: 1,
    search_source: "lexical",
  } as RagSource;
  const html = renderToStaticMarkup(
    <AnswerContent busy={false} result={{ sources: [source] }} />,
  );
  expect(html).toContain(">BM25<");
  expect(html).toContain("rank 1 · BM25 -0.000001");
  expect(html).toContain("lower scores are better");
  expect(html).not.toContain("Ranked by Cosine");
  expect(
    renderToStaticMarkup(
      <AnswerContent
        busy={false}
        result={{
          sources: [{ ...source, search_source: "vector", score: 0.8 }],
        }}
      />,
    ),
  ).toContain("Ranked by Cosine similarity");
});

it("Hybrid exposes independent settings, preserves every mode's settings and keeps approved unindexed documents selectable", async () => {
  field("Vector Top K").props.onChange({target:{value:"8"}});
  field("Enable Similarity Threshold").props.control.props.onChange(null,true);
  field("Retrieval mode").props.onChange({target:{value:"lexical"}});
  field("Lexical Top K").props.onChange({target:{value:"7"}});
  field("Retrieval mode").props.onChange({target:{value:"hybrid"}});
  expect(field("Vector Top K").props.value).toBe("3");
  expect(field("Lexical Top K").props.value).toBe("3");
  expect(field("Final Top K").props.value).toBe("5");
  expect(ask().props.disabled).toBe(true);
  field("Your question").props.onChange({target:{value:"original_function ERR-42"}});
  expect(ask().props.disabled).toBe(false);
  field("Vector Top K").props.onChange({target:{value:"2"}});
  field("Lexical Top K").props.onChange({target:{value:"4"}});
  field("Final Top K").props.onChange({target:{value:"6"}});
  render().find(n=>n.type===DocumentPicker)!.props.change(["doc"]);
  field("Your question").props.onChange({target:{value:"original_function ERR-42"}});
  ask().props.onClick();await flush();
  expect(request.mock.lastCall?.[0]).toEqual(expect.objectContaining({retrievalMode:"hybrid",question:"original_function ERR-42",documentIds:["doc"],vectorTopK:2,lexicalTopK:4,finalTopK:6,threshold:.3}));
  field("Retrieval mode").props.onChange({target:{value:"vector"}});expect(field("Vector Top K").props.value).toBe("8");
  field("Retrieval mode").props.onChange({target:{value:"lexical"}});expect(field("Lexical Top K").props.value).toBe("7");
  field("Retrieval mode").props.onChange({target:{value:"hybrid"}});
  expect(field("Vector Top K").props.value).toBe("2");expect(field("Lexical Top K").props.value).toBe("4");expect(field("Final Top K").props.value).toBe("6");
});

it("keeps Hybrid labels above full-width fields and preserves the threshold through mode changes", () => {
  field("Retrieval mode").props.onChange({target:{value:"hybrid"}});
  expect(field("Retrieval mode").props.fullWidth).toBe(true);
  expect(render().find(n=>n.type===StrategyField)!.props.value).toBe("Structure-based");
  for(const label of ["Vector Top K","Lexical Top K","Final Top K"]) {
    const input=field(label);
    expect(input.props.slotProps.htmlInput).toMatchObject({min:1,max:20,step:1});
    expect(input.props.slotProps.htmlInput["aria-labelledby"]).toBe("rag-"+label.toLowerCase().replaceAll(" ","-"));
  }
  const slider=()=>render().find(n=>n.type===Slider)!;
  expect(slider().props.marks).toEqual([0,.25,.5,.75,1].map(value=>({value,label:value.toFixed(2)})));
  expect(slider().props.disabled).toBe(true);
  field("Enable Similarity Threshold").props.control.props.onChange(null,true);
  slider().props.onChange(null,.75);
  field("Retrieval mode").props.onChange({target:{value:"lexical"}});
  expect(slider()).toBeUndefined();
  field("Retrieval mode").props.onChange({target:{value:"hybrid"}});
  expect(slider().props.value).toBe(.75);
  expect(slider().props.disabled).toBe(false);
});

it("Hybrid validates each Top K, prevents duplicate requests, displays busy state and presents persisted degradation", async () => {
  field("Retrieval mode").props.onChange({target:{value:"hybrid"}});
  for(const label of ["Vector Top K","Lexical Top K","Final Top K"]) {
    field(label).props.onChange({target:{value:"21"}});expect(ask().props.disabled).toBe(true);
    field(label).props.onChange({target:{value:"3"}});
  }
  field("Your question").props.onChange({target:{value:"evidence"}});
  let resolve!: (value:any)=>void;request.mockImplementation(()=>new Promise(yes=>resolve=yes));
  const button=ask();button.props.onClick();button.props.onClick();await flush();
  expect(request).toHaveBeenCalledTimes(1);expect(render().some(n=>n.props.children==="Stop")).toBe(true);
  expect(render().find(n=>n.type===AnswerContent)!.props.busy).toBe(true);
  const warning="Vector Search is unavailable. The answer uses Lexical Search results only.";
  resolve({answer:"mock [S1]",warning,sources:[]});await flush();
  const answer=render().find(n=>n.type===AnswerContent)!;
  expect(answer.props.busy).toBe(false);expect(answer.props.result.warning).toBe(warning);
  expect(nodes(AnswerContent(answer.props as any)).find(n=>n.type===Alert&&n.props.children===warning)).toBeDefined();
});

it("Hybrid warnings are visible for either failed mechanism, both failures, and partial failure with insufficient evidence", () => {
  for(const warning of ["Vector Search is unavailable. The answer uses Lexical Search results only.","Lexical Search is unavailable. The answer uses Vector Search results only.","Both retrieval mechanisms failed. No answer was generated."]) {
    const html=renderToStaticMarkup(<AnswerContent busy={false} result={{warning,error:warning.startsWith("Both")?warning:undefined,answer:"Insufficient knowledge base context.",insufficient:true,sources:[]}}/>);
    expect(html).toContain(warning);expect(html).toContain('role="alert"');
  }
  expect(renderToStaticMarkup(<AnswerContent busy={false} result={{answer:"Insufficient knowledge base context.",insufficient:true,sources:[]}}/>)).not.toContain("Search is unavailable");
});

it("Hybrid comparison includes unselected candidates, preserves zero values and displays dashes for absent mechanism scores", () => {
  const base={ref:"S1",document_id:"doc",batch_id:"batch",source:"synthetic.txt",title:"Synthetic",section:null,chunk_id:"both",file_name:"synthetic.txt",text:"original evidence",chunking_strategy:"Fixed Size",page_references:[],score:2/61,rrf_score:2/61,vector_rank:1,cosine_similarity:0,lexical_rank:1,bm25_score:-.001,final_rank:1,selected:true,included_in_context:true} as RagSource;
  const hybrid={vectorTopK:3,lexicalTopK:3,finalTopK:1,outcomes:{vector:{status:"success",candidateCount:1},lexical:{status:"success",candidateCount:2}},degraded:false,warning:null,uniqueMergedCount:2,candidates:[base,{...base,chunk_id:"lexical-only",vector_rank:null,cosine_similarity:null,lexical_rank:2,rrf_score:1/62,final_rank:2,selected:false,included_in_context:false}]} as const;
  const tree=nodes(HybridCandidates({hybrid:hybrid as any}));
  const rows=tree.filter(n=>n.type===TableRow&&n.key);
  expect(rows.map(n=>n.key)).toEqual(["both","lexical-only"]);
  const cells=nodes(rows[1].props.children).filter(n=>n.type===TableCell);
  expect(cells[2].props.children).toBe("—");expect(cells[3].props.children).toBe("—");
  expect(nodes(rows[0]).filter(n=>n.type===TableCell)[3].props.children).toBe("0.00000");
  const html=renderToStaticMarkup(<HybridCandidates hybrid={hybrid as any}/>);
  for(const label of ["Vector Rank","Cosine Similarity","Lexical Rank","BM25 Score","RRF Score","Final Rank","Included in Context","Outside Final Top K","original evidence"]) expect(html).toContain(label);
});

it("steps each independent Top K by one, stops at 1–20 and keeps accessible labels", () => {
  const step=(name:string)=>render().find(n=>n.props["aria-label"]===name)!;
  expect(field("Vector Top K").props.value).toBe("5");
  expect(field("Lexical Top K")).toBeUndefined();
  step("Decrease Vector Top K").props.onClick();
  expect(field("Vector Top K").props.value).toBe("4");
  field("Retrieval mode").props.onChange({target:{value:"hybrid"}});
  for(const label of ["Vector Top K","Lexical Top K","Final Top K"]) {
    field(label).props.onChange({target:{value:"1"}});
    expect(step("Decrease "+label).props.disabled).toBe(true);
    expect(step("Increase "+label).props.disabled).toBe(false);
    step("Increase "+label).props.onClick();expect(field(label).props.value).toBe("2");
    field(label).props.onChange({target:{value:"20"}});
    expect(step("Increase "+label).props.disabled).toBe(true);
    step("Decrease "+label).props.onClick();expect(field(label).props.value).toBe("19");
    expect(field(label).props.slotProps.htmlInput["aria-labelledby"]).toBe("rag-"+label.toLowerCase().replaceAll(" ","-"));
  }
  field("Retrieval mode").props.onChange({target:{value:"vector"}});
  expect(field("Vector Top K").props.value).toBe("4");
});

it("opens model settings as an accessible dialog and retains selections after dismissal", () => {
  const gear=()=>nodes(render().find(n=>n.props.title==="Question")!.props.aside).find(n=>n.props["aria-label"]==="Open Model Settings")!;
  const dialog=()=>render().find(n=>n.type===ModelSettingsDialog)!;
  expect(dialog().props.open).toBe(false);
  gear().props.onClick();
  expect(dialog().props.open).toBe(true);
  expect(dialog().props.title).toBe("Model Settings");
  expect(gear().props["aria-controls"]).toBe(dialog().props.id);
  expect(gear().props["aria-expanded"]).toBe(true);
  const contents=nodes(dialog().props.children);
  expect(contents.filter(n=>n.props.select).map(n=>n.props.label)).toEqual(["Conversational provider","Conversational model"]);
  field("Conversational provider").props.onChange({target:{value:"opencode-console"}});
  expect(field("Conversational provider").props.value).toBe("opencode-console");
  field("Conversational provider").props.onChange({target:{value:"openai"}});
  const model=props.registry.modelOptionsFor("openai").find(m=>m!==props.defaultModel)!;
  field("Conversational model").props.onChange({target:{value:model}});
  expect(field("Conversational model").props.value).toBe(model);
  dialog().props.onClose();
  expect(dialog().props.open).toBe(false);
  gear().props.onClick();
  expect(field("Conversational model").props.value).toBe(model);
  expect(field("Conversational provider").props.value).toBe("openai");
  dialog().props.onClose();
  expect(gear().props["aria-expanded"]).toBe(false);
  expect(request).not.toHaveBeenCalled();
});

it("places strategy radios before retrieval mode and the mode-specific steppers immediately after it", () => {
  field("Retrieval mode").props.onChange({target:{value:"hybrid"}});
  const settings=render().find(n=>n.props.title==="Retrieval Settings")!;
  const fields=nodes(settings.props.children).filter(n=>n.type===StrategyField||["Retrieval mode","Vector Top K","Lexical Top K","Final Top K"].includes(n.props.label));
  expect(fields.map(n=>n.type===StrategyField ? "Chunking strategy" : n.props.label)).toEqual(["Chunking strategy","Retrieval mode","Vector Top K","Lexical Top K","Final Top K"]);
});

it("requires a nonblank question for button activation regardless of RAG and revalidates after clearing", () => {
  for(const enabled of [true,false]) {
    field("Enable RAG").props.control.props.onChange(null,enabled);
    field("Retrieval mode").props.onChange({target:{value:"lexical"}});
    for(const value of [""," \t\n "]) {
      field("Your question").props.onChange({target:{value}});
      expect(ask().props.disabled).toBe(true);
      ask().props.onClick();
      expect(request).not.toHaveBeenCalled();
    }
    field("Your question").props.onChange({target:{value:"Valid question"}});
    expect(ask().props.disabled).toBe(false);
    field("Your question").props.onChange({target:{value:""}});
    expect(ask().props.disabled).toBe(true);
  }
});

it("requires eligible selected documents only with RAG, and disables submission while loading", async () => {
  field("Retrieval mode").props.onChange({target:{value:"lexical"}});
  render().find(n=>n.type===DocumentPicker)!.props.change([]);
  field("Your question").props.onChange({target:{value:"  Direct question  "}});
  expect(ask().props.disabled).toBe(true);ask().props.onClick();expect(request).not.toHaveBeenCalled();
  field("Enable RAG").props.control.props.onChange(null,false);
  expect(ask().props.disabled).toBe(false);
  let resolve!:(value:any)=>void;request.mockImplementation(()=>new Promise(done=>resolve=done));
  const button=ask();button.props.onClick();button.props.onClick();await flush();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.lastCall?.[0]).toEqual(expect.objectContaining({question:"Direct question",enabled:false,documentIds:null}));
  expect(render().some(n=>n.props.children==="Stop")).toBe(true);expect(field("Your question").props.disabled).toBe(true);
  resolve({answer:"mock",sources:[]});await flush();expect(ask().props.disabled).toBe(false);
  field("Enable RAG").props.control.props.onChange(null,true);expect(ask().props.disabled).toBe(true);
  render().find(n=>n.type===DocumentPicker)!.props.change(["doc"]);expect(ask().props.disabled).toBe(false);
  field("Your question").props.onChange({target:{value:""}});expect(ask().props.disabled).toBe(true);
});

it("guards keyboard submission using the same validation and preserves multiline/IME input", async () => {
  field("Enable RAG").props.control.props.onChange(null,false);
  const enter=(ctrlKey=false,metaKey=false,isComposing=false)=>({key:"Enter",ctrlKey,metaKey,nativeEvent:{isComposing},preventDefault:vi.fn()});
  for(const value of [""," \t\n "]) {
    field("Your question").props.onChange({target:{value}});
    field("Your question").props.onKeyDown(enter(true));field("Your question").props.onKeyDown(enter(false,true));
    expect(request).not.toHaveBeenCalled();
  }
  field("Your question").props.onChange({target:{value:"Valid question"}});
  const newline=enter();field("Your question").props.onKeyDown(newline);
  field("Your question").props.onKeyDown(enter(true,false,true));
  expect(newline.preventDefault).not.toHaveBeenCalled();expect(request).not.toHaveBeenCalled();
  field("Enable RAG").props.control.props.onChange(null,true);
  field("Your question").props.onKeyDown(enter(true));expect(request).not.toHaveBeenCalled(); // no vector index
  field("Retrieval mode").props.onChange({target:{value:"lexical"}});
  field("Your question").props.onKeyDown(enter(false,true));await flush();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.lastCall?.[0]).toEqual(expect.objectContaining({question:"Valid question",enabled:true,retrievalMode:"lexical"}));
});

it("recalculates document eligibility when switching strategy radios and disables them with RAG off",()=>{
 const strategy=()=>render().find(n=>n.type===StrategyField)!;
 field("Your question").props.onChange({target:{value:"Valid question"}});
 field("Retrieval mode").props.onChange({target:{value:"lexical"}});
 expect(strategy().props.value).toBe("Structure-based");expect(ask().props.disabled).toBe(false);
 strategy().props.change("Fixed Size");expect(strategy().props.value).toBe("Fixed Size");expect(ask().props.disabled).toBe(true);
 strategy().props.change("Structure-based");expect(ask().props.disabled).toBe(false);
 field("Enable RAG").props.control.props.onChange(null,false);expect(strategy().props.disabled).toBe(true);
 field("Enable RAG").props.control.props.onChange(null,true);expect(strategy().props.disabled).toBe(false);expect(strategy().props.value).toBe("Structure-based");
});
