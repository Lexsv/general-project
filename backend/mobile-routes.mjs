import { redactDiagnosticText } from "../shared/normalized-failure.ts";
import { randomUUID } from "node:crypto";
import { input, candidates } from "./access.mjs";
import { providerExecutionEvents } from "./execution-stream.mjs";
import { savedPlaygroundRequest } from "../shared/playground-request.ts";
import { isCredentialProvider } from "../shared/active-providers.ts";
import { defaultProviderRequestTimeoutMs } from "../shared/provider-contract.ts";
import {
  ollamaOptions,
  ollamaResponseFailure,
} from "../shared/ollama-protocol.ts";
import {
  parseOpenAIResponses,
  parseOpenAIChatCompletions,
} from "../shared/manager-llm-adapter.ts";

// Only saved questions with a matching historical expert are shared. Current
// workspace membership or an agent ID alone cannot authorize older content.
function playgroundPage(db, agent, before) {
  const exact = JSON.stringify(agent);
  const safe = (text) => redactDiagnosticText(text, "");
  const rows = db
    .prepare(
      `SELECT r.rowid AS cursor, e.name, r.document
    FROM experiment_runs r JOIN experiments e ON e.id=r.experiment_id
    WHERE r.rowid < ? AND json_extract(r.document,'$.busy')=0
      AND json_type(r.document,'$.snapshot.routing') IS NULL
      AND EXISTS (SELECT 1 FROM json_each(r.document,'$.snapshot.experts') WHERE value=?)
      AND EXISTS (SELECT 1 FROM json_each(r.document,'$.results')
                  WHERE json_extract(value,'$.expert')=?)
    ORDER BY r.rowid DESC LIMIT 11`,
    )
    .iterate(before, exact, exact);
  const items = [];
  let next = null;
  for (const row of rows) {
    if (items.length === 10) {
      next = items.at(-1).cursor;
      break;
    }
    const { snapshot, results, started } = JSON.parse(row.document);
    const result = results.find((r) => JSON.stringify(r.expert) === exact);
    if (!result || !snapshot.experts.some((e) => JSON.stringify(e) === exact))
      continue;
    const last = result.attempts.at(-1);
    const answer = last?.status === "succeeded" && !last.route ? last.text : "";
    items.push({
      cursor: row.cursor,
      experiment: safe(row.name),
      started,
      question: safe(snapshot.question),
      answer: safe(answer),
    });
  }
  return {
    configuration: {
      model: safe(agent.model),
      provider: safe(agent.provider ?? ""),
      maxTokens: agent.maxTokens,
    },
    items,
    next,
  };
}

