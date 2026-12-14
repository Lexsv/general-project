import {executionStreamType, type ExecutionEvent, type ExecutionListener, type ExecutionUpdate} from "./execution-events.ts";
import {streamFrames} from "./stream-frames.ts";

export type ChatExecutionScope = {sessionId:string;runId:string};
export type ExecutionObserver = {signal?:AbortSignal; onEvent:ExecutionListener; scope?:ChatExecutionScope};
export function executionHeaders(observer?:ExecutionObserver):Record<string,string> {
  return observer ? {Accept:executionStreamType} : {};
}

export function executionReporter(listener: ExecutionListener, runId:string = crypto.randomUUID()) {
  let sequence = 0;
  return (update:ExecutionUpdate, ids?:Pick<ExecutionEvent,"attemptId"|"operationId">) =>
    listener({version:1,runId,sequence:++sequence,...ids,...update});
}

export function rememberExecutionUsage(
  listener: ExecutionListener,
  record: (event: Extract<ExecutionEvent, {type:"usage"}>) => void,
): ExecutionListener {
  return event => {
    if (event.type === "usage") record(event);
    listener(event);
  };
}

/** The same POST owns admission and observation. A lost stream never resubmits it. */
export async function readExecutionResponse(response:Response, observer?:ExecutionObserver):Promise<Response> {
  if (!observer || !response.headers.get("content-type")?.includes(executionStreamType)) return response;
  if (!response.body) throw Error("Execution response is missing.");
  let runId:string|undefined, sequence=0;
  for await (const frame of streamFrames(response.body,"sse",observer.signal)) {
    const event=JSON.parse(frame) as ExecutionEvent;
    if (event?.version !== 1 || typeof event.runId !== "string" ||
        !Number.isSafeInteger(event.sequence) || event.sequence !== sequence+1 ||
        (runId !== undefined && runId !== event.runId) || (!runId && event.type !== "started"))
      throw Error("Execution stream sequence is invalid.");
    if (observer.scope && (event.sessionId !== observer.scope.sessionId || event.runId !== observer.scope.runId))
      throw Error("Execution stream belongs to a different conversation or turn.");
    runId=event.runId;sequence=event.sequence;
    observer.onEvent(event);
    if (event.type === "completed") return Response.json(event.result ?? null);
    if (event.type === "failed") return Response.json({...event.receipt as object,error:event.message},{status:event.status});
    if (event.type === "cancelled") throw new DOMException("Execution cancelled.","AbortError");
  }
  throw Error("Execution stream disconnected. Check saved history before starting again.");
}
