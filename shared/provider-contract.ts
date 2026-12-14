import type {ExecutionObserver} from "./execution-stream-client.ts";
import type {ProviderStreaming} from "./execution-events.ts";
import type { Settings, Attempt } from "./models";
export type Request = {
  settings: Settings;
  deadline?: ReturnType<typeof providerRequestDeadline>;
  instructions: string;
  input: string;
  schema?: object;
  signal?: AbortSignal;
  stream?: ProviderStreaming & {observer?:ExecutionObserver};
};
export type Adapter = (
  key: string,
  request: Request,
) => Promise<Omit<Attempt, "id">>;

/** Buffered single-request fallback. Durable operations supply their own deadline. */
export const defaultProviderRequestTimeoutMs = 120_000;

export function providerRequestDeadline(parent?: AbortSignal, timeoutMs = defaultProviderRequestTimeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("Provider request timed out.", "TimeoutError")), timeoutMs);
  return {
    timeoutMs,
    signal: parent ? AbortSignal.any([parent, controller.signal]) : controller.signal,
    get timedOut() { return controller.signal.aborted; },
    close: () => clearTimeout(timer),
  };
}
