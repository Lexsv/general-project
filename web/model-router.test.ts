import { describe, expect, it, vi } from "vitest";
import { ExperimentBudget, requestQuote } from "../shared/experiment-budget";
import { routeQuestion, type Outcome, type Routing } from "../shared/model-router";
import { questionValidator } from "../shared/question-validation";
import type { TokenPricing } from "../shared/token-billing";

const task = {
  question: "Calculate 347 × 29.",
  reference: "10063",
  format: "integer",
} as const;
const candidate = (provider: string, model: string) => ({
  provider,
  model,
  maxTokens: 10,
});
const primary = candidate("ollama", "alpha");
const fallback = candidate("openai", "beta");
const hybrid = { mode: "hybrid", primary, fallback } as const;
const valid: Outcome = {
  status: "response",
  text: task.reference,
  finish: "complete",
};
const wrong: Outcome = { ...valid, text: "9" };
type Automatic = Exclude<Routing, { mode: "manual" }>;

function fixture(
  outcomes: Outcome[],
  prices: Record<string, number | undefined> = {},
) {
  const dispatch = vi.fn(
    async (
      _c: typeof primary,
      _question: string,
      _plan: unknown,
      _signal?: AbortSignal,
    ) => {
      const next = outcomes.shift();
      if (!next) throw new Error("Unexpected dispatch");
      return next;
    },
  );
  const assess = vi.fn(async (c: typeof primary) => ({
    quote: {
      input: 5,
      output: 10,
      usd: Object.hasOwn(prices, c.model) ? prices[c.model] : 1,
    },
  }));
  const run = (
    strategy: Automatic = hybrid,
    budget = new ExperimentBudget(),
    signal?: AbortSignal,
  ) => routeQuestion(strategy, task, budget, { assess, dispatch }, signal);
  const dispatched = () =>
    dispatch.mock.calls.map(([c]) => [c.provider, c.model]);
  return { run, dispatch, assess, dispatched };
}

describe("question routing", () => {
  it.each(["complete", "output-limit"] as const)(
    "accepts a valid primary at %s",
    async (finish) => {
      const f = fixture([{ ...valid, finish }]);
      expect((await f.run()).reason).toBe("accepted");
      expect(f.dispatched()).toEqual([["ollama", "alpha"]]);
    },
  );
  it.each([
    ["ollama", "ollama"],
    ["ollama", "openai"],
    ["openai", "ollama"],
    ["openai", "opencode-console"],
    ["openai", "openai"],
  ])(
    "switches %s to %s with only the original question",
    async (first, second) => {
      const f = fixture([wrong, valid]);
      const result = await f.run({
        mode: "hybrid",
        primary: candidate(first, "alpha"),
        fallback: candidate(second, "beta"),
      });
      expect(result.reason).toBe("accepted");
      expect(result.attempts[0].check?.correctness).toBe("incorrect");
      expect(f.dispatched()).toEqual([
        [first, "alpha"],
        [second, "beta"],
      ]);
      expect(f.dispatch.mock.calls.map(([, question]) => question)).toEqual([
        task.question,
        task.question,
      ]);
      expect(JSON.stringify(f.dispatch.mock.calls)).not.toContain(
        task.reference,
      );
    },
  );
  it.each<[Outcome, string]>([
    [{ ...valid, text: "Answer: 10063" }, "invalid-format"],
    [{ ...wrong, finish: "output-limit" }, "incomplete"],
    [{ ...valid, finish: "incomplete" }, "incomplete"],
    [{ status: "failure", reason: "recoverable" }, "recoverable"],
    [{ status: "failure", reason: "timeout" }, "timeout"],
  ])("continues after a classified eligible outcome", async (first, reason) => {
    const f = fixture([first, valid]);
    const r = await f.run();
    expect(r.reason).toBe("accepted");
    expect(r.decisions).toContainEqual({
      candidate: primary,
      action: "continue",
      reason,
    });
    expect(f.dispatched()).toEqual([
      ["ollama", "alpha"],
      ["openai", "beta"],
    ]);
  });
  it.each(["refusal", "cancelled", "policy-denied", "ambiguous"] as const)(
    "stops on %s",
    async (reason) => {
      const f = fixture([{ status: "failure", reason }]);
      expect((await f.run()).reason).toBe(reason);
      expect(f.dispatched()).toEqual([["ollama", "alpha"]]);
    },
  );
  it("honors cancellation before dispatch and while awaiting a receipt", async () => {
    const f = fixture([]);
    const controller = new AbortController();
    f.dispatch.mockImplementationOnce(async () => {
      controller.abort();
      return { ...valid, usage: { output: 3 } };
    });
    const result = await f.run(
      hybrid,
      new ExperimentBudget(),
      controller.signal,
    );
    expect(result.reason).toBe("cancelled");
    expect(result.attempts[0].outcome.usage?.output).toBe(3);
    expect(
      (await f.run(hybrid, new ExperimentBudget(), controller.signal)).attempts,
    ).toHaveLength(0);
    expect(f.dispatched()).toEqual([["ollama", "alpha"]]);
  });
  it("keeps every failed validation and defaults to two actual dispatches", async () => {
    const f = fixture([wrong, wrong]);
    const r = await f.run(
      {
        mode: "budget",
        candidates: [primary, fallback, candidate("ollama", "gamma")],
      },
      new ExperimentBudget({ maxCostUsd: 5 }),
    );
    expect(r.reason).toBe("attempt-limit");
    expect(r.attempts.map((a) => a.check?.correctness)).toEqual([
      "incorrect",
      "incorrect",
    ]);
    expect(f.dispatched()).toEqual([
      ["ollama", "alpha"],
      ["openai", "beta"],
    ]);
  });
  it("checks eligibility again before dispatch", async () => {
    const f = fixture([valid]);
    let checked = 0;
    const r = await routeQuestion(hybrid, task, new ExperimentBudget(), {
      dispatch: f.dispatch,
      assess: async (c) =>
        c.model === "alpha" && ++checked === 2
          ? { skip: "unavailable" }
          : { quote: { input: 5, output: 10 } },
    });
    expect(r.reason).toBe("accepted");
    expect(f.dispatched()).toEqual([["openai", "beta"]]);
  });
});

