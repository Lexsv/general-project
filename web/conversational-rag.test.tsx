import { it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createElement,
  isValidElement,
  type ReactNode,
  type ReactElement,
} from "react";
import { defaultChatRag, initializeChatRagSettings, useChatRagSettings } from "./conversational-rag-settings";
import { ConversationExecution } from "./conversational-rag-details";
import { AnswerMarkdown } from "./answer-markdown";
import {
  HistoryExecutionDetails,
  historicalContext,
  type HistoryRecord,
} from "./knowledge-history-details";
import { renderRetrievalSettings } from "./knowledge-retrieval-settings";
import { KnowledgeBaseWorkspace } from "./knowledge-base-workspace";
import { createProviderRegistry } from "../shared/provider-registry";
import { buildConversationTimeline, SessionChat } from "./knowledge-chat-workspace";
import { createManagerConversation } from "../shared/manager-agent";
import { restoreHistory, type HistoryEvent } from "../shared/conversation-history";
import { createBuiltInToolRegistry } from "../shared/tool-runtime";
const record: HistoryRecord = {
  id: "response-one",
  started_at: 1,
  status: "completed",
  request: {
    enabled: true,
    question: "What about its expiry?",
    provider: "openai",
    model: "mock",
    strategy: "Fixed Size",
    retrievalMode: "lexical",
  },
  result: {
    answer: "Thirty days [S1].",
    conversation: {
      originalQuestion: "What about its expiry?",
      standaloneQuestion: "ERR-42 expiry",
      memory: [{ role: "system", content: "Goal: ERR-42 audit" }],
      reconstruction: {
        status: "succeeded",
        provider: "openai",
        model: "mock",
      },
    },
    sources: [
      {
        ref: "S1",
        chunk_id: "chunk-one",
        file_name: "policy.txt",
        section: "Retention",
        text: "Thirty days.",
        included_in_context: true,
      },
    ],
    quotationValidation: {
      confirmed: [{ ref: "S1", text: "Thirty days." }],
      unconfirmed: [],
      unverifiedReferences: [],
      metrics: {},
    } as any,
  },
};
function nodes(n: ReactNode): ReactElement<any>[] {
  return Array.isArray(n)
    ? n.flatMap(nodes)
    : isValidElement(n)
      ? [n as ReactElement<any>, ...nodes((n.props as any).children)]
      : [];
}
it("new chat configurations require opting into RAG and Query Analysis", () => {
  expect(defaultChatRag.enabled).toBe(false);
  expect(defaultChatRag.queryAnalysis).toBe(false);
  expect(defaultChatRag.vectorTopK).toBe(3);
  expect(defaultChatRag.finalTopK).toBe(5);
});

it('initializes only new per-session preferences and preserves saved ON/OFF choices',()=>{
 const values=new Map<string,string>();
 vi.stubGlobal('localStorage',{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)});
 try{
  initializeChatRagSettings('new');
  expect(JSON.parse(values.get('d25-rag-new')!).config).toEqual({enabled:false,queryAnalysis:false,documentIds:null});
  for(const enabled of [false,true]){
   const saved=JSON.stringify({config:{enabled,queryAnalysis:true,documentIds:['kept']}});
   values.set('d25-rag-existing',saved);initializeChatRagSettings('existing');
   expect(values.get('d25-rag-existing')).toBe(saved);
  }
  function Settings({session}:{session:string}){const rag=useChatRagSettings(session,true);return <span>{JSON.stringify(rag.settings)}</span>;}
  expect(renderToStaticMarkup(<Settings session="new"/>)).toContain('&quot;enabled&quot;:false');
  expect(renderToStaticMarkup(<Settings session="existing"/>)).toContain('&quot;enabled&quot;:true');
  expect(renderToStaticMarkup(<Settings session="old-without-preference"/>)).toContain('&quot;enabled&quot;:false');
  expect(values.has('d25-rag-old-without-preference')).toBe(false);
 }finally{vi.unstubAllGlobals();}
});

