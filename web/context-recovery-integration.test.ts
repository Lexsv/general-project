import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createSessionServer } from "../tests/admin-server.mjs";
import { ManagerAgent, type ManagerLlmAdapter } from "../shared/manager-agent";
import {
  estimateManagerRequest,
  createManagerLlmAdapter,
  ManagerProviderError,
} from "../shared/manager-llm-adapter";
import { createBuiltInToolRegistry } from "../shared/tool-runtime";
import { emptySession } from "../shared/week3-session-api";
import { restoreHistory, type HistoryEvent } from "../shared/conversation-history";
import { ProviderRegistry } from "../shared/provider-registry";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { SessionStatsContent } from "./session-stats-panel";
import { aggregateSessionStats, sessionContextReduction } from "./session-stats";
import { historicalContext } from "../shared/context-compaction";
import { buildConversationTimeline } from "./knowledge-chat-workspace";

it("migrates existing metering history without loss, persists summaries and restores context after a backend restart", async () => {
  const folder = await mkdtemp(join(tmpdir(), "d7-context-"));
  const database = join(folder, "sessions.sqlite");
  const db = new DatabaseSync(database);
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT NOT NULL, createdAt INTEGER NOT NULL);
    CREATE TABLE history_events (id TEXT PRIMARY KEY, sessionId TEXT NOT NULL REFERENCES sessions(id), sequence INTEGER NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('message','run','tool-call','tool-result','metering')), payload TEXT NOT NULL CHECK(json_valid(payload)), UNIQUE(sessionId,sequence));
    INSERT INTO sessions VALUES ('legacy', 'Existing session', 1);`);
  const legacyMeter = {
    id: "legacy-meter",
    sessionId: "legacy",
    runId: "legacy-run",
    provider: "openai",
    model: "gpt-4o-mini",
    library: "js-tiktoken",
    startedAt: 1,
    endedAt: 2,
    status: "completed",
    actualInputTokens: 4,
    actualOutputTokens: 2,
    actualTotalTokens: 6,
  };
  db.prepare("INSERT INTO history_events VALUES (?, ?, ?, ?, ?)").run(
    "legacy-event",
    "legacy",
    1,
    "metering",
    JSON.stringify(legacyMeter),
  );
  db.close();
  let server: ReturnType<typeof createSessionServer> | undefined;
  const start = async () => {
    server = createSessionServer(database, {
      credentialStore: {
        status: async () => false,
        read: async () => {
          throw new Error("No key");
        },
        save: async () => {},
        forget: async () => {},
      },
    });
    await new Promise<void>((resolve) =>
      server!.listen(0, "127.0.0.1", resolve),
    );
    const address = server!.address();
    if (!address || typeof address === "string") throw new Error("No port");
    return `http://127.0.0.1:${address.port}`;
  };
  const stop = () =>
    new Promise<void>((resolve, reject) =>
      server!.close((error) => (error ? reject(error) : resolve())),
    );
  try {
    let base = await start();
    const request = async (path: string, method = "GET", value?: unknown) => {
      const response = await fetch(base + "/api/week3/sessions" + path, {
        method,
        headers: { Origin: base, "Content-Type": "application/json" },
        ...(value === undefined ? {} : { body: JSON.stringify(value) }),
      });
      const data = await response.json();
      expect(response.ok, JSON.stringify(data)).toBe(true);
      return data;
    };
    const preserved = new DatabaseSync(database, {readOnly:true});
    const legacy = preserved.prepare("SELECT payload FROM history_events WHERE id='legacy-event'").get();
    expect(JSON.parse(String(legacy?.payload))).toEqual(legacyMeter);
    preserved.close();
    const session = await request("", "POST");
    const second = await request("", "POST");
    const state = emptySession(session);
    const registry = createBuiltInToolRegistry();
    const execute = vi.spyOn(registry, "executeById");
    const onEvent = async (event: HistoryEvent) => {
      await request("/" + session.id + "/events", "POST", event);
    };
    let calls = 0;
    const prior: ManagerLlmAdapter = {
      complete: async () =>
        ++calls === 1
          ? {
              toolCalls: [
                {
                  id: "conversion",
                  toolId: "builtin.currency_converter",
                  arguments: {
                    amount: 100,
                    fromCurrency: "CAD",
                    toCurrency: "JPY",
                    exchangeRate: 112.34567,
                  },
                },
              ],
            }
          : { text: "Completed explanation. ".repeat(calls < 5 ? 150 : 1) },
    };
    for (let i = 0; i < 5; i++)
      expect(
        (
          await new ManagerAgent(prior, registry).run({
            state,
            userText: i < 3 ? "Conversion question. ".repeat(80) : "Recent conversion question.",
            onEvent,
          })
        ).error,
      ).toBeUndefined();
    const originals = await request("/" + session.id + "/events");
    const providers = new ProviderRegistry();
    await request("/" + session.id, "PATCH", { requestTokenLimit: 1000 });
    await request("/" + second.id, "PATCH", { requestTokenLimit: 0 });
    const estimate = (messages: Parameters<typeof estimateManagerRequest>[0]["messages"], tools: Parameters<typeof estimateManagerRequest>[0]["tools"] = registry.listBuiltIn().filter(t => t.executable)) =>
      estimateManagerRequest({ providerId: "openai", model: "gpt-4o-mini", registry: providers, requestTokenLimit: 1000, messages, tools });
    let sentTokens: number | undefined;
    let fullSentTokens: number | undefined;
    const adapter: ManagerLlmAdapter = {
      context: {
        assess: async (messages, tools) => {
          const result = await estimate(messages, tools);
          return { tokens: result.estimatedInputTokens, limit: result.inputBudget, target: result.requestTokenLimit };
        },
        summarize: async () => "A CAD to JPY conversion was completed.",
      },
      complete: async ({ messages, tools, onMeter }) => {
        sentTokens = (await estimate(messages, tools)).estimatedInputTokens;
        fullSentTokens = (await estimate([
          ...historicalContext({ ...state, contextEvents: [] }, state.runs.at(-1)!.id),
          messages.at(-1)!,
        ], tools)).estimatedInputTokens;
        expect(JSON.stringify(messages)).not.toContain("Saved conversation summary");
        await onMeter?.({ id: crypto.randomUUID(), provider: 'openai', model: 'gpt-4o-mini', library: 'js-tiktoken', status: 'completed', startedAt: Date.now(), estimatedInputTokens: sentTokens });
        return { text: "Ready to continue." };
      },
    };
    const result = await new ManagerAgent(adapter, registry).run({
      state,
      userText: "Continue with the saved conversion",
      onEvent,
    });
    expect(result.error).toBeUndefined();
    expect(sentTokens).toBeLessThanOrEqual(1000);
    expect(fullSentTokens).toBeGreaterThan(sentTokens!);
    expect(state.contextEvents ?? []).toEqual([]);
    const panel = (value: typeof state) => renderToStaticMarkup(createElement(SessionStatsContent, { stats: aggregateSessionStats(value), contextPending: true }));
    expect(panel(state)).toContain(`≈${sentTokens}`);
    const saved = await request("/" + session.id + "/events");
    expect(saved.slice(0, originals.length)).toEqual(originals);
    await stop();
    base = await start();
    const reopened = new DatabaseSync(database, {readOnly:true});
    expect(JSON.parse(String(reopened.prepare("SELECT payload FROM history_events WHERE id='legacy-event'").get()?.payload))).toEqual(legacyMeter);
    reopened.close();
    expect(
      (await request("")).some((s: { id: string }) => s.id === "legacy"),
    ).toBe(false);
    const settings = await request("");
    expect(settings.find((s: { id: string }) => s.id === session.id).requestTokenLimit).toBe(1000);
    expect(settings.find((s: { id: string }) => s.id === second.id).requestTokenLimit).toBe(0);
    const restoredEvents = await request("/" + session.id + "/events");
    const restored = restoreHistory(emptySession(session), restoredEvents);
    expect(restored.contextEvents).toEqual(state.contextEvents ?? []);
    expect(panel(restored)).toContain(`≈${sentTokens}`);expect(panel(restored)).not.toContain('Reduction');
    expect(restored.toolExecutions.some(tool => JSON.stringify(tool.output).includes("11234.567"))).toBe(true);
    expect(await request("/" + second.id + "/events")).toEqual([]);
    const followup: ManagerLlmAdapter = {
      complete: async ({ messages }) => {
        expect(JSON.stringify(messages)).toContain("11234.567");
        expect(JSON.stringify(messages)).toContain("JPY");
        return { text: "10% tax uses the saved JPY amount." };
      },
    };
    await new ManagerAgent(followup, registry).run({
      state: restored,
      userText: "Add 10% tax to the first conversion",
      onEvent,
    });
    expect(execute).toHaveBeenCalledTimes(1);
    // Boundaries are session scoped; a foreign event cannot become a summary anchor.
    const foreignRun = {
      id: "foreign-run",
      conversationId: second.id,
      agentId: "manager-agent",
      status: "running",
      startedAt: 1,
      messageIds: [],
      toolExecutionIds: [],
    };
    await request("/" + second.id + "/events", "POST", {
      id: "foreign-event",
      sessionId: second.id,
      type: "run",
      payload: foreignRun,
    });
    const invalid = await fetch(
      base + "/api/week3/sessions/" + second.id + "/events",
      {
        method: "POST",
        headers: { Origin: base, "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "foreign-summary",
          sessionId: second.id,
          type: "context",
          payload: { id: "foreign-context", runId: "foreign-run", createdAt: 1, phase: "completed", summary: "Legacy summary", coveredEventId: originals.at(-1)!.id, coveredRunIds: [state.runs[0].id] },
        }),
      },
    );
    expect(invalid.status).toBe(400);
  } finally {
    if (server?.listening) await stop();
    await rm(folder, { recursive: true, force: true });
  }
});