// The paired owner shares the desktop workspace across devices.
// No desktop session, journal, permission, diagnostic or workspace DTO crosses this boundary.
export function mobileRoutes(
  db,
  commands,
  store,
  assignments,
  policy,
  transport,
  access,
) {
  db.exec(`CREATE TABLE IF NOT EXISTS mobile_chats (
    id TEXT PRIMARY KEY REFERENCES week3_sessions(id) ON DELETE CASCADE, through_sequence INTEGER NOT NULL DEFAULT 0
  )`);
  // Keep legacy mobile ownership rows for provenance. They no longer control visibility.
  const chats = db.prepare(
    "SELECT id,title FROM week3_sessions ORDER BY createdAt DESC,rowid DESC",
  );
  const session = db.prepare(
    "SELECT profile_id FROM week3_sessions WHERE id=?",
  );
  const revision = db.prepare(
    "SELECT coalesce(max(sequence),0) AS n FROM week3_history_events WHERE sessionId=?",
  );
  const changed = db.prepare(`SELECT 1 FROM week3_history_events
    WHERE sessionId=? AND sequence>? AND type IN ('message','tool-call','tool-result')
    AND (type!='message' OR json_extract(payload,'$.runId') IS NOT ?) LIMIT 1`);
  const history =
    db.prepare(`SELECT id,type,sequence,payload FROM week3_history_events
    WHERE sessionId=? AND type='message'
    AND (coalesce(json_extract(payload,'$.blocked'),0)=0 OR id GLOB 'mobile-blocked:*')
    ORDER BY sequence`);
  function messages(id) {
    const view = store.historyView(store.scope(true, id));
    return history.all(id).flatMap((row) => {
      const { role, text } = view({
        ...row,
        sessionId: id,
        payload: JSON.parse(row.payload),
      }).payload;
      return ["user", "assistant"].includes(role) && typeof text === "string"
        ? [{ role, text }]
        : [];
    });
  }
  return async (client, req, path, reply, openStream) => {
    const denied = () => reply(403, { error: "Access denied." });
    const current = () => {
      const grant = access.current(req);
      return grant?.role === "MOBILE" && grant.digest === client.digest
        ? grant
        : undefined;
    };
    const allowed = (grant = client) =>
      candidates(db).filter((c) => grant.approvals.includes(c.approval));
    const chat = path.match(/^\/api\/mobile\/chats\/([a-f0-9-]{36})$/)?.[1];
    const shared = () => chat && session.get(chat);
    if (req.method === "GET") {
      if (path === "/api/mobile")
        return reply(200, {
          chats: chats.all(),
          agents: allowed().map(({ agent }) => ({
            id: agent.id,
            name: agent.name,
          })),
        });
      if (path === "/api/mobile/playground") {
        const params = new URL(req.url, "http://localhost").searchParams;
        const choice = allowed().find(
          (c) => c.agent.id === params.get("agentId"),
        );
        if (!choice) return denied();
        const before = Number(params.get("before") ?? Number.MAX_SAFE_INTEGER);
        if (!Number.isSafeInteger(before) || before < 1)
          return reply(400, { error: "Invalid history cursor." });
        return reply(200, playgroundPage(db, choice.agent, before));
      }
      if (shared()) return reply(200, { messages: messages(chat) });
      return denied();
    }
    const experiment = path === "/api/mobile/playground";
    const create = path === "/api/mobile/chats";
    if (
      req.method !== "POST" ||
      !req.headers.origin ||
      (!experiment && !create && !shared())
    )
      return denied();
    let body;
    try {
      body = await input(req);
    } catch {
      return reply(400, { error: "Invalid input." });
    }
    if (!current()) return denied();
    if (create) {
      if (
        Object.keys(body).join() !== "title" ||
        typeof body.title !== "string" ||
        !body.title.trim() ||
        body.title.length > 100
      )
        return denied();
      const id = randomUUID(),
        title = body.title.trim();
      db.exec("SAVEPOINT mobile_create");
      try {
        db.prepare(
          "INSERT INTO week3_sessions(id,title,createdAt,profile_id) VALUES (?,?,?,'general')",
        ).run(id, title, Date.now());
        db.prepare("INSERT INTO mobile_chats(id) VALUES (?)").run(id);
        db.exec("RELEASE mobile_create");
      } catch (error) {
        db.exec("ROLLBACK TO mobile_create; RELEASE mobile_create");
        throw error;
      }
      return reply(201, { id, title });
    }
    const { question, agentId } = body;
    if (
      typeof question !== "string" ||
      !question.trim() ||
      question.length > 8000 ||
      Object.keys(body).some(
        (k) => k !== "question" && !(experiment && k === "agentId"),
      )
    )
      return denied();
    const choice = experiment && allowed().find((c) => c.agent.id === agentId);
    if (experiment && !choice) return denied();
    const turnId = randomUUID();
    const profile = shared()?.profile_id;
    const start = chat && revision.get(chat).n;
    const approved = () => {
      const grant = current();
      return (
        !!grant &&
        (experiment
          ? allowed(grant).some((c) => c.approval === choice.approval)
          : !!profile &&
            shared()?.profile_id === profile &&
            !changed.get(chat, start, turnId))
      );
    };
    if (!approved()) return denied();
    const stream = openStream(approved);
    try {
      if (!experiment) {
        const {
          providerId: provider,
          modelId: model,
          parameters,
        } = assignments().managerChat;
        await commands.submit(
          store.scope(true, chat),
          { question, turnId, provider, model, parameters, execute: true },
          {
            stream,
            interactive: true,
            mobileAccess: approved,
          },
        );
        if (!approved()) throw Error();
        return reply(200, { messages: messages(chat) });
      }
      const { agent } = choice;
      const { provider, model, rolePrompt } = agent;
      stream.start(turnId);
      const signal = AbortSignal.any([
        stream.signal,
        AbortSignal.timeout(defaultProviderRequestTimeoutMs),
      ]);
      if (!policy.registry.modelOptionsFor(provider).includes(model))
        await policy.discover(provider);
      const adapter = policy.registry.get(provider);
      if (
        !adapter ||
        !policy.registry.modelOptionsFor(provider).includes(model) ||
        adapter.validate?.(agent)
      )
        throw Error();
      const request = isCredentialProvider(provider)
        ? savedPlaygroundRequest(provider, agent, rolePrompt, question)
        : {
            model,
            messages: [
              { role: "system", content: rolePrompt },
              { role: "user", content: question },
            ],
            stream: false,
            ...ollamaOptions(agent, adapter.ollamaModel(model)),
          };
      const result = await transport(
        provider,
        request,
        approved,
        signal,
        (dispatch) => {
          if (!approved()) throw Error();
          return dispatch();
        },
        undefined,
        providerExecutionEvents(stream, provider, true),
      );
      const data = result.body;
      if (!approved() || result.status !== 200) throw Error();
      let answer;
      if (provider === "ollama") {
        if (ollamaResponseFailure(data) || data.message.tool_calls?.length)
          throw Error();
        answer = data.message.content;
      } else {
        if (
          provider === "openai"
            ? data.status !== "completed"
            : data.choices?.[0]?.finish_reason !== "stop"
        )
          throw Error();
        const parsed =
          provider === "openai"
            ? parseOpenAIResponses(data)
            : parseOpenAIChatCompletions(data);
        if (parsed.toolCalls?.length) throw Error();
        answer = parsed.text;
      }
      if (typeof answer !== "string" || !answer.trim()) throw Error();
      return reply(200, { answer });
    } catch {
      return reply(502, { error: "Unable to complete request." });
    }
  };
}