it('renders each response once with message-level details outside Logs and Session Stats',()=>{
 const state=createManagerConversation('UI refinement');
 state.messages.push({id:'answer',conversationId:state.conversation.id,runId:'run',createdAt:1,type:'text',role:'assistant',text:record.result!.answer!,rag:record});
 const html=renderToStaticMarkup(<SessionChat initialConversation={state} title="UI refinement" registry={createProviderRegistry()} toolRegistry={createBuiltInToolRegistry()} openAIModel="gpt-5.6-luna"/>);
 expect(html.match(/aria-label="Execution details for response-one"/g)).toHaveLength(1);
 const stats=html.slice(html.indexOf('aria-label="Session stats"'));
 expect(stats).not.toContain('Execution details for response-one');
 expect(stats).not.toContain('Thirty days');
});
it.each(["vector", "lexical", "hybrid"] as const)(
  "shares %s retrieval controls, limits and independent Top K callbacks with Q&A",
  (mode) => {
    const changed = vi.fn(),
      base = {
        enabled: true,
        busy: false,
        strategy: "Fixed Size" as const,
        setStrategy: vi.fn(),
        retrievalMode: mode,
        setRetrievalMode: vi.fn(),
        k: "5",
        setK: changed,
        lexicalK: "4",
        setLexicalK: changed,
        hybridVectorK: "3",
        setHybridVectorK: changed,
        hybridLexicalK: "4",
        setHybridLexicalK: changed,
        finalK: "5",
        setFinalK: changed,
        threshold: 0.3,
        setThreshold: vi.fn(),
        thresholdEnabled: true,
        setThresholdEnabled: vi.fn(),
        setResult: vi.fn(),
      };
    const html = renderToStaticMarkup(renderRetrievalSettings(base));
    expect(html).toContain("Retrieval Settings");
    expect(html).toContain("Structure-based");
    expect(html).toContain(
      mode === "lexical" ? "Lexical Top K" : "Vector Top K",
    );
    expect(html.includes("Final Top K")).toBe(mode === "hybrid");
    expect(html.includes("Similarity threshold")).toBe(mode !== "lexical");
    const plus = nodes(renderRetrievalSettings(base)).find(
      (n) =>
        n.props["aria-label"] ===
        "Increase " + (mode === "lexical" ? "Lexical" : "Vector") + " Top K",
    )!;
    plus.props.onClick();
    expect(changed).toHaveBeenCalledWith(
      mode === "hybrid" ? "4" : mode === "lexical" ? "5" : "6",
    );
  },
);
it("response diagnostics survive conversation event restoration and timeline conversion", () => {
  const state = createManagerConversation("Synthetic"),
    payload = {
      id: "assistant",
      conversationId: state.conversation.id,
      runId: "run",
      createdAt: 1,
      type: "text" as const,
      role: "assistant" as const,
      text: "Thirty days [S1].",
      rag: record,
    };
  const restored = restoreHistory(state, [
    {
      id: "event",
      sessionId: state.conversation.id,
      type: "message",
      sequence: 1,
      payload,
    },
  ]);
  expect(restored.messages[0].rag).toEqual(record);
  const event = buildConversationTimeline(restored, createBuiltInToolRegistry()).find(
    (e) => e.kind === "message",
  );
  expect(event).toMatchObject({ rag: record });
  const snapshot = JSON.stringify(record);
  payload.rag = { ...record, id: "later" };
  expect(JSON.stringify(restored.messages[0].rag)).toBe(snapshot);
});
it("chat citations use canonical controls and trusted source/section/quotation tooltip metadata", () => {
  const tree = nodes(<ConversationExecution record={record} answer />);
  const html = renderToStaticMarkup(tree[0]);
  expect(html).toContain("Execution details");
  expect(html).toContain("[S1]");
  const staticAnswer = renderToStaticMarkup(
    <AnswerMarkdown
      text="Thirty days [S1]."
      onCitation={() => {}}
      verifiedRefs={["S1"]}
      citationTitles={{ S1: "policy.txt · Retention · Thirty days." }}
    />,
  );
  expect(staticAnswer).toContain("policy.txt · Retention · Thirty days.");
  expect(staticAnswer).toContain("background-color:#fff2ad");
});
it("existing Execution Details renders selected task memory and reconstructs no current chunks", () => {
  expect(historicalContext(record)[0].text).toBe("Thirty days.");
  const html = renderToStaticMarkup(
    <ConversationExecution record={record} label="Answer one" />,
  );
  expect(html).toContain("Answer one");
  expect(html).not.toContain("fetch(");
});

it("chat knowledge controls form a compact settings section without retrieval controls",()=>{
 function Settings(){return useChatRagSettings("menu-fixture",true).render(false);}
 const html=renderToStaticMarkup(<Settings/>);
 for(const text of ["Knowledge Base settings","Knowledge Base","Enable RAG","Query Analysis","Select Documents"])expect(html).toContain(text);
 expect(html).not.toContain("Retrieval Settings");expect(html).not.toContain("Top K");expect(html).not.toContain("Similarity threshold");
});
it("chat keeps MCP tools and statistics without exposing knowledge panels outside the closed gear menu",()=>{
 const state=createManagerConversation("Menu fixture");state.conversation.fullContext=true;
 const html=renderToStaticMarkup(<SessionChat initialConversation={state} title="Menu fixture" registry={createProviderRegistry()} toolRegistry={createBuiltInToolRegistry()} openAIModel="gpt-5.6-luna"/>);
 expect(html).toContain("Add Tools");expect(html).toContain("Open chat settings");expect(html).toContain("Session stats");
 expect(html).not.toContain("Knowledge Base settings");expect(html).not.toContain("Retrieval Settings");
});
