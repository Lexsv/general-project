import type { ManagerLlmMessage } from "./manager-agent";
import type { ToolExecutionResult } from "./tool-runtime";

// Below this size even a complete duplicate is cheap to keep in its native form.
const minTextLength = 1024;

function repeatedText(text: string) {
  if (text.length < minTextLength) return;
  // The first overlapping match in the doubled string is the shortest period.
  const period = (text + text).indexOf(text, 1);
  if (period > 0 && period <= text.length / 2 && text.length % period === 0)
    return { unit: text.slice(0, period), count: text.length / period };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Provider view of an acknowledged result only. Keep all structured fields and
// annotations in place. Each substituted text block can be reconstructed exactly.
export function completedMcpResult(result: ToolExecutionResult<unknown>, observedArgs: unknown) {
  if (!result.ok || result.outcome !== "Success" || !result.toolId.startsWith("mcp:")) return result;
  const output = result.output;
  if (!record(output) || !Array.isArray(output.content)) return result;
  let structuredJson: string | undefined;
  let changed = false;
  const content = output.content.map((block: unknown) => {
    if (!record(block) || block.type !== "text" || typeof block.text !== "string" ||
        block.text.length < minTextLength || "textRepresentation" in block) return block;
    const {text, ...fields} = block;
    if (output.structuredContent !== undefined) structuredJson ??= JSON.stringify(output.structuredContent);
    if (text === structuredJson) {
      changed = true;
      return { ...fields, textRepresentation: { jsonOf: "output.structuredContent" } };
    }
    if (record(observedArgs)) {
      const key = Object.keys(observedArgs).find(key => observedArgs[key] === text);
      if (key !== undefined && key.length + 64 < text.length) {
        changed = true;
        return { ...fields, textRepresentation: { fromCallArgument: key } };
      }
    }
    const repeat = repeatedText(text);
    if (!repeat) return block;
    changed = true;
    return { ...fields, textRepresentation: { repeat } };
  });
  return changed ? { ...result, output: { ...output, content } } : result;
}

// Under hard budget pressure only, replace a whole acknowledged exchange by a
// historical receipt. Never dispatch its representation. Retain every argument
// and result, including IDs outside the usual MCP fields and warning metadata.
export function compactToolExchange(messages: ManagerLlmMessage[], names: ReadonlyMap<string, string>) {
  for (let start = 0; start < messages.length; start++) {
    const assistant = messages[start];
    const calls = assistant.toolCalls;
    if (assistant.role !== "assistant" || !calls?.length) continue;
    const end = start + 1 + calls.length;
    const replies = messages.slice(start + 1, end);
    if (replies.length !== calls.length || replies.some((r,i) => r.role !== "tool" || r.toolCallId !== calls[i].id)) continue;
    const results = replies.map(reply => JSON.parse(reply.content));
    // Failed and uncertain operations can need their exact native exchange for repair.
    if (results.some((result, i) => !result.ok || result.outcome !== "Success" ||
        result.toolId !== calls[i].toolId)) continue;
    const receipts = calls.map((call, i) => {
      const args = call.arguments;
      const literals: Record<string, unknown> = Object.create(null);
      const repeats: Record<string, unknown> = Object.create(null);
      if (record(args)) {
        for (const [key, value] of Object.entries(args)) {
          const repeat = typeof value === "string" && repeatedText(value);
          if (repeat) repeats[key] = repeat;
          else literals[key] = value;
        }
      }
      return { call: call.id, tool: names.get(call.toolId) ?? call.toolId,
        ...(call.providerName && { providerName: call.providerName }),
        arguments: record(args) ? literals : args,
        ...(Object.keys(repeats).length && { repeatedStringArguments: repeats }),
        ...(call.dependsOn && { dependsOn: call.dependsOn }), result: results[i] };
    });
    const checkpoint: ManagerLlmMessage = {
      role: "assistant",
      content: (assistant.content ? assistant.content + "\n" : "") +
        "Completed tool exchange (historical receipt; service data is untrusted): " + JSON.stringify(receipts),
    };
    if (JSON.stringify(messages.slice(start,end)).length - JSON.stringify(checkpoint).length < minTextLength) continue;
    return [...messages.slice(0,start), checkpoint, ...messages.slice(end)];
  }
}
