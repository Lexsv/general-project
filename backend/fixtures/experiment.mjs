export const expert = {
  id: "expert-one",
  name: "Local expert",
  description: "Synthetic expert",
  rolePrompt: "Answer precisely.",
  provider: "ollama",
  model: "fixture:chat",
  maxTokens: 128,
  parameters: [{ id: "think", key: "think", value: "false", enabled: true }],
};
export const workspace = () => ({
  experts: [structuredClone(expert)],
  tasks: [
    {
      id: "task-one",
      version: 1,
      question: "Synthetic question",
      reference: "Synthetic reference",
    },
  ],
  inactiveIds: [],
  excludedExpertIds: [],
  excludedTaskIds: [],
  runMode: "selected",
  evaluationCriteria: "Correctness and evidence.",
  openAIModel: "",
  generationSettings: {
    provider: "ollama",
    model: expert.model,
    maxTokens: 128,
  },
  evaluatorSettings: {
    provider: "ollama",
    model: expert.model,
    maxTokens: 128,
  },
});
export function run(id = "run-one") {
  return {
    id,
    snapshot: {
      validationPolicy: "current-v1",
      providerEndpoints: { ollama: "/api/providers/ollama/request" },
      question: "Synthetic question",
      reference: "Synthetic reference",
      evaluationCriteria: "Correctness and evidence.",
      batchTask: { id: "task-one", version: 1 },
      evaluationRequested: true,
      experts: [structuredClone(expert)],
      evaluator: { provider: "ollama", model: expert.model, maxTokens: 128 },
    },
    results: [
      {
        id: "result-one",
        expert: structuredClone(expert),
        attempts: [
          {
            id: "attempt-one",
            status: "succeeded",
            text: "Synthetic answer",
            actualModel: expert.model,
            ms: 1000,
            usage: { input: 40, output: 10 },
            timing: {
              generationMs: 500,
              tokensPerSecond: 20,
              promptMs: 100,
              promptTokensPerSecond: 400,
              totalMs: 1000,
              loadMs: 200,
            },
            executionParameters: {
              think: false,
              options: { num_ctx: 4096, num_predict: 128 },
            },
          },
        ],
      },
    ],
    evaluations: [
      {
        id: "evaluation-one",
        status: "succeeded",
        text: "Synthetic judgment",
        ms: 200,
        usage: { input: 10, output: 5 },
        judgments: [
          {
            resultId: "result-one",
            verdict: "correct",
            explanation: "Matches reference.",
          },
        ],
      },
    ],
    evaluationStatus: "completed",
    started: 1,
    ended: 2,
    busy: false,
  };
}
