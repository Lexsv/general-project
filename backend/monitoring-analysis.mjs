import { missingReceipts } from "../shared/monitoring.ts";
import {
  ManagerAgent,
  createManagerConversation,
} from "../shared/manager-agent.ts";
import { ToolRegistry } from "../shared/tool-runtime.ts";
import { ExperimentBudget } from "../shared/experiment-budget.ts";
import { managerContextBudget } from "../shared/manager-llm-adapter.ts";

import {
  deepErrorTask,
  diagnosticInput,
  diagnostics,
} from "./deep-error-analysis.mjs";
export class BudgetExceeded extends Error {}
const toolId = "get_monitoring_stats";
export function monitoringTools(readStats) {
  // This tool exists only for an authenticated administrative analysis turn.
  const tools = new ToolRegistry();
  tools.register({
    id: toolId,
    name: toolId,
    executionType: "function",
    safety: "read-only",
    description:
      "Read aggregate metrics for the administrator's selected period. No arguments.",
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
    validate: (args) =>
      args &&
      typeof args === "object" &&
      !Array.isArray(args) &&
      !Object.keys(args).length
        ? { ok: true, value: {} }
        : {
            ok: false,
            code: "invalid_arguments",
            message: "No arguments allowed.",
          },
    execute: readStats,
  });
  return tools;
}

function observations(m) {
  const choices = {};
  if (m.errors)
    choices.provider = {
      issue: `${m.errors} provider request${m.errors === 1 ? "" : "s"} failed.`,
      recommendation:
        "Review the failed requests in Logs and check provider availability before retrying.",
    };
  if (m.toolErrors)
    choices.tools = {
      issue: `${m.toolErrors} tool call${m.toolErrors === 1 ? "" : "s"} failed.`,
      recommendation:
        "Check the tool journal for failed operations and confirm their permissions.",
    };
  if (m.retries)
    choices.retries = {
      issue: `${m.retries} ${m.retries === 1 ? "retry was" : "retries were"} dispatched.`,
      recommendation:
        "Compare retry times with provider and tool failures before changing retry limits.",
    };
  if (m.p95Ms >= 5000)
    choices.latency = {
      issue: `The p95 latency reached ${Math.round(m.p95Ms)} ms.`,
      recommendation:
        "Review the slowest requests and compare routing choices for similar work.",
    };
  if (m.partial || missingReceipts(m))
    choices.coverage = {
      issue: "Some records or measurements are unavailable.",
      recommendation:
        "Check receipt coverage before comparing periods or estimating total spend.",
    };
  if (!m.eventCount && !m.partial)
    choices.empty = {
      issue: "No activity was recorded in this sample.",
      recommendation: "Select a longer period and verify telemetry coverage.",
    };
  if (!Object.keys(choices).length)
    choices.review = {
      issue:
        "No failure, retry or high p95 signal was observed in this sample.",
      recommendation: "Compare a longer period before drawing conclusions.",
    };
  return choices;
}

export async function analyzeMonitoring({
  readStats,
  context = { scope: "system" },
  current,
  assignment,
  assignmentProblem,
  policyProvider,
}) {
  const { providerId, modelId, parameters } = assignment;
  if (!current() || (await assignmentProblem("managerChat", assignment)))
    throw Error("Manager unavailable");
  const config = {
    providerId,
    model: modelId,
    parameters,
    registry: policyProvider.registry,
  };
  // Required native Thinking consumes the same reply allowance as the result.
  const native =
    providerId === "ollama"
      ? policyProvider.registry.get("ollama")?.ollamaModel?.(modelId)
      : undefined;
  const requiresThinking =
    native?.local &&
    native.thinking.includes(true) &&
    !native.thinking.includes(false);
  const output = Math.min(
    requiresThinking ? 1536 : 512,
    managerContextBudget(config).replyTokens,
  );
  const capped = [
    ...(parameters ?? []).filter((p) => p.key !== "max_output_tokens"),
    {
      id: "monitor-output",
      key: "max_output_tokens",
      value: String(output),
      enabled: true,
    },
  ];
  const adapter = policyProvider.adapter(
    providerId,
    modelId,
    4096,
    undefined,
    capped,
  );
  const budget = new ExperimentBudget({ maxTotalTokens: 8192 });
  let metrics,
    choices,
    diagnostic,
    overBudget = false,
    dispatches = 0;
  const tools = monitoringTools(async () => {
    if (metrics || !current()) throw Error("Access denied");
    metrics = await readStats();
    if (!current()) throw Error("Access denied");
    choices = observations(metrics);
    diagnostic = diagnostics(metrics, context, choices);
    return diagnosticInput(metrics, context, choices, diagnostic.required);
  });
  const result = await new ManagerAgent(adapter, tools, {
    maxIterations: 2,
  }).run({
    state: createManagerConversation("Monitoring"),
    contextMode: "full",
    userText: "Call get_monitoring_stats exactly once with {}.",
    async answerRequest(request, invoke) {
      if (++dispatches > 2 || (dispatches === 2 && !choices))
        throw Error("No verified evidence");
      // Separate the mandatory read from ranking. Once evidence is available
      // there is no reason to expose another callable tool to the model.
      if (dispatches === 2) {
        request = {
          ...request,
          tools: [],
          messages: [
            ...request.messages,
            {
              role: "user",
              content: deepErrorTask(diagnostic.required, choices),
            },
          ],
        };
      }
      const { tokens } = await adapter.context.assess(
        request.messages,
        request.tools,
      );
      const quote = { input: tokens, output };
      if (!current()) throw Error("Access denied");
      if (budget.check(quote)) {
        overBudget = true;
        throw new BudgetExceeded();
      }
      budget.reconcile(quote, {}, true);
      const reply = await invoke({
        ...request,
        dispatchGuard: (send) => {
          if (!current()) throw Error("Access denied");
          return send();
        },
      });
      if (
        !current() ||
        (!metrics &&
          (reply.toolCalls?.length !== 1 ||
            reply.toolCalls[0].toolId !== toolId)) ||
        (metrics && reply.toolCalls?.length)
      )
        throw Error("Expected one stats read");
      return reply;
    },
  });
  if (overBudget) throw new BudgetExceeded();
  if (!current() || !choices || result.run.status !== "completed")
    throw Error("Analysis unavailable");
  const keys = JSON.parse(result.finalResponse);
  if (
    !Array.isArray(keys) ||
    !keys.length ||
    keys.length > 3 ||
    new Set(keys).size !== keys.length ||
    keys.some((k) => typeof k !== "string" || !Object.hasOwn(choices, k)) ||
    diagnostic.required.some((key) => !keys.includes(key))
  )
    throw Error("Unsupported conclusion");
  return diagnostic.report(keys);
}
