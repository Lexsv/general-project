export const suspectedHallucinationCode = 'SUSPECTED_HALLUCINATION' as const;
export const suspectedHallucinationMessage = 'The model generated evidence that could not be verified against the original message. The memory change was rejected.';
export type MemoryFailureDiagnostic = {
  code: typeof suspectedHallucinationCode;
  category: 'model_dependent';
  message: string;
};

/** Classification describes a rejected model proposal, not a confirmed hallucination. */
export function memoryFailureDiagnostic(reason: string): MemoryFailureDiagnostic | undefined {
  if (reason === 'Unsupported fact evidence.') return {
    code: suspectedHallucinationCode, category: 'model_dependent', message: suspectedHallucinationMessage,
  };
}
export function isSuspectedHallucination(value: unknown): value is MemoryFailureDiagnostic {
  const v = value as Partial<MemoryFailureDiagnostic> | null;
  return v?.code === suspectedHallucinationCode && v.category === 'model_dependent' && typeof v.message === 'string';
}
