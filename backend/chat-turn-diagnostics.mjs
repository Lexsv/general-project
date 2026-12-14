// Only these application-owned messages may leave the provisional memory pipeline.
const validationReasons = [
  "Unsupported field evidence.", "Missing field evidence.", "Ambiguous field evidence.",
  "Unsupported fact evidence.", "Memory repair changed the proposed edits.",
  "Memory repair dropped the proposed edits.", "Invalid versioned memory proposal.",
  "The proposed memory change could not be grounded.", "The memory target is ambiguous.",
];

export function memoryValidationReason(error) {
  return validationReasons.find(reason => error?.startsWith(reason));
}

export function addReportedUsage(diagnostics, input, output, total) {
  if (!diagnostics) return;
  const count = value => Number.isSafeInteger(value) && value >= 0;
  if (!count(total) && count(input) && count(output)) total = input + output;
  for (const [key, value] of Object.entries({input, output, total})) {
    if (!count(value)) continue;
    const sum = (diagnostics.usage?.[key] ?? 0) + value;
    if (count(sum)) (diagnostics.usage ??= {})[key] = sum;
  }
}
