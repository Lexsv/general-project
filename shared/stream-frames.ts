import {maxExecutionFrameBytes} from "./execution-events.ts";

/** Decode UTF-8 once, preserving message boundaries across arbitrary network chunks. */
export async function* streamFrames(body: ReadableStream<Uint8Array>, format: "sse"|"ndjson", signal?: AbortSignal, maxFrame = maxExecutionFrameBytes) {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8",{fatal:true});
  const encoder = new TextEncoder();
  let line = "", data: string[] = [], size = 0, frameSize = 0, skipLF = false;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort",abort,{once:true});
  const processLine = (value: string) => {
    if (format === "ndjson") return value.trim() || undefined;
    if (!value) {
      const result = data.length ? data.join("\n") : undefined;
      data = []; frameSize = 0;
      return result;
    }
    if (value === "data" || value.startsWith("data:")) {
      const content = value.slice(5).replace(/^ /,"");
      frameSize += encoder.encode(content).length + 1;
      if (frameSize > maxFrame) throw Error("Streaming frame exceeds its limit.");
      data.push(content);
    }
  };
  try {
    for (;;) {
      signal?.throwIfAborted();
      const {done,value} = await reader.read();
      signal?.throwIfAborted();
      let chunk = done ? decoder.decode() : decoder.decode(value,{stream:true});
      if (skipLF && chunk) {
        if (chunk.startsWith("\n")) chunk = chunk.slice(1);
        skipLF = false;
      }
      let start = 0;
      for (const match of chunk.matchAll(/\r\n|\r|\n/g)) {
        signal?.throwIfAborted();
        const end = match.index!;
        const part = chunk.slice(start,end);
        size += encoder.encode(part).length;
        if (size > maxFrame) throw Error("Streaming line exceeds its limit.");
        const frame = processLine(line + part);
        line = ""; size = 0; start = end + match[0].length;
        if (frame !== undefined) yield frame;
        skipLF = match[0] === "\r" && start === chunk.length;
      }
      signal?.throwIfAborted();
      const tail = chunk.slice(start);
      size += encoder.encode(tail).length;
      if (size > maxFrame) throw Error("Streaming line exceeds its limit.");
      line += tail;
      if (done) {
        // NDJSON can end after a complete record without a final newline.
        if (format === "ndjson" && line.trim()) yield line.trim();
        else if (line || data.length) throw Error("Incomplete streaming frame.");
        break;
      }
    }
  } finally {
    signal?.removeEventListener("abort",abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
