export const executionStreamType = "text/event-stream";
export const maxExecutionFrameBytes = 8 * 1024 * 1024;
export const executionStages = ["preflight", "retrieval", "analysis", "context", "queued", "generation", "tools", "validation", "commit"] as const;
export type ExecutionStage = typeof executionStages[number];

export type ProviderStreamEvent =
  | {type:"text-delta"; text:string}
  | {type:"usage"; receipt:unknown};
export type ProviderStreaming = {
  text?: boolean;
  onEvent?: (event: ProviderStreamEvent) => void | Promise<void>;
};

export type ExecutionUpdate =
  | {type:"started"}
  | {type:"stage"; stage:ExecutionStage}
  | {type:"text-delta"; text:string}
  | {type:"tool-progress"; state:"running"|"settled"}
  | {type:"usage"; input?:number; output?:number; costUsd?:number;costEstimated?:boolean}
  | {type:"attempt-reset"}
  | {type:"completed"; result:unknown}
  | {type:"failed"; status:number; message:string; receipt?:unknown}
  | {type:"cancelled"};
export type ExecutionEvent = ExecutionUpdate & {
  version:1; runId:string; sessionId?:string; sequence:number; operationId?:string; attemptId?:string;
};
export type ExecutionListener = (event: ExecutionEvent) => void;
export type ExecutionProgress = {
  sequence:number; text:string; runId:string; sessionId?:string; stage?:ExecutionStage; terminal?: "completed"|"failed"|"cancelled";
  operationId?:string; attemptId?:string; usage?:Extract<ExecutionUpdate,{type:"usage"}>;
};

export function reduceExecution(previous: ExecutionProgress | undefined, event: ExecutionEvent): ExecutionProgress {
  const state = previous ?? {sequence:0,text:"",runId:event.runId,sessionId:event.sessionId};
  if (state.terminal || event.sequence <= state.sequence || event.runId !== state.runId || event.sessionId !== state.sessionId) return state;
  const next = {...state, sequence:event.sequence};
  const currentAttempt = state.operationId === event.operationId && state.attemptId === event.attemptId;
  switch (event.type) {
    case "stage":
      if ((event.operationId || event.attemptId) && !currentAttempt) return next;
      return {...next,stage:event.stage,...(event.stage === "queued" && {text:""})};
    case "tool-progress": return {...next,stage:"tools",text:""};
    case "attempt-reset": return {...next,text:"",usage:undefined,operationId:event.operationId,attemptId:event.attemptId};
    case "text-delta":
      if (!currentAttempt) return next;
      return {...next,text:(next.text + event.text).slice(0,maxExecutionFrameBytes)};
    case "usage": return currentAttempt ? {...next,usage:{type:"usage",input:event.input,output:event.output,costUsd:event.costUsd,costEstimated:event.costEstimated}} : next;
    case "completed": return {...next,terminal:event.type};
    case "failed":
    case "cancelled": return {...next,terminal:event.type,text:""};
    default: return next;
  }
}
