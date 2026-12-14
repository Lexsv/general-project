import {executionHeaders,readExecutionResponse,type ExecutionObserver} from "../shared/execution-stream-client";
import {ragRoute,type RagQuestion,type RagResult} from "../shared/knowledge-rag-config";
import {indexRoute} from "../shared/embedding-config";
import { chunkRoute } from "../shared/knowledge-chunk-config";
import { ingestionConfig, type DocumentRecord } from "../shared/knowledge-ingestion";
export async function documentsRequest<T>(
  suffix = "",
  method = "GET",
  signal?: AbortSignal,
): Promise<T> {
  return apiRequest<T>(ingestionConfig.route + suffix, { method, signal });
}
export function chunkRequest<T>(
  suffix = "",
  body?: object,
  signal?: AbortSignal,
) {
  return apiRequest<T>(chunkRoute + suffix, {
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
}
export function indexRequest<T>(suffix="",body?:object,signal?:AbortSignal){return apiRequest<T>(indexRoute+suffix,{method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,signal});}
export function approvalRequest<T>(action:string,body:object,signal?:AbortSignal){return apiRequest<T>("/api/knowledge/chunk-approval/"+action,{method:"POST",body:JSON.stringify(body),signal});}
async function apiRequest<T>(url: string, options: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: {
      "X-Day18-UI": "knowledge",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    cache: "no-store",
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null)
    throw new Error(data?.error || "Document service is unavailable.");
  return data as T;
}
export function uploadFile(
  file: File,
  progress: (n: number) => void,
): Promise<DocumentRecord> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", ingestionConfig.route);
    xhr.setRequestHeader("X-Day18-UI", "knowledge");
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-Document-Name", encodeURIComponent(file.name));
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) progress(Math.round((e.loaded * 100) / e.total));
    };
    xhr.onerror = () =>
      reject(
        new Error(
          "Connection interrupted. Check Documents before uploading again.",
        ),
      );
    xhr.onload = () =>
      xhr.status === 202 && xhr.response?.document_id
        ? resolve(xhr.response)
        : reject(
            new Error(
              xhr.response?.error ||
                "Upload failed. Check Documents and retry.",
            ),
          );
    xhr.send(file);
  });
}

export async function answerRequest(question: Omit<RagQuestion, "provider" | "model"> & Partial<Pick<RagQuestion, "provider" | "model">>, signal?: AbortSignal, observer?:ExecutionObserver):Promise<RagResult> {
  const upstream=await fetch(ragRoute,{method:"POST",headers:{"Content-Type":"application/json","X-Day18-UI":"knowledge",...executionHeaders(observer)},body:JSON.stringify(question),cache:"no-store",signal});
  const res=await readExecutionResponse(upstream,observer);
  const data=await res.json();
  if(!res.ok && !data?.error) throw Error("Answer service unavailable.");
  return {...data,sources:data.sources??[]};
}

// Read-only progress from the existing history entity; never retries provider work.
export function watchExecution(id: string, update: (stage: string) => void) {
  const controller = new AbortController();
  let stopped = false,
    timer: ReturnType<typeof setTimeout>;
  const deadline = Date.now() + 5 * 60_000;
  const poll = async () => {
    try {
      const record = await apiRequest<{
        status: string;
        result?: { stage?: string };
      }>(`/api/knowledge/query-history/${id}`, { signal: controller.signal });
      if (!stopped && record.result?.stage) update(record.result.stage);
      if (record.status !== "running") return;
    } catch {
      /* History may not exist yet; request completion remains authoritative. */
    }
    if (!stopped && Date.now() < deadline)
      timer = setTimeout(() => void poll(), 750);
  };
  timer = setTimeout(() => void poll(), 350);
  return () => {
    stopped = true;
    clearTimeout(timer);
    controller.abort();
  };
}
