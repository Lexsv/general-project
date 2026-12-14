import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createProviderRegistry } from "../shared/provider-registry";
import { RoutingStrategies } from "./routing-strategies";
import {
  strategyProblem,
  newStrategy,
  candidateRates,
} from "./routing-settings";
import { emptyExperimentWorkspace } from "../shared/experiment-contract";
import { saveTask } from "../shared/batch-tasks";
import type { AutomaticRouting } from "../shared/experiment-routing";
const registry = createProviderRegistry();
const primary = { provider: "openai", model: "gpt-5.6-luna", maxTokens: 128 };
const fallback = { ...primary, model: "gpt-5.6-terra" };
const hybrid: AutomaticRouting = {
  mode: "hybrid",
  primary,
  fallback,
  maxGenerationTokens: 128,
  timeoutMs: 10000,
};
describe("Questions routing configuration", () => {
  it("renders exactly the two automatic strategy editors without dispatching", () => {
    const execute = vi.spyOn(registry.get("openai")!, "execute");
    try {
      const html = renderToStaticMarkup(
        <RoutingStrategies
          registry={registry}
          settings={{
            definitions: { hybrid },
            save: vi.fn(),
            reload: vi.fn(),
            error: "",
          }}
        />,
      );
      expect(html).toContain('aria-label="Configure Hybrid"');
      expect(html).toContain('aria-label="Configure Budget"');
      expect(html).not.toContain("Configure Manual");
      expect(execute).not.toHaveBeenCalled();
    } finally {
      execute.mockRestore();
    }
  });
  it("defaults legacy workspaces to Manual and requires both distinct Hybrid models", () => {
    expect(emptyExperimentWorkspace().routingMode ?? "manual").toBe("manual");
    expect(strategyProblem(newStrategy("hybrid"), registry)).toMatch(/model/);
    expect(strategyProblem({ ...hybrid, fallback: primary }, registry)).toMatch(
      /distinct/,
    );
    expect(strategyProblem(hybrid, registry)).toBe("");
  });
  it("requires a finite Budget cap and preserves unknown pricing", () => {
    const budget: AutomaticRouting = {
      mode: "budget",
      candidates: [primary],
      maxGenerationTokens: 128,
      timeoutMs: 1000,
    };
    expect(strategyProblem(budget, registry)).toMatch(/cost/);
    expect(strategyProblem({ ...budget, maxCostUsd: 0 }, registry)).toBe("");
    expect(
      candidateRates(registry, { ...primary, model: "unknown" }),
    ).toBeUndefined();
  });
  it("versions changes to the deterministic contract and keeps historical tasks intact", () => {
    const tasks = saveTask([], {
      question: "Product?",
      reference: "4",
      answerFormat: "integer",
    });
    const edited = saveTask(tasks, {
      ...tasks[0],
      reference: "[4]",
      answerFormat: "integer-array",
    });
    expect(edited[0]).toMatchObject({
      version: 2,
      answerFormat: "integer-array",
    });
    expect(tasks[0]).toMatchObject({ version: 1, reference: "4" });
  });
});

it("keeps a viable fallback available after the preferred model disappears", async () => {
  const { launchConfigurationProblem } = await import("./routing-settings");
  expect(
    launchConfigurationProblem(
      { ...hybrid, primary: { ...primary, model: "removed" } },
      registry,
      () => true,
    ),
  ).toBe("");
  expect(launchConfigurationProblem(hybrid, registry, () => false)).toMatch(
    /Connect/,
  );
});

it("distinguishes observed batch receipts from uncertain exposure across questions", async () => {
  const { ExperimentBudget } = await import("../shared/experiment-budget");
  const budget = new ExperimentBudget({ maxCostUsd: 5 });
  budget.reconcile({ input: 10, output: 10, usd: 1 }, {}, true);
  budget.reconcile(
    { input: 10, output: 10, usd: 2 },
    { cost: { usd: 0.5, source: "provider", estimated: false } },
    false,
  );
  expect(budget.snapshot).toMatchObject({
    observedUsd: 0.5,
    usd: 1.5,
    exposureUsd: 1,
    partialReceipts: true,
  });
  const old = { ...budget.snapshot };
  budget.reconcile({ input: 1, output: 3 }, {}, true);
  expect(budget.snapshot.exposureUsd).toBeUndefined();
  expect(old.exposureUsd).toBe(1);
});
