import type { Run } from "../shared/models";

// Call only at an explicit historical import boundary; current runs must not enter here.
export function importHistoricalOpenAIRun(source: Run): Run {
  if (source.snapshot.validationPolicy !== undefined)
    throw new Error("Run already has a validation policy.");
  if (
    source.snapshot.experts.some(
      (e) => e.provider && e.provider !== "openai",
    ) ||
    (source.snapshot.evaluator.provider &&
      source.snapshot.evaluator.provider !== "openai")
  )
    throw new Error("Historical OpenAI import cannot accept another provider.");
  const run = structuredClone(source);
  run.snapshot.experts.forEach((e) => {
    e.provider = "openai";
  });
  run.snapshot.evaluator.provider = "openai";
  (
    run.snapshot as { validationPolicy?: "historical-openai-v0" }
  ).validationPolicy = "historical-openai-v0";
  const freeze = (value: unknown): void => {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
  };
  freeze(run.snapshot);
  run.results.forEach((result, index) => {
    result.expert = run.snapshot.experts[index] ?? result.expert;
  });
  return run;
}
