import { providerTokenRate } from "../shared/ollama-protocol";
import type { Attempt } from '../shared/models';
import { seconds } from './result-format';

/** These values describe provider stages, never estimates from client wall time. */
export const performanceColumns = [
  ['tokensPerSecond', 'Generation Speed (tokens/sec)'],
  ['promptTokensPerSecond', 'Prompt Processing Speed (tokens/sec)'],
  ['loadMs', 'Model loading duration'],
  ['promptMs', 'Prompt processing duration'],
  ['generationMs', 'Generation duration'],
  ['totalMs', 'Provider total duration'],
] as const;
export type PerformanceKey = typeof performanceColumns[number][0];
const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
export function performanceValue(attempt: Attempt | undefined, key: PerformanceKey): number | undefined {
  const timing = attempt?.timing;
  const value = timing?.[key];
  const duration = key === 'tokensPerSecond' ? timing?.generationMs : key === 'promptTokensPerSecond' ? timing?.promptMs : undefined;
  if ((key === 'tokensPerSecond' || key === 'promptTokensPerSecond') && (!valid(duration) || duration <= 0)) return undefined;
  if(value === undefined && (key === 'tokensPerSecond' || key === 'promptTokensPerSecond'))
    return providerTokenRate(key === 'tokensPerSecond' ? attempt?.usage?.output : attempt?.usage?.input, duration);
  return valid(value) ? value : undefined;
}
export function formatPerformance(key: PerformanceKey, value: number | undefined): string {
  return !valid(value) ? 'N/A' : key.endsWith('PerSecond') ? value.toFixed(2) : seconds(value);
}
