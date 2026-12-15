import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  aiConfigurationRoute,
  aiSystemDefaults,
} from "../shared/ai-configuration-contract.ts";
import { aiAssignmentProblem } from "../shared/ai-configuration-capabilities.ts";
import { createProviderRegistry } from "../shared/provider-registry.ts";
import { createAiConfigurationRepository } from "./ai-configuration-repository.mjs";
import { createServerInstructionDetector } from "./instruction-detector-config.ts";
import { createSessionServer } from "../tests/admin-server.mjs";
import { createWorkerAiValidator } from "./worker-ai-validator.ts";

const updated = {
  ...aiSystemDefaults,
  architect: { providerId: "openai", modelId: "gpt-5.6-luna" },
};

test("initialization is additive and drafts survive reopening without changing active assignments", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE existing(value TEXT); INSERT INTO existing VALUES('keep')",
  );
  const initialAssignments = {
    ...aiSystemDefaults,
    workerValidator: {
      providerId: "ollama",
      modelId: "installed-worker:latest",
    },
  };
  const repo = createAiConfigurationRepository(db, {
    defaults: aiSystemDefaults,
    initialAssignments,
  });
  const initial = repo.get();
  assert.deepEqual(initial.assignments, initialAssignments);
  assert.equal(initial.activeRevision, 1);
  const draft = repo.saveDraft(updated, initial.revision);
  assert.deepEqual(draft.assignments, initialAssignments);
  assert.equal(draft.activeRevision, initial.activeRevision);
  assert.deepEqual(draft.draft, { baseRevision: 1, assignments: updated });
  const reopened = createAiConfigurationRepository(db, {
    defaults: aiSystemDefaults,
  });
  assert.deepEqual(reopened.get(), draft);
  assert.throws(() => reopened.apply(updated, initial.revision), {
    status: 409,
  });
  assert.throws(() => reopened.restore(initial.revision), { status: 409 });

  const applied = reopened.apply(updated, draft.revision);
  assert.deepEqual(applied.assignments, updated);
  assert.equal(applied.draft, null);
  assert.equal(applied.activeRevision, applied.revision);
  assert.deepEqual(initial.assignments, initialAssignments);
  const restored = reopened.restore(applied.revision);
  assert.deepEqual(restored.assignments, aiSystemDefaults);
  assert.equal(restored.draft, null);
  assert.deepEqual(
    createAiConfigurationRepository(db, {
      defaults: aiSystemDefaults,
      initialAssignments,
    }).get(),
    restored,
  );
  assert.equal(db.prepare("SELECT value FROM existing").get().value, "keep");
});

test("the current provider registry distinguishes local completion, tools, and embedding execution", async () => {
  const registry = createProviderRegistry(
    undefined,
    {},
    {
      ollamaDiscover: async () => [
        {
          id: "fixture:latest",
          name: "fixture:latest",
          local: true,
          completion: true,
          embedding: true,
          tools: false,
          thinking: [],
          contextWindow: 8192,
          maxContextWindow: 8192,
          maxOutputTokens: 4096,
        },
      ],
    },
  );
  await registry.get("ollama").discover();
  const local = { providerId: "ollama", modelId: "fixture:latest" };
  assert.equal(aiAssignmentProblem(registry, "architect", local), undefined);
  assert.match(
    aiAssignmentProblem(registry, "managerChat", local),
    /tool support/,
  );
  assert.match(
    aiAssignmentProblem(registry, "embeddings", local),
    /embedding execution/,
  );
  assert.equal(
    aiAssignmentProblem(registry, "embeddings", aiSystemDefaults.embeddings),
    undefined,
  );
  assert.match(
    aiAssignmentProblem(registry, "architect", {
      providerId: "openai",
      modelId: "unlisted-model",
    }),
    /completion capability/,
  );
});

