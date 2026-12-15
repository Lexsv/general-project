import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSessionServer } from "../backend/sessions.mjs";
import { accessStore, candidates } from "../backend/access.mjs";
import { createExperimentRepository } from "../backend/experiment-repository.mjs";
import { workspace } from "../backend/fixtures/experiment.mjs";

export async function fixture() {
  const folder = mkdtempSync(join(tmpdir(), "gp-access-"));
  const path = join(folder, "app.sqlite");
  const synthetic = randomUUID();
  const calls = [];
  const config = { failure: false, tools: false, echo: false };
  const options = {
    credentialStore: { status: async () => true, read: async () => synthetic },
    catalogFetch: async () => {
      throw Error("Offline fixture");
    },
    ollamaFetch: async () => {
      throw Error("Offline fixture");
    },
    fetcher: async (url, options) => {
      const request = JSON.parse(options.body);
      if (
        url !== "https://api.openai.com/v1/responses" ||
        options.headers.Authorization !== "Bearer " + synthetic
      )
        throw Error();
      calls.push(request);
      if (config.failure)
        return Response.json(
          { error: { message: synthetic } },
          { status: 401 },
        );
      const memory = request.text?.format?.name === "memory_proposal_v1";
      const text = memory
        ? JSON.stringify({ version: 1, facts: [], topic: { kind: "dialogue" } })
        : config.echo
          ? "Answer " + synthetic
          : request.instructions?.includes("Answer precisely.")
            ? "**15 minutes**\n\nStart with a five-minute warm-up, then walk briskly for ten minutes."
            : "**A good first step**\n\nTry a short walk today. Pick a time you can repeat tomorrow.";
      const result = {
        status: "completed",
        model: request.model,
        text: request.text,
        output:
          config.tools && !memory
            ? [
                {
                  type: "function_call",
                  call_id: "fake",
                  name: "reveal_key",
                  arguments: JSON.stringify({ value: synthetic }),
                },
              ]
            : [{ type: "message", content: [{ type: "output_text", text }] }],
        usage: { input_tokens: 20, output_tokens: 12 },
      };
      if (!request.stream) return Response.json(result);
      if (!memory && config.stream) return config.stream(options.signal);
      const events = [text.slice(0, 15), text.slice(15)].map((delta) => ({
        type: "response.output_text.delta",
        delta,
      }));
      events.push({ type: "response.completed", response: result });
      return new Response(
        events.map((e) => "data: " + JSON.stringify(e) + "\n\n").join(""),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    },
  };
  let server = createSessionServer(path, options);
  const db = new DatabaseSync(path);
  const w = workspace();
  w.experts = [
    {
      ...w.experts[0],
      name: "Fitness coach",
      provider: "openai",
      model: "gpt-5.6-terra",
      parameters: [],
    },
    { ...w.experts[0], id: "unapproved", name: "Hidden expert" },
  ];
  createExperimentRepository(db).ensureDefault(w);
  const store = accessStore(db, false);
  const issue = (role) => store.issue(role, [candidates(db)[0].approval]);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    get origin() {
      return "http://127.0.0.1:" + server.address().port;
    },
    db,
    issue,
    synthetic,
    calls,
    config,
    async restart() {
      await new Promise((resolve) => server.close(resolve));
      server = createSessionServer(path, options);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
    },
    async close() {
      db.close();
      await new Promise((resolve) => server.close(resolve));
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
