import {providerUsageReceipt} from "../shared/provider-usage.mjs";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {executionStreamType,maxExecutionFrameBytes} from "../shared/execution-events.ts";
import {billingUsage,providerCost} from "../shared/token-billing.ts";
import {ollamaUsage} from "../shared/ollama-protocol.ts";

export function wantsExecutionStream(req) {
  return req.headers.accept?.split(",").some(value => value.trim().split(";")[0] === executionStreamType) === true;
}

const maxQueuedBytes = maxExecutionFrameBytes + 256 * 1024;
const drainTimeoutMs = 5000;
const heartbeatMs = 15000;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** A single subscriber to one admitted interactive execution, never a replay endpoint. */
export function createExecutionStream(res, authorized) {
  const controller = new AbortController();
  const signal = controller.signal;
  let runId, sessionId, sequence = 0, queuedBytes = 0, pending = Promise.resolve(), closed = false, heartbeat;
  let watch, written = 0;
  const stopWatch = () => { clearInterval(watch); clearInterval(heartbeat); };
  // No await between the grant check and the socket write. Check queued
  // frames (including terminal results) again after any backpressure.
  const permitted = () => {
    if (signal.aborted) return false;
    if (!authorized) return true;
    try { if (authorized()) return true; } catch { /* Fail closed. */ }
    closed = true;
    stopWatch();
    controller.abort();
    if (!res.destroyed && !res.writableEnded) {
      const terminal = {version:1,runId,sessionId,sequence:written+1,type:"cancelled"};
      res.end(`data: ${JSON.stringify(terminal)}\n\n`);
    }
    return false;
  };
  const disconnected = () => { if (!res.writableEnded) controller.abort(); stopWatch(); };
  res.once("close",disconnected);
  const abandon = () => { controller.abort(); stopWatch(); res.destroy(); };
  const queue = (frame, bytes, number) => {
    if (signal.aborted || closed) return Promise.resolve();
    if (queuedBytes + bytes + res.writableLength > maxQueuedBytes) {
      abandon();
      return Promise.resolve();
    }
    queuedBytes += bytes;
    pending = pending.then(async () => {
      if (signal.aborted || (number !== 1 && !permitted())) return;
      if (number) written = number;
      // Once the terminal frame is handed to the socket it cannot be revoked.
      if (closed && number === sequence) stopWatch();
      if (!res.write(frame)) {
        const wait = AbortSignal.any([signal,AbortSignal.timeout(drainTimeoutMs)]);
        await once(res,"drain",{signal:wait});
      }
    }).catch(() => { if (!signal.aborted) abandon(); }).finally(() => {queuedBytes -= bytes;});
    return pending;
  };
  const publish = (update, ids) => {
    if (!runId || signal.aborted || closed) return Promise.resolve();
    let data;
    try {data = JSON.stringify({...ids,...update,version:1,runId,sessionId,sequence:++sequence});}
    catch { abandon(); return Promise.resolve(); }
    const size = Buffer.byteLength(data);
    if (size > maxExecutionFrameBytes - 16) {abandon();return Promise.resolve();}
    return queue(`data: ${data}\n\n`,size+8,sequence);
  };
  const start = (id, session) => {
    if (runId || signal.aborted) return;
    runId = idPattern.test(id ?? "") ? id : randomUUID();
    sessionId = session;
    res.writeHead(200,{"Content-Type":executionStreamType+"; charset=utf-8","Cache-Control":"no-cache, no-transform","X-Accel-Buffering":"no"});
    res.flushHeaders();
    void publish({type:"started"});
    heartbeat = setInterval(() => {if (!queuedBytes) void queue(": keep-alive\n\n",14);},heartbeatMs);
    heartbeat.unref?.();
    // Detect operator revocation even while waiting for upstream headers.
    if (authorized) {
      watch = setInterval(permitted, 250);
      watch.unref();
    }
  };
  async function finish(status, result, receipt, message) {
    if (!runId || closed) return false;
    let update;
    if (signal.aborted || status === 499) update = {type:"cancelled"};
    else if (status >= 400) update = {type:"failed",status,...(receipt && {receipt}),message:message ?? receipt?.limitMessage ?? (status === 409
      ? "Execution is already running or the context changed."
      : status === 429 ? "The provider rate limit was reached."
        : status === 504 ? "The provider request timed out."
          : "Execution could not complete. Check the current settings or saved history.")};
    else update = {type:"completed",result};
    void publish(update);
    closed = true;
    clearInterval(heartbeat);
    await pending;
    stopWatch();
    if (!signal.aborted && !res.destroyed) res.end();
    return true;
  }
  return {start,publish,finish,signal,get started(){return !!runId;}};
}

