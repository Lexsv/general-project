// Manual smoke only. No discovery, redirects, retries, provider fallback or credentials.
import { tasks } from "./day34-tasks.mjs";
import { questionValidator } from "../shared/question-validation.ts";
import { ollamaOrigin, ollamaUsage } from "../shared/ollama-protocol.ts";
const origin = ollamaOrigin(process.argv[2]);
if (!origin || process.argv[3] !== "--six-calls")
  throw Error("Supply an approved private Ollama origin and --six-calls.");
const model = "qwen3:4b";
for (const arm of ["baseline", "compact"]) {
  const system =
    arm === "baseline"
      ? "You are answering a short educational benchmark. Work carefully and accurately. Please follow the requested answer format exactly. Do not include any commentary, introductory phrases, markdown, code fences, units, or explanation. Return only the answer in the requested format."
      : "Only the requested answer. No explanation, units or markdown.";
  for (const task of tasks) {
    const start = performance.now();
    const response = await fetch(origin + "/api/chat", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(120000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        think: true,
        messages: [
          { role: "system", content: system },
          { role: "user", content: task.question },
        ],
        options: { num_predict: 128, temperature: 0, seed: 34 },
      }),
    });
    if (!response.ok) throw Error("Ollama status " + response.status);
    const data = await response.json();
    if (data.model !== model || data.done !== true || data.eval_count > 128)
      throw Error("Unexpected model or completion.");
    console.log(
      JSON.stringify({
        arm,
        task: tasks.indexOf(task) + 1,
        ...ollamaUsage(data),
        loadMs: Math.round(data.load_duration / 1e6),
        ms: Math.round(performance.now() - start),
        finish: data.done_reason,
        check: questionValidator(task)(
          data.message.content,
          data.done_reason === "stop" ? "complete" : "output-limit",
        ),
      }),
    );
  }
}
