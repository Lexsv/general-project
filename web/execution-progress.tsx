import {memo,useDeferredValue,useRef,useState} from "react";
import {Box,Typography} from "@mui/material";
import {reduceExecution,type ExecutionProgress,type ExecutionStage} from "../shared/execution-events";
import type {ChatExecutionScope,ExecutionObserver} from "../shared/execution-stream-client";
import {AnswerMarkdown} from "./answer-markdown";

const stageText: Record<ExecutionStage,string> = {
  preflight:"Preparing request…",retrieval:"Retrieving relevant documents…",
  analysis:"Analyzing the question…",context:"Preparing conversation context…",
  queued:"Queued for retry…",generation:"Generating response…",tools:"Processing tools…",
  validation:"Validating response…",commit:"Saving completed response…",
};

export function useExecutionProgress(byOperation = false) {
  const current = useRef<AbortController | null>(null);
  const [progress,setProgress] = useState<Record<string,ExecutionProgress>>({});
  function start(scope?:ChatExecutionScope):ExecutionObserver {
    const controller = new AbortController();
    current.current=controller;
    setProgress({});
    return {signal:controller.signal,...(scope && {scope}),onEvent:event=>{
      if (current.current !== controller || controller.signal.aborted) return;
      const slot = byOperation ? event.operationId ?? event.runId : "current";
      setProgress(previous=>({...previous,[slot]:reduceExecution(previous[slot],event)}));
    }};
  }
  function finish(request:ExecutionObserver) {
    if (current.current?.signal !== request.signal) return;
    current.current=null;
    setProgress({});
  }
  return {progress,start,finish,stop:()=>current.current?.abort()};
}

const StreamingMarkdown = memo(AnswerMarkdown);

export function useExecutionPreview(value?:ExecutionProgress, retainCompletedText=false) {
  const currentText=value?.text ?? "";
  const deferredText=useDeferredValue(currentText);
  const text=deferredText && currentText.startsWith(deferredText) ? deferredText : currentText;
  if (!value || (value.terminal && !(retainCompletedText && value.terminal === "completed"))) return null;
  return {text,label:value.stage && stageText[value.stage]};
}

export function ExecutionProgressView({value,retainCompletedText=false}:{value?:ExecutionProgress;retainCompletedText?:boolean}) {
  const preview=useExecutionPreview(value,retainCompletedText);
  if (!preview) return null;
  return <Box sx={{minWidth:0}}>
    {preview.label && <Typography variant="caption" color="text.secondary" role="status">{preview.label}</Typography>}
    {preview.text && <Box aria-label="Response in progress"><StreamingMarkdown text={preview.text}/></Box>}
  </Box>;
}
