import { expect, it } from "vitest";
import { ExperimentBudget, requestQuote } from "../shared/experiment-budget";

const q = (usd?: number) => ({ usd, input: 1, output: 1 });
it("admits ten plus twenty cents under thirty cents", () => {
  const budget = new ExperimentBudget({ maxCostUsd: 0.3 });
  budget.reconcile(q(0.1), {}, false);
  expect(budget.check(q(0.2))).toBeUndefined();
});

it("floors monetary caps and rounds positive subunit charges upward", () => {
  const budget = new ExperimentBudget({ maxCostUsd: 0.3000000009 });
  budget.reconcile(q(0.1), {}, false);
  expect(budget.check(q(0.2))).toBeUndefined();
  expect(budget.check(q(0.200000001))).toBe("cost-budget");
  expect(budget.check(q(0.20000000001))).toBe("cost-budget");
  const zero = new ExperimentBudget({ maxCostUsd: 0 });
  expect(zero.check(q(0))).toBeUndefined();
  expect(zero.check(q(1e-12))).toBe("cost-budget");
  expect(zero.check(q())).toBe("unknown-price");
});
it("accumulates tiny requests and recognizes one remaining monetary unit", () => {
  const b = new ExperimentBudget({ maxCostUsd: 1e-6 });
  for (let i = 0; i < 999; i++) b.reconcile(q(1e-9), {}, true);
  expect(b.consumed.usd).toBe(0.000000999);
  expect(b.check(q(1e-9))).toBeUndefined();
  expect(b.check(q(2e-9))).toBe("cost-budget");
});
it("keeps uncertain timeout exposure and charges above a quote without double counting", () => {
  const b = new ExperimentBudget({ maxCostUsd: 0.3 });
  b.reconcile(
    q(0.1),
    { cost: { usd: 0.04, source: "provider", estimated: false } },
    true,
  );
  b.reconcile(
    q(0.05),
    { cost: { usd: 0.1, source: "provider", estimated: false } },
    false,
  );
  expect(b.snapshot).toMatchObject({
    usd: 0.2,
    observedUsd: 0.14,
    exposureUsd: 0.06,
  });
  expect(b.check(q(0.1))).toBeUndefined();
  expect(b.check(q(0.100000001))).toBe("cost-budget");
});
it("combines token-rate products before rounding the request once", () => {
  const price = {
    currency: "USD",
    source: "opencode-discovery",
    asOf: "fixture",
    inputPerMillion: 0.0004,
    outputPerMillion: 0.0006,
  } as const;
  expect(requestQuote(1, 1, price).usd).toBe(1e-9);
  expect(requestQuote(1, 2, price).usd).toBe(2e-9);
});
