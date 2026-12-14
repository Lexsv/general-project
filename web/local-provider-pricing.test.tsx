import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { providerSupportsPricing } from "../shared/active-providers";
import { ProviderModelTable } from "./provider-model-table";
import { createProviderRegistry } from "../shared/provider-registry";
import { requestCost, experimentCost, unavailableCostLabel } from "../shared/request-cost";
import { tokenPricing } from "../shared/token-billing";
import { DEFAULT_ENDPOINTS } from "../shared/provider-endpoints";
import { createManagerConversation } from "../shared/manager-agent";
import { aggregateSessionStats } from "./session-stats";
import { SessionUsageCards } from "./session-stats-panel";
import { RequestMeterCard } from "./request-meter-card";
import { compareRuns } from "./comparison-report";
import { comparisonCells } from "./comparison-report-pdf";
import type { Attempt, Run } from "../shared/models";

const attempt: Attempt = { id: "a", status: "succeeded", text: "Synthetic", ms: 2000, actualModel: "fixture", usage: { input: 40, output: 10 }, cost: { usd: 0, source: "provider", estimated: false }, timing: { generationMs: 2000, tokensPerSecond: 5 } };
const run = (providers: string[]): Run => ({
  results: providers.map((provider, i) => ({ id: `${i}`, expert: { id: `${i}`, name: provider, provider, model: "fixture" }, attempts: [attempt] })),
  evaluations: [], snapshot: { experts: providers.map((provider, i) => ({ id: `${i}`, name: provider, provider, model: "fixture" })), evaluator: { provider: "openai" } },
} as unknown as Run);

it.each([['ollama', false], ['openai', true], ['opencode-console', true]] as const)("declares pricing applicability for %s", (provider, applicable) => {
  expect(providerSupportsPricing(provider)).toBe(applicable);
  const html = renderToStaticMarkup(<ProviderModelTable ids={['fixture']} provider={provider} selectedModel="" view="pricing" registry={createProviderRegistry()} onConfigure={() => { throw new Error('No configuration authorized'); }} />);
  if (applicable) expect(html).toContain('Pricing (USD');
  else { expect(html).toContain('Inference cost: N/A'); expect(html).not.toContain('<table'); expect(html).not.toContain('Sort'); }
});
it('does not turn local inference into a free billable request, even with legacy zero-cost metadata', () => {
  expect(requestCost(attempt, 'ollama')).toBeUndefined();
  expect(tokenPricing('ollama', 'fixture', DEFAULT_ENDPOINTS.ollama, 40, { input: 1, output: 2 })).toBeUndefined();
  expect(unavailableCostLabel('ollama')).toBe('N/A');
  expect(attempt.usage).toEqual({ input: 40, output: 10 });
  expect(attempt.timing?.tokensPerSecond).toBe(5);
});
it.each(['openai', 'opencode-console'])('preserves real zero billing and unknown pricing for %s', provider => {
  expect(requestCost(attempt, provider)?.usd).toBe(0);
  expect(unavailableCostLabel(provider)).toBe('Not available');
});
it('keeps local requests out of missing-price lists and preserves cloud contributions in mixed comparisons', () => {
  expect(experimentCost(run(['ollama']))).toMatchObject({ known: 0, notApplicable: 1, missing: [] });
  expect(experimentCost(run(['ollama', 'openai']))).toMatchObject({ known: 1, notApplicable: 1, missing: [], amount: 0 });
  const row = compareRuns([run(['ollama'])])[0];
  expect(comparisonCells(row, new Map())[5]).toBe('N/A');
  expect(row.input.sum).toBe(40); expect(row.output.sum).toBe(10); expect(row.duration).toBe(2000);
});
it('renders local session and request costs as N/A while retaining usage and elapsed time', () => {
  const state = createManagerConversation();
  const meter = { id: 'local', sessionId: state.conversation.id, runId: 'run', provider: 'ollama', model: 'fixture', library: 'js-tiktoken' as const, status: 'completed' as const, startedAt: 100, endedAt: 2100, actualInputTokens: 40, actualOutputTokens: 10, actualTotalTokens: 50, providerRequestCost: 0 };
  state.requestMeters = [meter];
  const stats = aggregateSessionStats(state);
  expect(stats.models[0]).toMatchObject({ requests: 1, milliseconds: 2000, pricedRequests: 0 });
  const html = renderToStaticMarkup(<SessionUsageCards stats={stats} />);
  expect(html.match(/>N\/A</g)).toHaveLength(2); expect(html).not.toContain('$0');
  const request = renderToStaticMarkup(<RequestMeterCard meter={meter} />);
  expect(request).toContain('N/A'); expect(request).not.toContain('$0'); expect(request).toContain('40'); expect(request).toContain('10');
  state.requestMeters.push({ ...meter, id: 'cloud', provider: 'openai', providerRequestCost: 0.1 });
  const mixed = aggregateSessionStats(state);
  expect(mixed.summary).toMatchObject({ requests: 2, milliseconds: 4000, usd: 0.1, pricedRequests: 1 });
});