test("the mounted HTTP API guards revisions, rejects invalid payloads, and performs zero inference", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "d27-ai-configuration-"));
  const outbound = t.mock.fn(async () => {
    throw new Error("Unexpected outbound request");
  });
  const readCredential = t.mock.fn(async () => {
    throw new Error("Unexpected credential access");
  });
  const catalogFetch = t.mock.fn(async (url, options) => {
    assert.equal(url, "https://opencode.ai/inference/v1/models");
    assert.equal(options.method ?? "GET", "GET");
    const models = [
      { id: "glm-5.3" },
      { id: "glm-5.3-flash", context: 1024 },
      { id: "kimi-k3", context: 2048 },
      { id: "deepseek-v4.1-flash", context: 4096 },
      { id: "minimax-m3", context: 5119 },
      { id: "mistral-large-4", context: 5120 },
      { id: "kimi-k2.7-code", context: 5121 },
      { id: "deepseek-v4-pro", context: 32768 },
    ];
    return Response.json({
      data: models.map(({ id, context }) => ({
        id,
        limit: { output: 8192, context },
        capabilities: { structured_output: true },
      })),
    });
  });
  const options = {
    dataDir: dir,
    credentialStore: { status: async () => false, read: readCredential },
    fetcher: outbound,
    catalogFetch,
  };
  let server, base;
  async function start() {
    server = createSessionServer(join(dir, "test.sqlite"), options);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    base = "http://127.0.0.1:" + server.address().port + aiConfigurationRoute;
  }
  async function stop() {
    if (!server) return;
    const closing = once(server, "close");
    await server.stopExecutions();
    server.close();
    server.closeAllConnections();
    await closing;
    server = undefined;
  }
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  await start();
  const get = () =>
    fetch(base, { headers: { "X-Day18-UI": "ai-configuration" } });
  const change = (path, body, method = "PUT", headers) =>
    fetch(base + path, {
      method,
      headers: {
        "X-Day18-UI": "ai-configuration",
        "Content-Type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  assert.equal((await fetch(base)).status, 403);
  const initial = await (await get()).json();
  const expectedRevision = initial.revision;
  const changes = { expectedRevision, assignments: updated };
  assert.equal(
    (
      await change("/draft", changes, "PUT", {
        origin: "http://foreign.example",
      })
    ).status,
    403,
  );
  assert.equal(
    (await change("/draft", changes, "PUT", { "Content-Type": "text/plain" }))
      .status,
    415,
  );
  assert.equal(
    (await change("/draft", { ...changes, extra: "x".repeat(8192) })).status,
    413,
  );
  assert.equal(
    (
      await change("/draft", {
        expectedRevision,
        assignments: {
          ...updated,
          managerChat: { ...updated.managerChat, endpoint: "untrusted" },
        },
      })
    ).status,
    400,
  );
  const wrongModel = await change("/apply", {
    expectedRevision,
    assignments: { ...updated, embeddings: updated.architect },
  });
  assert.equal(wrongModel.status, 422);
  assert.equal((await wrongModel.json()).componentId, "embeddings");
  assert.deepEqual(await (await get()).json(), initial);

  const draftResponse = await change("/draft", changes);
  assert.equal(draftResponse.status, 200);
  const draft = await draftResponse.json();
  assert.deepEqual(draft.assignments, initial.assignments);
  assert.deepEqual(draft.draft.assignments, updated);
  assert.equal((await change("/apply", changes)).status, 409);
  const appliedResponse = await change("/apply", {
    ...changes,
    expectedRevision: draft.revision,
  });
  assert.equal(appliedResponse.status, 200);
  const applied = await appliedResponse.json();
  assert.deepEqual(applied.assignments, updated);
  const restored = await change(
    "/restore",
    { expectedRevision: applied.revision },
    "POST",
  );
  assert.equal(restored.status, 200);
  assert.deepEqual((await restored.json()).assignments, aiSystemDefaults);
  assert.equal(catalogFetch.mock.callCount(), 0);

  await t.test(
    "both validators require a positive usable context budget before saving or applying",
    async () => {
      const current = await (await get()).json();
      const savedDraft = await change("/draft", {
        expectedRevision: current.revision,
        assignments: updated,
      });
      assert.equal(savedDraft.status, 200);
      const before = await savedDraft.json();
      const assignment = (modelId) => ({
        providerId: "opencode-console",
        modelId,
      });

      const incompatibleModels = [
        "glm-5.3",
        "glm-5.3-flash",
        "kimi-k3",
        "deepseek-v4.1-flash",
        "minimax-m3",
        "mistral-large-4",
      ];
      for (const componentId of ["instructionDetector", "workerValidator"]) {
        for (const modelId of incompatibleModels) {
          for (const path of ["/draft", "/apply"]) {
            const response = await change(path, {
              expectedRevision: before.revision,
              assignments: { ...updated, [componentId]: assignment(modelId) },
            });
            assert.equal(
              response.status,
              422,
              `${path}: ${componentId} / ${modelId}`,
            );
            const body = await response.json();
            assert.equal(body.componentId, componentId);
            assert.match(body.error, /context budget/);
            assert.deepEqual(await (await get()).json(), before);
          }
        }
      }

      assert.equal(catalogFetch.mock.callCount(), 1);
      await stop();
      await start();
      assert.deepEqual(await (await get()).json(), before);

      // 5,121 context tokens leave one input token after the existing adapter's
      // output reservation and estimation margin. A specific request may exceed it.
      const aboveBoundary = {
        ...updated,
        instructionDetector: assignment("kimi-k2.7-code"),
        workerValidator: assignment("kimi-k2.7-code"),
      };
      const edge = await change("/draft", {
        expectedRevision: before.revision,
        assignments: aboveBoundary,
      });
      assert.equal(edge.status, 200);
      const edgeDraft = await edge.json();
      assert.deepEqual(edgeDraft.draft.assignments, aboveBoundary);

      const compatible = {
        ...updated,
        instructionDetector: assignment("deepseek-v4-pro"),
        workerValidator: assignment("deepseek-v4-pro"),
      };
      const response = await change("/apply", {
        expectedRevision: edgeDraft.revision,
        assignments: compatible,
      });
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).assignments, compatible);

      const registry = createProviderRegistry(
        undefined,
        {},
        { catalogFetch, catalogStorage: () => undefined },
      );
      await registry.get("opencode-console").discover();
      const detectorTransport = t.mock.fn(async () => ({
        status: 200,
        body: { choices: [{ message: { content: '{"operations":[]}' } }] },
      }));
      const workerTransport = t.mock.fn(async () => ({
        status: 200,
        body: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  evaluable: true,
                  success: true,
                  reason: "Status was ready.",
                  errorCount: 0,
                  findings: [
                    {
                      stepId: "status",
                      passed: true,
                      reason: "Status was recorded.",
                      evidence: "ready",
                    },
                  ],
                }),
              },
            },
          ],
        },
      }));
      async function executeValidators(model) {
        const config = { providerId: "opencode-console", model };
        const detector = createServerInstructionDetector(
          config,
          registry,
          async () => {},
          detectorTransport,
        );
        const worker = createWorkerAiValidator(config, registry, {
          isCurrent: async () => true,
          transport: workerTransport,
        });
        return {
          detector: await detector.detect({
            userMessage: "Always use examples.",
            habits: "",
          }),
          worker: await worker.evaluate({
            sessionId: "worker-session",
            revision: 1,
            snapshot: {
              id: "worker-template",
              name: "Worker",
              description: "One step",
              rules: "Use recorded evidence.",
              version: 1,
              document: {
                schemaVersion: 1,
                steps: [
                  { id: "status", type: "action", prompt: "Check status" },
                ],
              },
            },
            results: [
              {
                stepId: "status",
                result: "ready",
                criteria: "Status must be ready.",
              },
            ],
          }),
        };
      }
      assert.deepEqual(await executeValidators("kimi-k2.7-code"), {
        detector: { ok: false, error: { code: "EXECUTION_FAILED" } },
        worker: { ok: false, error: "provider_unavailable" },
      });
      assert.equal(detectorTransport.mock.callCount(), 0);
      assert.equal(workerTransport.mock.callCount(), 0);

      const executed = await executeValidators("deepseek-v4-pro");
      assert.equal(executed.detector.ok, true);
      assert.equal(executed.worker.ok, true);
      assert.equal(detectorTransport.mock.callCount(), 1);
      assert.equal(workerTransport.mock.callCount(), 1);
    },
  );

  await t.test(
    "component writes and restores preserve unrelated active assignments and saved draft entries",
    async () => {
      const current = await (await get()).json();
      const draft = {
        ...current.assignments,
        experimentEvaluator: { providerId: "openai", modelId: "gpt-5.6-luna" },
      };
      const saved = await change("/draft", {
        expectedRevision: current.revision,
        assignments: draft,
      });
      assert.equal(saved.status, 200);
      const before = await saved.json();
      const architect = {
        providerId: "openai", modelId: "gpt-6.1-terra",
        parameters: [{id:"budget", key:"max_output_tokens", value:"1024", enabled:true}],
      };
      const path = "/components/architect";
      assert.equal(
        (
          await change(path, {
            expectedRevision: before.revision,
            assignments: updated,
          })
        ).status,
        400,
      );
      const invalid = await change(path, {
        expectedRevision: before.revision,
        assignment: aiSystemDefaults.embeddings,
      });
      assert.equal(invalid.status, 422);
      assert.equal((await invalid.json()).componentId, "architect");
      assert.equal(
        (
          await change(
            "/components/unknown/restore",
            { expectedRevision: before.revision },
            "POST",
          )
        ).status,
        404,
      );
      assert.deepEqual(await (await get()).json(), before);

      const overrideFailure = await change(path, {
        expectedRevision: before.revision,
        assignment: { ...architect, parameters: [{...architect.parameters[0], key:"input"}] },
      });
      assert.equal(overrideFailure.status, 422);
      assert.deepEqual(await (await get()).json(), before);

      const applied = await change(path, {
        expectedRevision: before.revision,
        assignment: architect,
      });
      assert.equal(applied.status, 200);
      const after = await applied.json();
      assert.equal(after.revision, before.revision + 1);
      assert.equal(after.activeRevision, after.revision);
      await stop();
      await start();
      assert.deepEqual(await (await get()).json(), after);
      assert.deepEqual(after.assignments, { ...before.assignments, architect });
      assert.deepEqual(after.draft.assignments, {
        ...before.draft.assignments,
        architect,
      });
      assert.equal(
        (
          await change(
            path + "/restore",
            { expectedRevision: before.revision },
            "POST",
          )
        ).status,
        409,
      );
      assert.deepEqual(await (await get()).json(), after);

      const restored = await change(
        path + "/restore",
        { expectedRevision: after.revision },
        "POST",
      );
      assert.equal(restored.status, 200);
      const final = await restored.json();
      assert.deepEqual(final.assignments, {
        ...before.assignments,
        architect: aiSystemDefaults.architect,
      });
      assert.deepEqual(final.draft.assignments, {
        ...before.draft.assignments,
        architect: aiSystemDefaults.architect,
      });
      assert.equal(final.revision, after.revision + 1);
      assert.equal(final.draft.baseRevision, final.activeRevision);
      await stop();
      await start();
      assert.deepEqual(await (await get()).json(), final);
    },
  );

  assert.equal(outbound.mock.callCount(), 0);
  assert.equal(readCredential.mock.callCount(), 0);
});