it.each([false, true])(
  "preserves sanitized structured overflow errors through direct and saved-key paths (%s)",
  async (saved) => {
    const folder = await mkdtemp(join(tmpdir(), "d7-overflow-"));
    const fake = "placeholder-fake-key";
    const store = {
      status: vi.fn(async () => true),
      read: vi.fn(async () => fake),
      save: vi.fn(async () => {}),
      forget: vi.fn(async () => {}),
    };
    let status = 400;
    let code = "context_length_exceeded";
    let message = `Maximum context length exceeded; do not expose ${fake}`;
    const upstream = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ error: { code, message } }), { status }),
    );
    const server = createSessionServer(join(folder, "sessions.sqlite"), {
      credentialStore: store,
      fetcher: upstream,
    });
    try {
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No port");
      const base = `http://127.0.0.1:${address.port}`;
      const responses: string[] = [];
      const fetcher: typeof fetch = async (url, init) => {
        const response = String(url).startsWith("/api/")
          ? await fetch(base + url, {
              ...init,
              headers: { ...init?.headers, Origin: base },
            })
          : await upstream(url, init);
        responses.push(await response.clone().text());
        return response;
      };
      const registry = new ProviderRegistry();

      registry.register({
        id: "opencode-console",
        catalog: () => ["gpt-4o-mini"],
        capabilities: () => undefined,
        limits: () => ({ contextWindow: 50000, maxOutputTokens: 4096 }),
        validate: () => undefined,
        execute: vi.fn(),
      });
      const adapter = createManagerLlmAdapter({
        requestTokenLimit: 0,
        providerId: "opencode-console",
        model: "gpt-4o-mini",
        apiKey: saved ? "" : fake,
        useSavedKey: saved,
        registry,
        fetcher,
      });
      let caught: unknown;
      try {
        await adapter.complete({
          messages: [{ role: "user", content: "Fake conversation" }],
          tools: [],
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ManagerProviderError);
      expect((caught as ManagerProviderError).metadata).toEqual({
        kind: "context-overflow",
        status: 400,
        code: "context_length_exceeded",
      });
      expect(String(caught)).not.toContain(fake);
      if (saved) expect(responses[0]).not.toContain(fake);
      const outgoing = JSON.parse(upstream.mock.calls[0][1]!.body as string);
      expect(outgoing).toMatchObject({
        tool_choice: "none",
        tools: [],
      });
      for (const next of [401, 403, 429, 500]) {
        status = next;
        await expect(
          adapter.complete({
            messages: [{ role: "user", content: "Fake" }],
            tools: [],
          }),
        ).rejects.toMatchObject({
          metadata: {
            kind: [401, 403].includes(next)
              ? "authentication"
              : next === 429
                ? "rate-limit"
                : "request",
            status: next,
          },
        });
      }
      status = 400;
      code = "invalid_schema";
      // An unrelated 400 must stay a request error.
      message = `Invalid tool schema ${fake}`;
      await expect(
        adapter.complete({ messages: [], tools: [] }),
      ).rejects.toMatchObject({ metadata: { kind: "request" } });
      // Exercise the complete Manager -> adapter -> saved-key route -> recovery path.
      const session = await (
        await fetch(base + "/api/week3/sessions", { method: "POST" })
      ).json();
      const state = emptySession(session);
      const onEvent = async (event: HistoryEvent) => {
        const response = await fetch(
          base + "/api/week3/sessions/" + session.id + "/events",
          {
            method: "POST",
            headers: { Origin: base, "Content-Type": "application/json" },
            body: JSON.stringify(event),
          },
        );
        expect(response.ok).toBe(true);
      };
      const tools = createBuiltInToolRegistry();
      const execute = vi.spyOn(tools, "executeById");
      const prior = new ManagerAgent(
        {
          complete: async () => ({
            text: "Previously completed discussion. ".repeat(100),
          }),
        },
        tools,
      );
      for (let i = 0; i < 4; i++)
        await prior.run({
          state,
          userText: "Earlier question. ".repeat(40),
          onEvent,
        });
      let attempts = 0;
      upstream.mockImplementation(async (_url, init) => {
        const payload = JSON.parse(init!.body as string);
        for (const field of ["max_output_tokens", "max_completion_tokens", "max_tokens"]) expect(payload).not.toHaveProperty(field);
        if (payload.tool_choice === "none")
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: { content: "A summary of the previous discussion." },
                },
              ],
              usage: {
                prompt_tokens: 100,
                completion_tokens: 10,
                total_tokens: 110,
              },
            }),
          );
        attempts++;
        if (attempts === 1)
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    tool_calls: [
                      {
                        id: "live-tax-call",
                        function: {
                          name: "builtin_tax_calculator",
                          arguments: JSON.stringify({
                            amount: 100,
                            taxRate: 10,
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          );
        if (attempts === 2)
          return new Response(
            JSON.stringify({
              error: { code: "context_length_exceeded", message: fake },
            }),
            { status: 400 },
          );
        expect(payload.messages.at(-1)).toMatchObject({
          role: "tool",
          tool_call_id: "live-tax-call",
        });
        expect(JSON.stringify(payload.messages)).toContain("110");
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "The total is 110." } }],
          }),
        );
      });
      const recovered = await new ManagerAgent(adapter, tools).run({
        state,
        userText: "Calculate 10% tax on 100.",
        onEvent,
      });
      expect(recovered.error).toBeUndefined();
      expect(attempts).toBe(3);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(state.contextEvents!.map((event) => event.phase)).toEqual([
        "overflow",
        "retrying",
      ]);
      expect(
        state.requestMeters!.filter((meter) => meter.status === "failed"),
      ).toHaveLength(1);
      const history: HistoryEvent[] = await (
        await fetch(base + "/api/week3/sessions/" + session.id + "/events")
      ).json();
      expect(
        history.filter((event) => event.type === "tool-call"),
      ).toHaveLength(1);
      expect(
        history.filter((event) => event.type === "tool-result"),
      ).toHaveLength(1);
      expect(
        history.filter(
          (event) =>
            event.type === "message" &&
            event.payload.text === "Calculate 10% tax on 100.",
        ),
      ).toHaveLength(1);
      expect(JSON.stringify(history)).not.toContain(fake);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(folder, { recursive: true, force: true });
    }
  },
);
