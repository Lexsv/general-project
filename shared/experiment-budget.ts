import type { Usage } from "./models";
import type { RequestCost } from "./request-cost";
import { moneyUnits, quoteUsd, unitsToUsd } from "./routing-money.ts";
import type { TokenPricing } from "./token-billing";

export type Quote = { input: number; output: number; usd?: number };
export type Receipt = { usage?: Usage; cost?: RequestCost };
type Limits = { maxCostUsd?: number; maxTotalTokens?: number };

function amount(n: number) {
  return Number.isFinite(n) && n >= 0;
}
function tokens(n: number) {
  return Number.isSafeInteger(n) && n >= 0;
}

// Input is the conservative estimate for the prepared request; output includes billable reasoning.
export function requestQuote(
  input: number,
  output: number,
  pricing: TokenPricing | "local-no-api-charge" | undefined,
): Quote {
  if (!tokens(input) || !tokens(output) || !output)
    throw new Error("Invalid token estimate.");
  if (pricing === "local-no-api-charge") return { input, output, usd: 0 };
  if (!pricing || pricing.source === "opencode-fallback")
    return { input, output };
  const inputRate = Math.max(
    pricing.inputPerMillion,
    pricing.cachedInputPerMillion ?? 0,
    pricing.cacheWritePerMillion ?? 0,
    pricing.longCacheWritePerMillion ?? 0,
  );
  if (!amount(inputRate) || !amount(pricing.outputPerMillion))
    return { input, output };
  const usd = quoteUsd(input, inputRate, output, pricing.outputPerMillion);
  return { input, output, usd };
}

// Create once per explicit batch. A quote is held through asynchronous dispatch.
export class ExperimentBudget {
  readonly maxCostUsd?: number;
  readonly maxTotalTokens?: number;
  private chargedTokens = 0;
  private chargedUnits = 0n;
  private heldTokens = 0;
  private heldUnits = 0n;
  private readonly capUnits?: bigint;
  private unknownUsd = false;
  private observedUnits = 0n;
  private partialReceipts = false;
  get snapshot() {
    return {
      ...this.consumed,
      observedUsd: unitsToUsd(this.observedUnits),
      partialReceipts: this.partialReceipts,
      exposureUsd: this.unknownUsd
        ? undefined
        : unitsToUsd(this.chargedUnits - this.observedUnits),
    };
  }

  constructor({ maxCostUsd, maxTotalTokens }: Limits = {}) {
    if (maxCostUsd !== undefined && !amount(maxCostUsd))
      throw new Error("Invalid cost limit.");
    if (maxTotalTokens !== undefined && !tokens(maxTotalTokens))
      throw new Error("Invalid token limit.");
    this.capUnits =
      maxCostUsd === undefined ? undefined : moneyUnits(maxCostUsd, "cap");
    this.maxCostUsd = maxCostUsd;
    this.maxTotalTokens = maxTotalTokens;
  }

  get consumed() {
    return {
      tokens: this.chargedTokens,
      usd: this.unknownUsd ? undefined : unitsToUsd(this.chargedUnits),
    };
  }

  check(q: Quote) {
    if (
      !tokens(q.input) ||
      !tokens(q.output) ||
      !q.output ||
      (q.usd !== undefined && !amount(q.usd))
    )
      return "invalid-quote";
    if (this.maxCostUsd !== undefined && q.usd === undefined)
      return "unknown-price";
    if (
      this.maxTotalTokens !== undefined &&
      this.chargedTokens + this.heldTokens + q.input + q.output > this.maxTotalTokens
    )
      return "token-budget";
    if (
      this.capUnits !== undefined &&
      this.chargedUnits + this.heldUnits + moneyUnits(q.usd!) > this.capUnits
    )
      return "cost-budget";
  }

  get overLimit() {
    return (this.capUnits !== undefined && this.chargedUnits + this.heldUnits > this.capUnits) ||
      (this.maxTotalTokens !== undefined && this.chargedTokens + this.heldTokens > this.maxTotalTokens);
  }

  reserve(quote: Quote) {
    const q = { ...quote };
    const denial = this.check(q);
    if (denial) return denial;
    const units = moneyUnits(q.usd ?? 0);
    const count = q.input + q.output;
    this.heldUnits += units;
    this.heldTokens += count;
    let open = true;
    const cancel = () => {
      if (!open) return false;
      open = false;
      this.heldUnits -= units;
      this.heldTokens -= count;
      return true;
    };
    return { cancel, settle: (receipt: Receipt, uncertain: boolean) => {
      if (!cancel()) throw Error("Reservation already closed.");
      return this.reconcile(q, receipt, uncertain);
    }};
  }

  reconcile(q: Quote, receipt: Receipt, uncertain: boolean) {
    const count = (actual: number | undefined, reserved: number) =>
      actual === undefined || !tokens(actual)
        ? reserved
        : uncertain
          ? Math.max(actual, reserved)
          : actual;
    const input = count(receipt.usage?.input, q.input);
    const output = count(receipt.usage?.output, q.output);
    const actual = receipt.cost?.usd;
    const usd =
      actual === undefined || !amount(actual)
        ? q.usd
        : uncertain
          ? q.usd === undefined
            ? undefined
            : Math.max(actual, q.usd)
          : actual;
    if (actual !== undefined && amount(actual))
      this.observedUnits += moneyUnits(actual);
    else if (q.usd !== 0) this.partialReceipts = true;
    this.chargedTokens += input + output;
    if (usd === undefined) this.unknownUsd = true;
    else this.chargedUnits += moneyUnits(usd);
    return {
      input,
      output,
      usd: usd === undefined ? undefined : unitsToUsd(moneyUnits(usd)),
    }; // allowance consumed; raw receipt stays on the attempt
  }
}
