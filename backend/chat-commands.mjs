import { readParameterRows } from "../shared/api-parameters.ts";
import { discloseDiagnostics } from "./invariant-disclosure.mjs";
import { persistFailedUsage } from "./turn-usage.mjs";
import { validateChatRag } from "./conversational-rag.mjs";
import { createHash, randomUUID } from "node:crypto";
import { executeChatTurn, InvariantError } from "./invariant-turn.mjs";
import { policyIssue } from "./invariant-validator.mjs";
import { proposalReceipt } from "./week3-memory-proposals.mjs";
import { resolveSessionPersonalization } from "./session-personalization.mjs";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function validate(body, scope, providerAvailable) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      Object.keys(body).some(k => !["model", "provider", "question", "turnId", "execute", "rag", "parameters"].includes(k)) ||
      (body.execute !== undefined && body.execute !== true) ||
      (body.turnId !== undefined && (typeof body.turnId !== "string" || !uuid.test(body.turnId))) ||
      !providerAvailable(body.provider) ||
      typeof body.model !== "string" || !body.model.trim() || body.model.length > 200 ||
      typeof body.question !== "string" || !body.question.trim() || body.question.length > 32000)
    throw new InvariantError(400, "Invalid chat request.");
  try { validateChatRag(body.rag); } catch { throw new InvariantError(400,"Invalid conversational RAG settings or document selection."); }
  const parameters = readParameterRows(body.parameters);
  if (body.parameters !== undefined && !parameters) throw new InvariantError(400, "Invalid model parameter overrides.");
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([scope.id, body.provider, body.model, body.question, ...(body.rag===undefined?[]:[body.rag]), ...(parameters ? [{parameters}] : [])])).digest("hex");
  return {...body, ...(parameters && {parameters}), turnId: body.turnId ?? randomUUID(), fingerprint};
}

