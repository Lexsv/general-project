import { type ProviderStreaming, maxExecutionFrameBytes } from "./execution-events.ts";
import {streamFrames} from "./stream-frames.ts";
import {mergeProviderUsageReceipt} from "./provider-usage.mjs";

export type ProviderStreamProtocol = "responses"|"chat"|"ollama";
type Data = Record<string, any>;
const record = (value: unknown): value is Data => !!value && typeof value === "object" && !Array.isArray(value);
const maxProviderFrameBytes = 1024 * 1024;
const maxProviderEvents = 65536;

export function nativeStreamFields(protocol: ProviderStreamProtocol) {
  return {stream:true, ...(protocol === "chat" && {stream_options:{include_usage:true}})};
}

/** Collect a provider-native stream into the existing buffered adapter response shape. */
export async function collectProviderStream(response: Response, protocol: ProviderStreamProtocol, stream: ProviderStreaming, signal?: AbortSignal, credential = "") {
  if (!response.ok) return response;
  const format = protocol === "ollama" ? "ndjson" : "sse";
  const mime = response.headers.get("content-type") ?? "";
  if (!response.body || (format === "sse" ? !mime.includes("text/event-stream") : !mime.includes("ndjson"))) {
    // Initiate cleanup without letting a rejected or stalled cancel mask the protocol error.
    void response.body?.cancel().catch(() => {});
    return Response.json({error:"Provider did not return the requested native stream."},{status:502});
  }
  let pendingText = "";
  let text = "", refusal = "", model: string | undefined, usage: Data | undefined, tier: unknown, finish: string | undefined;
  let bytes = 0, events = 0;
  const encoder = new TextEncoder();
  const calls = new Map<number,Data>();
  const ollamaCalls: Data[] = [];
  const seenOllamaCalls = new Set<string>();
  const appendText = async (value: unknown) => {
    signal?.throwIfAborted();
    if (typeof value !== "string" || !value) return;
    text += value;
    if (stream.text && stream.onEvent) {
      pendingText += value;
      if (credential) pendingText = pendingText.split(credential).join("[redacted]");
      let hold = 0;
      while (credential && hold < Math.min(pendingText.length,credential.length-1) &&
        !credential.startsWith(pendingText.slice(-(Math.min(pendingText.length,credential.length-1)-hold)))) hold++;
      const suffix = credential ? Math.min(pendingText.length,credential.length-1)-hold : 0;
      const safe = pendingText.slice(0,pendingText.length-suffix);
      pendingText = pendingText.slice(safe.length);
      for (let offset=0; offset<safe.length;) {
        signal?.throwIfAborted();
        let end = Math.min(offset + 4096,safe.length);
        if (end < safe.length && /[\uD800-\uDBFF]/.test(safe[end-1])) end--;
        await stream.onEvent?.({type:"text-delta",text:safe.slice(offset,end)});
        offset=end;
      }
    }
  };
  const noteUsage = async (receipt: unknown) => {
    if (!record(receipt)) return;
    const previous = usage;
    if (protocol === "ollama") {
      const known = Object.fromEntries(Object.entries(receipt).filter(
        ([key,value]) => ["prompt_eval_count","eval_count"].includes(key) && Number.isSafeInteger(value) && value >= 0,
      ));
      if (Object.keys(known).length) usage = {...usage,...known};
    } else usage = mergeProviderUsageReceipt(usage,receipt);
    if (usage === previous) return;
    await stream.onEvent?.({type:"usage",receipt: protocol === "ollama" ? {model,...usage} : {usage,model,service_tier:tier}});
    signal?.throwIfAborted();
  };
  const json = (body: Data, status = 200) => credential ? new Response(JSON.stringify(body,(_key,value) =>
    typeof value === "string" ? value.split(credential).join("[redacted]") : value),{status,headers:{"Content-Type":"application/json"}})
    : Response.json(body,{status});
  const completed = (body: Data) => {
    signal?.throwIfAborted();
    return json(body);
  };
  // Final provider error details stay behind the adapter boundary. Usage is
  // already independently retained by its meter at the attempt boundary.
  const failed = (status = 502) => json({
    error:"Provider stream did not complete.",
    ...(protocol === "ollama" ? usage : usage && {usage}),
    ...(model && {model}),
    ...(tier !== undefined && {service_tier:tier}),
  },status);
  try {
    for await (const frame of streamFrames(response.body,format,signal,maxProviderFrameBytes)) {
      signal?.throwIfAborted();
      bytes += encoder.encode(frame).length;
      if (++events > maxProviderEvents || bytes > maxExecutionFrameBytes) return failed();
      if (protocol === "chat" && frame === "[DONE]") {
        if (!finish) return failed();
        for (const call of calls.values()) {
          if (typeof call.id !== "string" || !call.function.name || !record(JSON.parse(call.function.arguments))) return failed();
        }
        return completed({model,usage,service_tier:tier,choices:[{finish_reason:finish,message:{
          role:"assistant",content:text,...(refusal && {refusal}),...(calls.size && {tool_calls:[...calls.entries()].sort(([a],[b])=>a-b).map(([,call])=>call)}),
        }}]});
      }
      const item = JSON.parse(frame);
      if (!record(item)) return failed();
      if (typeof item.model === "string") model = item.model;
      if (item.service_tier !== undefined) tier = item.service_tier;
      if (protocol === "responses") {
        const final = record(item.response) ? item.response : undefined;
        if (typeof final?.model === "string") model = final.model;
        if (final?.service_tier !== undefined) tier = final.service_tier;
        await noteUsage(final?.usage ?? item.usage);
        if (item.type === "response.output_text.delta") await appendText(item.delta);
        if (item.type === "response.failed" || item.type === "error") return failed();
        if (item.type === "response.completed" || item.type === "response.incomplete") {
          if (!final || !Array.isArray(final.output)) return failed();
          if (final.status !== (item.type === "response.completed" ? "completed" : "incomplete")) return failed();
          return completed({ ...final, usage, output:final.output.filter((entry:unknown) => record(entry) && ["message","function_call"].includes(entry.type)) });
        }
      } else if (protocol === "chat") {
        await noteUsage(item.usage);
        if (item.error) return failed();
        const choice = Array.isArray(item.choices) ? item.choices.find((c:Data)=>c?.index===0) : undefined;
        const delta = choice?.delta;
        if (typeof choice?.finish_reason === "string") finish = choice.finish_reason;
        await appendText(delta?.content);
        if (typeof delta?.refusal === "string") refusal += delta.refusal;
        if (Array.isArray(delta?.tool_calls)) {
          for (const item of delta.tool_calls) {
            if (!record(item) || !Number.isInteger(item.index) || item.index<0 || item.index>=128) return failed();
            const call = calls.get(item.index) ?? {type:"function",function:{name:"",arguments:""}};
            if (typeof item.id === "string") call.id = item.id;
            if (typeof item.function?.name === "string") call.function.name += item.function.name;
            if (typeof item.function?.arguments === "string") call.function.arguments += item.function.arguments;
            calls.set(item.index,call);
          }
        }
      } else {
        if (item.prompt_eval_count !== undefined || item.eval_count !== undefined)
          await noteUsage({model: item.model,prompt_eval_count:item.prompt_eval_count,eval_count:item.eval_count});
        if (item.error) return failed();
        await appendText(item.message?.content);
        if (Array.isArray(item.message?.tool_calls)) for (const call of item.message.tool_calls) {
          if (!record(call?.function?.arguments) || typeof call?.function?.name !== "string") return failed();
          const key=JSON.stringify(call);
          if (!seenOllamaCalls.has(key)) {seenOllamaCalls.add(key); ollamaCalls.push(call);}
        }
        if (item.done === true) {
          if (!model) return failed();
          return completed({...item,...usage,model,message:{role:"assistant",content:text,...(ollamaCalls.length && {tool_calls:ollamaCalls})}});
        }
      }
    }
  } catch {
    return failed(signal?.aborted ? (signal.reason?.name === "TimeoutError" ? 504 : 409) : 502);
  }
  return failed();
}
