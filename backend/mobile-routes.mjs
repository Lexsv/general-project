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

// A single owner shares mobile-created General conversations across paired devices.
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
  // A desktop continuation may use privileged tools. Never replay it on mobile.
  const chats =
    db.prepare(`SELECT s.id,s.title FROM mobile_chats m JOIN week3_sessions s ON s.id=m.id
    WHERE s.profile_id='general' AND NOT EXISTS (
      SELECT 1 FROM week3_history_events e WHERE e.sessionId=s.id AND e.sequence>m.through_sequence
      AND e.type IN ('message','tool-call','tool-result') AND json_extract(e.payload,'$.blocked') IS NOT 1
    ) ORDER BY s.createdAt DESC`);
  const history =
    db.prepare(`SELECT type,sequence,payload FROM week3_history_events
    WHERE sessionId=? AND type='message' ORDER BY sequence`);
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
    const current = () => access.current(req)?.digest === client.digest;
    const allowed = () =>
      candidates(db).filter((c) => client.approvals.includes(c.approval));
    const chat = path.match(/^\/api\/mobile\/chats\/([a-f0-9-]{36})$/)?.[1];
    const owns = () => chat && chats.all().some((row) => row.id === chat);
    if (req.method === "GET") {
      if (path === "/api/mobile")
        return reply(200, {
          chats: chats.all(),
          agents: allowed().map(({ agent }) => ({
            id: agent.id,
            name: agent.name,
          })),
        });
      if (owns()) return reply(200, { messages: messages(chat) });
      return denied();
    }
    const experiment = path === "/api/mobile/playground";
    const create = path === "/api/mobile/chats";
    if (
      req.method !== "POST" ||
      !req.headers.origin ||
      (!experiment && !create && !owns())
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
    const stream = openStream();
    const turnId = randomUUID();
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
            mobileAccess: () => current() && owns(),
          },
        );
        if (!current() || !owns()) throw Error();
        return reply(200, { messages: messages(chat) });
      }
      const { agent } = choice;
      const { provider, model, rolePrompt } = agent;
      const approved = () =>
        current() && allowed().some((c) => c.approval === choice.approval);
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