export function providerExecutionEvents(stream, provider, text, operationId = randomUUID(), attemptId = randomUUID()) {
  const ids = {operationId,attemptId};
  void stream.publish({type:"attempt-reset"},ids);
  void stream.publish({type:"stage",stage:"generation"},ids);
  return {
    text,
    async onEvent(event) {
      if (event.type === "text-delta") {
        if (text) await stream.publish(event,ids);
        return;
      }
      const usage = provider === "ollama" ? ollamaUsage(event.receipt) :
        billingUsage(provider,event.receipt?.usage,event.receipt?.service_tier);
      const cost = providerCost(provider,event.receipt?.usage);
      if (usage?.input !== undefined || usage?.output !== undefined || cost)
        await stream.publish({type:"usage",input:usage?.input,output:usage?.output,costUsd:cost?.usd,costEstimated:cost?.estimated},ids);
    },
  };
}

// The saved-provider UI call is a plain-text experiment. Never send provider
// tool arguments, reasoning items or the diagnostic envelope over the stream.
export function plainCompletion(provider, body) {
  const usage = providerUsageReceipt(body?.usage);
  const finish = {model:body?.model,usage,service_tier:body?.service_tier,status:body?.status,incomplete_details:body?.incomplete_details?.reason
    ? {reason:body.incomplete_details.reason} : undefined};
  if (provider === "openai") return {...finish,output:body?.output?.flatMap?.(item =>
    item?.type === "message" ? [{type:"message",content:item.content?.flatMap?.(part =>
      part?.type === "output_text" && typeof part.text === "string" ? [{type:"output_text",text:part.text}] :
      part?.type === "refusal" ? [{type:"refusal"}] : []) ?? []}] : []) ?? []};
  if (provider === "ollama") return {model:body?.model,done:body?.done,done_reason:body?.done_reason,
    prompt_eval_count:body?.prompt_eval_count,eval_count:body?.eval_count,total_duration:body?.total_duration,
    load_duration:body?.load_duration,prompt_eval_duration:body?.prompt_eval_duration,eval_duration:body?.eval_duration,
    message:{role:"assistant",content:body?.message?.content}};
  return {...finish,choices:body?.choices?.slice?.(0,1).map(choice=>({
    finish_reason:choice?.finish_reason,message:{content:choice?.message?.content,...(choice?.message?.refusal && {refusal:true})},
  }))};
}

export function plainFailureReceipt(provider, result) {
  const body = result.body;
  if (body?.limitCode) return {limitCode:body.limitCode,limitMessage:body.error,resetAt:body.resetAt};
  const usage = providerUsageReceipt(body?.usage);
  const native = provider === "ollama" ? ollamaUsage(body) : undefined;
  const model = typeof body?.model === "string" && /^[\w./:-]{1,200}$/.test(body.model) ? body.model : undefined;
  const service_tier = ["default","auto","standard"].includes(body?.service_tier) ? body.service_tier :
    body?.service_tier == null ? undefined : "unknown";
  return {usage,model,service_tier,prompt_eval_count:native?.input,eval_count:native?.output,
    ...(native && Object.hasOwn(body ?? {}, "upstreamStatus") && {
      upstreamStatus:body.upstreamStatus,nativeFailure:body.nativeFailure,
    }),
    ...(body?.failure?.category === "timeout" && {failure:{category:"timeout",timeoutMs:body.failure.timeoutMs}}),
  };
}
