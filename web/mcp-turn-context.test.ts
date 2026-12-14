import { expect, it } from "vitest";
import { ManagerAgent, createManagerConversation } from "../shared/manager-agent";
import {
  createManagerLlmAdapter,
  managerContextBudget,
} from "../shared/manager-llm-adapter";
import { createProviderRegistry } from "../shared/provider-registry";
import { MemoryProcessor, SessionMemory } from "../shared/session-memory";
import { ToolRegistry, type McpToolCatalogItem } from "../shared/tool-runtime";
import { compactToolExchange, completedMcpResult } from "../shared/mcp-turn-context";

it("only substitutes exact recoverable text and keeps distinct evidence, paths and block metadata", () => {
  const unique = Array.from({length:300}, (_,i) => "layout "+i).join("\n");
  const structuredContent = { designs:[{ nodes:[{ identifier:"fixture-node-42", url:"https://fixture.invalid/42" }] }] };
  const meta = { audience:["user"] };
  const output = { structuredContent, content:[
    {type:"text",text:unique,annotations:meta},
    {type:"text",text:unique+"!"},
    {type:"text",text:"section ".repeat(400)+"end"},
  ], compatibilityWarning:{code:"unsupported_content",evidenceIncomplete:true} };
  const result = {ok:true as const, outcome:"Success" as const, toolId:"mcp:design", logicalCallId:"operation-1", output};
  const args = { svg:unique };
  expect(completedMcpResult(result,{})).toBe(result);
  expect(completedMcpResult(result,args)).toEqual({...result,output:{...output,content:[
    {type:"text",annotations:meta,textRepresentation:{fromCallArgument:"svg"}}, ...output.content.slice(1),
  ]}});
  expect(result.output.content[0].text).toBe(unique);
  const failure = {ok:false as const, outcome:"Unknown" as const,toolId:result.toolId,
    error:{code:"timeout",message:unique,certainty:"unknown" as const,blockingOperationIds:["operation-1"]}};
  expect(completedMcpResult(failure,args)).toBe(failure);
  const call = {id:"wire-call",toolId:result.toolId,arguments:args,dependsOn:["prior-call"]};
  const assistant = {role:"assistant" as const,content:"",toolCalls:[call]};
  const reply = {role:"tool" as const,toolCallId:call.id,content:JSON.stringify(failure)};
  for (const batch of [[assistant], [assistant,{...reply,toolCallId:"other"}], [assistant,reply]])
    expect(compactToolExchange(batch,new Map())).toBeUndefined();
});

it("dispatches complete arguments and fits a growing MCP turn into the provider budget without losing the objective or receipt", async () => {
  const providerId = "opencode-console",
    model = "fixture";
  const registry = createProviderRegistry();
  registry.get(providerId)!.limits = () => ({
    contextWindow: 9000,
    maxOutputTokens: 2048,
  });
  const budget = managerContextBudget({ registry, providerId, model });
  expect(budget).toMatchObject({
    replyTokens: 2048,
    uncertaintyTokens: 1024,
    inputBudget: 5928,
  });
  const question = "Build the requested design and verify the result.";
  const code = "draw(12345);".repeat(2500);
  const url = "https://fixture.invalid/design/42";
  const id = crypto.randomUUID();
  const tool: McpToolCatalogItem = {
    id: "mcp:" + id,
    toolId: id,
    connectionId: crypto.randomUUID(),
    source: "mcp",
    kind: "mcp",
    originalName: "edit",
    name: "edit",
    description: "Modify the test design",
    metadata: {},
    executable: true,
    inputSchema: {
      type: "object",
      properties: { code: { type: "string" } },
      required: ["code"],
    },
  };
  const wire: Record<string, unknown>[] = [];
  const adapter = createManagerLlmAdapter({
    providerId,
    registry,
    model,
    apiKey: "",
    transport: async (_, body) => {
      wire.push(body);
      const message =
        wire.length === 1
          ? {
              role: "assistant",
              tool_calls: [
                {
                  id: "edit-1",
                  type: "function",
                  function: {
                    name: "mcp_" + id.replaceAll("-", ""),
                    arguments: JSON.stringify({ code }),
                  },
                },
              ],
            }
          : { role: "assistant", content: "Verified " + url };
      return {
        status: 200,
        body: {
          model,
          choices: [
            {
              finish_reason: wire.length === 1 ? "tool_calls" : "stop",
              message,
            },
          ],
        },
      };
    },
  });
  const memory = new SessionMemory(
    { load: async () => ({ revision: 0, data: null }), save: async (s) => s },
    new MemoryProcessor(adapter),
    model,
  );
  const manager = new ManagerAgent(adapter, new ToolRegistry());
  const output = {
    content: [{ type: "text", text: "Result details ".repeat(12000) }],
    structuredContent: { created: true, url },
  };
  const run = await manager.run({
    state: createManagerConversation(),
    userText: question,
    sessionMemory: memory,
    sessionTools: () => ({
      availability: [{ service: "Design", callable: 1, issues: [] }],
      tools: [tool],
      plan: () => ({
        allowed: true,
        safety: "side-effecting",
        ready: true,
        check: () => true,
        invoke: async () => ({ ok: true, toolId: tool.id, output }),
      }),
    }),
    executeDurably: async (operation) => {
      expect(operation.call.arguments).toEqual({ code });
      return { ok: true, outcome: "Success", toolId: tool.id, output };
    },
  });
  expect(run.error).toBeUndefined();
  expect(wire).toHaveLength(2);
  const sent = JSON.stringify(wire[1]);
  for (const evidence of [
    question,
    "Completed tool exchange",
    "edit-1",
    "Success",
    url,
  ])
    expect(sent).toContain(evidence);
  expect(sent).not.toContain(code);
  expect(sent).not.toContain(output.content[0].text);
  const checkpoint = (wire[1].messages as {content:string}[]).find(m => m.content.includes("Completed tool exchange"))!;
  const [receipt] = JSON.parse(checkpoint.content.slice(checkpoint.content.indexOf(": ") + 2));
  expect(receipt.repeatedStringArguments.code.unit.repeat(receipt.repeatedStringArguments.code.count)).toBe(code);
  expect(receipt.result.output.structuredContent).toEqual(output.structuredContent);
  expect(run.state.toolExecutions[0]).toMatchObject({
    arguments: { code },
    output,
  });
});