describe("experiment allowance", () => {
  it("orders by affordable cost and preserves configured order for ties", async () => {
    const f = fixture([wrong, valid], { alpha: 3, beta: 1, gamma: 1 });
    const r = await f.run(
      {
        mode: "budget",
        candidates: [primary, fallback, candidate("ollama", "gamma")],
      },
      new ExperimentBudget({ maxCostUsd: 2 }),
    );
    expect(r.decisions[0].reason).toBe("cost-budget");
    expect(f.dispatched()).toEqual([
      ["openai", "beta"],
      ["ollama", "gamma"],
    ]);
  });
  it.each([3, undefined])(
    "skips unaffordable or unpriced primary without consuming an attempt",
    async (usd) => {
      const f = fixture([valid], { alpha: usd, beta: 0 });
      const r = await f.run(
        { ...hybrid, maxAttempts: 1 },
        new ExperimentBudget({ maxCostUsd: 0 }),
      );
      expect(r.reason).toBe("accepted");
      expect(f.dispatched()).toEqual([["openai", "beta"]]);
    },
  );
  it("retains failed receipts across questions without double counting", async () => {
    const budget = new ExperimentBudget({ maxCostUsd: 2, maxTotalTokens: 25 });
    const f = fixture([
      {
        status: "failure",
        reason: "recoverable",
        cost: { usd: 0.5, source: "provider", estimated: false },
        usage: { input: 4, output: 1 },
      },
      valid,
    ]);
    expect((await f.run(hybrid, budget)).reason).toBe("accepted");
    expect(budget.consumed).toEqual({ tokens: 20, usd: 1.5 });
    expect((await f.run(hybrid, budget)).reason).toBe("no-eligible-candidate");
    expect(f.dispatched()).toEqual([
      ["ollama", "alpha"],
      ["openai", "beta"],
    ]);
  });
  it("retains uncertain timeout exposure even with a partial receipt", async () => {
    const budget = new ExperimentBudget({ maxCostUsd: 1 });
    const f = fixture([
      {
        status: "failure",
        reason: "timeout",
        usage: { input: 2 },
        cost: { usd: 0.1, source: "provider", estimated: false },
      },
    ]);
    expect((await f.run(hybrid, budget)).reason).toBe("no-eligible-candidate");
    expect(budget.consumed).toEqual({ tokens: 15, usd: 1 });
    expect(f.dispatched()).toEqual([["ollama", "alpha"]]);
  });
  it("requires a Budget cost cap and propagates unknown cost in uncapped Hybrid", async () => {
    const f = fixture([valid], { alpha: undefined });
    const budget = new ExperimentBudget();
    await expect(
      f.run({ mode: "budget", candidates: [primary] }, budget),
    ).rejects.toThrow(/cost limit/);
    await f.run(hybrid, budget);
    expect(budget.consumed.usd).toBeUndefined();
    expect(f.dispatched()).toEqual([["ollama", "alpha"]]);
  });
  it("quotes input at the highest applicable rate plus the full output allowance", () => {
    const price: TokenPricing = {
      inputPerMillion: 1,
      outputPerMillion: 5,
      cacheWritePerMillion: 2,
      currency: "USD",
      source: "openai-model-page",
      asOf: "fixture",
    };
    expect(requestQuote(100, 10, price).usd).toBe(250 / 1e6);
    expect(
      requestQuote(100, 10, { ...price, source: "opencode-fallback" }).usd,
    ).toBeUndefined();
    expect(requestQuote(100, 10, "local-no-api-charge")).toEqual({
      input: 100,
      output: 10,
      usd: 0,
    });
  });
});