export function createChatCommands(db, store, makeAdapter, compatibility, options) {
  // Shared by all entry points targeting the same chat. Rule edits remain
  // fenced throughout an unrestricted durable command.
  const busy = new Map();
  const foundation = options.week4Execution;

  async function submit(s, body, {interactive = false, requireExecution = false, trace, stream, mobileAccess} = {}) {
    const input = validate(body, s, options.providerAvailable);
    if (input.rag?.enabled && input.rag.retrievalMode !== "lexical")
      input.embeddingAssignment = options.embeddingAssignment?.();
    if (trace) Object.assign(trace, {turnId: input.turnId, stage: "session_initialization"});
    if (options.scheduledTasks?.reserved(input.turnId))
      throw new InvariantError(403, "Turn ID belongs to a scheduled occurrence.");
    const rules = store.active(s);
    if (requireExecution && !input.execute && !rules.length)
      throw new InvariantError(400, "Explicit execution is required.");
    const receipt = proposalReceipt(db, s.id, input.turnId);
    const prior = receipt || store.securityEvent(s, input.turnId);
    if (prior) {
      if (prior.fingerprint !== input.fingerprint) throw new InvariantError(409, "Turn identifier already used.");
      if (prior.action === "blocked")
        throw new InvariantError(422, "Request blocked", rules.find(r => r.id === prior.invariant_id));
      // The outcome is committed with the original run, not recomputed from
      // today's memory. Older receipts retain their original response contract.
      const run = db.prepare("SELECT json_extract(payload,'$.memoryOutcome') AS outcome FROM week3_history_events" +
        " WHERE sessionId=? AND type='run' AND json_extract(payload,'$.id')=? ORDER BY sequence DESC LIMIT 1").get(s.id,input.turnId);
      const memoryOutcome = ["committed","needs_clarification","unchanged"].includes(run?.outcome) ? run.outcome : undefined;
      return {status: "completed", ...(memoryOutcome && {memoryOutcome}), redacted: receipt ? !!receipt.redacted : true};
    }
    const issue = policyIssue(rules);
    if (issue) throw new InvariantError(409, issue);
    if (busy.has(s.key)) throw new InvariantError(409, "A protected turn is already running.");
    if (foundation.service.journal.run(input.turnId))
      throw new InvariantError(409, "Execution already recorded. Check its outcome before repeating this request.");

    busy.set(s.key, {holdsSettings: !rules.length});
    let durable;
    const cancel = () => durable?.ctx.controller.abort();

    try {
      const configurationProblem = input.parameters?.length && await options.parameterProblem?.(input.provider, input.model, input.parameters);
      if (configurationProblem) throw new InvariantError(422, configurationProblem);
      stream?.signal.throwIfAborted();
      durable = foundation.begin(s.id, input, interactive);
      if (stream) {
        durable.ctx.stream = stream;
        stream.signal.addEventListener("abort",cancel,{once:true});
        if (stream.signal.aborted) cancel();
        stream.start(input.turnId,s.id);
        void stream.publish({type:"stage",stage:"context"});
      }
      durable.ctx.turnDiagnostics = {};
      durable.ctx.usageMeters = new Map();
      durable.ctx.discloseDiagnostics = value => discloseDiagnostics(value, rules);
      durable.ctx.privatePayloads = rules.length > 0;
      // Protected turns never enter the separate profile-instruction workflow.
      const refs = {sessionId: s.id, runId: input.turnId, messageId: "user-" + input.turnId};
      let prepared;
      if (!rules.length && !mobileAccess) {
        const profile = resolveSessionPersonalization(db, s.id);
        if (!profile.ok) throw new InvariantError(503, "The chat profile could not be loaded.");
        if (profile.data.profileId !== "general") prepared = options.turnContexts.create(refs);
      }
      const perform = () => executeChatTurn(db, store, s, rules, input, makeAdapter, compatibility, mobileAccess ? {...options,mobileAccess} : options, trace, durable);
      const result = await durable.within(perform);
      stream?.signal.removeEventListener("abort",cancel);
      // The answer is already committed. A detector failure must not invalidate
      // it or cause completed tool calls to be repeated.
      if (prepared?.ok) {
        try {
          result.instructionOutcome = await durable.within(() => options.processInstructionTurn({...refs, turnToken: prepared.token}));
        } catch {
          result.instructionOutcome = {status: "persistence_failure"};
        }
      } else if (prepared && prepared.error !== "duplicate") {
        result.instructionOutcome = {status: "invalid_token"};
      }
      return result;
    } catch (error) {
      if (durable && foundation.service.journal.run(input.turnId)?.owner === foundation.service.journal.owner) {
        const ctx = durable.ctx;
        const answer = ctx.controller.signal.aborted ? "cancelled" : ctx.failure?.code === "refusal" ? "refused" : "failed";
        const failure = answer === "cancelled" ? "cancelled" : trace?.stage === "commit" ? "persistence" : "execution_error";
        foundation.service.journal.transaction(() => {
          persistFailedUsage(db, store, s, ctx.usageMeters, input.turnId, rules);
          foundation.service.finish(ctx, answer, failure);
        });
        if (trace && Object.keys(ctx.turnDiagnostics).length) trace.diagnostics = discloseDiagnostics(ctx.turnDiagnostics, rules);
      }
      throw error;
    } finally {
      stream?.signal.removeEventListener("abort",cancel);
      if (durable) foundation.service.release(durable.ctx);
      busy.delete(s.key);
    }
  }

  return {
    holdsSettings: key => busy.get(key)?.holdsSettings === true,
    submit: (scope, body, caller) => foundation.service.track(submit(scope, body, caller)),
    // Trusted in-process caller. No HTTP shortcut, interactive consent flag,
    // or caller-supplied scope. Attached-only interactive grants stay unavailable.
    async executeWeek4Turn(sessionId, command) {
      if (typeof sessionId !== "string" || typeof command?.turnId !== "string" || !uuid.test(command.turnId))
        throw new InvariantError(400, "A session and stable turn ID are required.");
      const scope = store.scope(true, sessionId);
      if (!scope) throw new InvariantError(404, "Chat session not found.");
      return foundation.service.track(submit(scope, command, {trace: {}}));
    },
  };
}
