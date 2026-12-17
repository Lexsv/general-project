import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { admissionMessages } from "../shared/execution-policy.ts";
import { requestQuote } from "../shared/experiment-budget.ts";
import { moneyUnits } from "../shared/routing-money.ts";
import { credentialProviderEndpoints } from "../shared/active-providers.ts";
import { responseBilling, tokenCost, tokenPricing } from "../shared/token-billing.ts";

export class AdmissionDenied extends Error {
  constructor(code, day) {
    super(admissionMessages[code]);
    const resetAt = new Date(Date.parse(day) + 86400000).toISOString();
    this.reply = {
      status: 403,
      body: { error: this.message, limitCode: code, ...(code.startsWith("daily_") && { resetAt }) },
    };
  }
}

function setting(raw, integer = false) {
  if (raw === undefined || raw === "") return;
  if (
    !/^\d+(\.\d{1,9})?$/.test(String(raw)) ||
    (integer ? !Number.isSafeInteger(+raw) : moneyUnits(+raw) > BigInt(Number.MAX_SAFE_INTEGER))
  )
    throw Error("Invalid daily allowance.");
  return Number(raw);
}

// Admission estimate for bounded text generation, never an invoice guarantee.
// Include the final serialized request, message overhead and the highest applicable tier.
function estimate(provider, payload) {
  const output = payload.max_output_tokens ?? payload.max_completion_tokens;
  if (payload.max_tokens !== undefined) return;
  const messages = payload.input ?? payload.messages;
  if (
    !Number.isSafeInteger(output) ||
    output < 1 ||
    payload.n != null ||
    (payload.service_tier != null && payload.service_tier !== "default") ||
    payload.previous_response_id ||
    payload.conversation ||
    payload.prompt ||
    payload.audio ||
    payload.modalities ||
    payload.background ||
    payload.prediction ||
    (payload.tools &&
      (!Array.isArray(payload.tools) || payload.tools.some((t) => t?.type !== "function")))
  )
    return;
  if (
    typeof messages !== "string" &&
    (!Array.isArray(messages) ||
      messages.some(
        (m) =>
          !m ||
          (m.type && !["message", "function_call", "function_call_output"].includes(m.type)) ||
          (m.content != null &&
            typeof m.content !== "string" &&
            (!Array.isArray(m.content) ||
              m.content.some((p) => !["input_text", "output_text", "text"].includes(p?.type)))),
      ))
  )
    return;
  const input =
    Buffer.byteLength(JSON.stringify(payload)) +
    256 +
    (Array.isArray(messages) ? messages.length * 32 : 0);
  const price = tokenPricing(provider, payload.model, credentialProviderEndpoints[provider], input);
  return requestQuote(input, output, price).usd;
}

export function createDailyAdmission(
  db,
  {
    dailyUsd = process.env.DAY34_DAILY_USD,
    requests = process.env.DAY34_USER_REQUESTS,
    concurrency = 4,
    now = Date.now,
  } = {},
) {
  const dollars = setting(dailyUsd),
    limit = setting(requests, true);
  if (dollars === undefined && limit === undefined) return;
  const cap = dollars === undefined ? undefined : moneyUnits(dollars, "cap");
  const scope = new AsyncLocalStorage();
  let active = 0;
  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_requests (
      day TEXT, profile TEXT, request TEXT, PRIMARY KEY(day,profile,request)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS daily_attempts (
      id TEXT PRIMARY KEY, day TEXT NOT NULL, profile TEXT NOT NULL, request TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL, reserved INTEGER NOT NULL,
      charged INTEGER, basis TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS daily_attempt_day ON daily_attempts(day);
  `);
  const total = db.prepare(
    "SELECT coalesce(sum(coalesce(charged,reserved)),0) AS units FROM daily_attempts WHERE day=?",
  );
  total.setReadBigInts(true);

  function reserve(provider, payload, local = false) {
    const day = new Date(now()).toISOString().slice(0, 10);
    const { profile, request } = scope.getStore() ?? { profile: "general", request: randomUUID() };
    const deny = (code) => {
      const error = new AdmissionDenied(code, day);
      // Manager and RAG translate adapter exceptions. Keep the safe reason on this request only.
      const current = scope.getStore();
      if (current) current.response.denial = error.reply;
      throw error;
    };
    // An auxiliary call cannot continue a turn after a policy rejection.
    const denied = scope.getStore()?.response.denial;
    if (denied) throw new AdmissionDenied(denied.body.limitCode, day);
    if (provider && active >= concurrency) deny("busy");
    const usd = local || !provider ? 0 : estimate(provider, payload);
    if (cap !== undefined && usd === undefined) deny("unpriced");
    const units = moneyUnits(usd ?? 0);
    const id = randomUUID();
    // Retrieval approval already owns a synchronous write transaction.
    const nested = db.isTransaction;
    db.exec(nested ? "SAVEPOINT daily_admit" : "BEGIN IMMEDIATE");
    try {
      const inserted =
        profile !== "service:catalog" &&
        db.prepare("INSERT OR IGNORE INTO daily_requests VALUES(?,?,?)").run(day, profile, request);
      if (
        inserted?.changes &&
        limit !== undefined &&
        db
          .prepare("SELECT count(*) AS n FROM daily_requests WHERE day=? AND profile=?")
          .get(day, profile).n > limit
      )
        deny("daily_requests");
      if (cap !== undefined && provider && !local && total.get(day).units + units > cap)
        deny("daily_budget");
      if (provider)
        db.prepare("INSERT INTO daily_attempts VALUES(?,?,?,?,?,?,?,NULL,?)").run(
          id,
          day,
          profile,
          request,
          provider,
          /^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(payload.model) ? payload.model : "unknown",
          units,
          usd === undefined ? "unpriced" : "held",
        );
      db.exec(nested ? "RELEASE daily_admit" : "COMMIT");
    } catch (error) {
      db.exec(nested ? "ROLLBACK TO daily_admit; RELEASE daily_admit" : "ROLLBACK");
      throw error;
    }
    if (!provider) return;
    active++;
    let released = false;
    return {
      id,
      release() {
        if (!released) active--;
        released = true;
      },
      settle(data) {
        if (local) return settle(id, 0, "local");
        const { usage, cost, actualModel } = responseBilling(provider, data);
        if (cost && !cost.estimated) return settle(id, cost.usd, "reported");
        if (actualModel && actualModel !== payload.model) return false;
        const price = tokenPricing(
          provider,
          payload.model,
          credentialProviderEndpoints[provider],
          usage?.input,
        );
        const actual = price?.source !== "opencode-fallback" ? tokenCost(usage, price) : undefined;
        if (actual === undefined) return false;
        return settle(id, actual, "estimated");
      },
    };
  }
  function settle(id, usd, basis) {
    return !!db
      .prepare("UPDATE daily_attempts SET charged=?,basis=? WHERE id=? AND charged IS NULL")
      .run(moneyUnits(usd), basis, id).changes;
  }
  return {
    within: (profile, request, fn) =>
      scope.run(
        {
          profile,
          request,
          response: profile === "service:catalog" ? {} : (scope.getStore()?.response ?? {}),
        },
        fn,
      ),
    capped: cap !== undefined,
    denial: () => scope.getStore()?.response.denial,
    reserve,
    cached: () => reserve(),
  };
}