describe("answer contracts", () => {
  const check = questionValidator({
    question: "Return the array.",
    reference: "[0,4,16]",
    format: "integer-array",
  });
  it("compares whole normalized answers in order", () => {
    expect(check(" [0, 4, 16]\n", "output-limit")).toEqual({
      format: "valid",
      correctness: "correct",
      completeness: "complete",
    });
    expect(check("[16,4,0]", "complete").correctness).toBe("incorrect");
  });
  it.each([
    "[0,4,",
    "[0,4,16] extra",
    "[0,4,16.000000000000001]",
    "[0,4,true]",
    "Array.of(0,4,16)",
  ])("rejects %s", (text) => {
    expect(check(text, "output-limit")).toEqual({
      format: "invalid",
      correctness: "unassessed",
      completeness: "incomplete",
    });
  });
  it("rejects invalid references before execution", () => {
    expect(() => questionValidator({ ...task, reference: "9 * 4" })).toThrow();
  });
});

describe("pre-dispatch boundaries", () => {
  it("rejects repeated provider/model identities before making a request", async () => {
    const f = fixture([]);
    await expect(
      f.run({ ...hybrid, fallback: { ...primary } }),
    ).rejects.toThrow(/duplicate/);
    expect(f.dispatched()).toEqual([]);
  });

  it("cancels during the eligibility recheck without dispatching", async () => {
    const f = fixture([]);
    const controller = new AbortController();
    f.assess
      .mockImplementationOnce(async () => ({
        quote: { input: 5, output: 10, usd: 1 },
      }))
      .mockImplementationOnce(async () => {
        controller.abort();
        return { quote: { input: 5, output: 10, usd: 1 } };
      });
    expect(
      (await f.run(hybrid, new ExperimentBudget(), controller.signal)).reason,
    ).toBe("cancelled");
    expect(f.dispatched()).toEqual([]);
  });

  it("keeps preceding attempts if the next eligibility check throws", async () => {
    const f = fixture([wrong]);
    const r = await routeQuestion(hybrid, task, new ExperimentBudget(), {
      dispatch: f.dispatch,
      assess: async (c) => {
        if (c.model === fallback.model) throw new Error("unclassified");
        return { quote: { input: 5, output: 10 } };
      },
    });
    expect(r.reason).toBe("ambiguous");
    expect(r.attempts).toHaveLength(1);
    expect(f.dispatched()).toEqual([["ollama", "alpha"]]);
  });

  it("skips a generation plan exceeding the candidate's configured output cap", async () => {
    const f = fixture([valid]);
    const result = await f.run({
      ...hybrid,
      primary: { ...primary, maxTokens: 1 },
    });
    expect(result.decisions[0].reason).toBe("generation-limit");
    expect(f.dispatched()).toEqual([["openai", "beta"]]);
  });
});

it("preserves candidate order for quotes in the same nanodollar and shares allowance across fallback and the next question",async()=>{
  const f=fixture([wrong,valid,valid],{alpha:0.1000000004,beta:0.1000000001});
  const config={mode:"budget",candidates:[primary,fallback]} as const;
  const budget=new ExperimentBudget({maxCostUsd:0.300000003});
  expect((await f.run(config,budget)).reason).toBe("accepted");
  expect((await f.run(config,budget)).reason).toBe("accepted");
  expect(f.dispatched()).toEqual([["ollama","alpha"],["openai","beta"],["ollama","alpha"]]);
  expect(budget.consumed.usd).toBe(0.300000003);
});

it("reserves shared USD and token allowances before async dispatch", async () => {
  for (const limits of [{maxCostUsd:1}, {maxTotalTokens:15}]) {
    const budget = new ExperimentBudget(limits);
    const {run,dispatch} = fixture([valid,valid]);
    const runs = await Promise.all([run(hybrid,budget),run(hybrid,budget)]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(runs.map(r=>r.attempts.length).sort()).toEqual([0,1]);
    expect(budget.consumed).toEqual({tokens:15,usd:1});
  }
});

it("releases a quote when persistence prevents dispatch", async () => {
  const budget = new ExperimentBudget({maxCostUsd:1});
  const {assess,dispatch,run}=fixture([valid]);
  await expect(routeQuestion(hybrid,task,budget,{assess,dispatch,beforeDispatch:async()=>{throw Error("storage")}})).rejects.toThrow("storage");
  expect((await run(hybrid,budget)).reason).toBe("accepted");
  expect(dispatch).toHaveBeenCalledTimes(1);
});

it("does not charge a server denial or try another candidate", async () => {
  const budget=new ExperimentBudget({maxCostUsd:1});
  const {run,dispatch}=fixture([{status:"failure",reason:"policy-denied",dispatched:false}]);
  expect((await run(hybrid,budget)).reason).toBe("policy-denied");
  expect(budget.consumed).toEqual({tokens:0,usd:0});
  expect(dispatch).toHaveBeenCalledTimes(1);
});
