import { it, expect, vi } from "vitest";
import { restoreExperimentWorkspace } from "./experiment-api";
import { emptyExperimentWorkspace } from "../shared/experiment-contract";
import { tableFixtureRuns } from "./result-table-fixture";

it.each(["current", "missing", ""])(
  "restores durable configuration and every historical run without merging or writing (%s)",
  async (preferred) => {
    const runs = tableFixtureRuns(),
      workspace = emptyExperimentWorkspace();
    const records = {
      current: {
        id: "current",
        workspace: { ...workspace, evaluationCriteria: "Current criteria" },
        runs: [{ revision: 3, run: runs[0] }],
      },
      older: {
        id: "older",
        workspace: { ...workspace, evaluationCriteria: "Keep old criteria" },
        runs: [
          { revision: 2, run: runs[1] },
          { revision: 1, run: runs[2] },
        ],
      },
    };
    const before = JSON.stringify(records),
      calls: Array<{ url: string; method: string }> = [];
    const mock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        calls.push({ url: String(url), method: init!.method! });
        return Response.json(
          String(url).endsWith("/experiments")
            ? [{ id: "current" }, { id: "older" }]
            : records[String(url).split("/").at(-1) as keyof typeof records],
        );
      });
    try {
      const restored = await restoreExperimentWorkspace(workspace, preferred);
      expect(restored.current.id).toBe("current");
      expect(restored.current.workspace.evaluationCriteria).toBe(
        "Current criteria",
      );
      expect(restored.history).toEqual([runs[1], runs[2]]);
      expect(calls.every((c) => c.method === "GET")).toBe(true);
      expect(JSON.stringify(records)).toBe(before);
    } finally {
      mock.mockRestore();
    }
  },
);
it("honors an older current selection and exposes newer saved results as history", async () => {
  const workspace = emptyExperimentWorkspace(),
    runs = tableFixtureRuns();
  const mock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) =>
      Response.json(
        String(url).endsWith("/experiments")
          ? [{ id: "newer" }, { id: "selected" }]
          : {
              id: String(url).split("/").at(-1),
              workspace,
              runs: [
                {
                  run: String(url).endsWith("/selected") ? runs[0] : runs[1],
                  revision: 1,
                },
              ],
            },
      ),
    );
  try {
    const result = await restoreExperimentWorkspace(workspace, "selected");
    expect(result.current.id).toBe("selected");
    expect(result.history).toEqual([runs[1]]);
  } finally {
    mock.mockRestore();
  }
});
it("creates only the existing default container when there are no saved experiments", async () => {
  const workspace = emptyExperimentWorkspace(),
    calls: string[] = [];
  const mock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url, init) => {
      calls.push(init!.method + " " + url);
      return Response.json(
        init!.method === "GET"
          ? []
          : { id: "week1-default", workspace, runs: [] },
      );
    });
  try {
    const result = await restoreExperimentWorkspace(workspace);
    expect(result.history).toEqual([]);
    expect(calls).toEqual([
      "GET /api/experiments",
      "POST /api/experiments/default",
    ]);
  } finally {
    mock.mockRestore();
  }
});
it("reports a history load failure instead of silently hiding saved results", async () => {
  const workspace = emptyExperimentWorkspace();
  const mock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) =>
      String(url).endsWith("/older")
        ? Response.json({}, { status: 503 })
        : Response.json(
            String(url).endsWith("/experiments")
              ? [{ id: "current" }, { id: "older" }]
              : { id: "current", workspace, runs: [] },
          ),
    );
  try {
    await expect(restoreExperimentWorkspace(workspace)).rejects.toThrow(
      "could not be saved or loaded",
    );
  } finally {
    mock.mockRestore();
  }
});
