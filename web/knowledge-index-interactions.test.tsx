import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";

// The repository's existing event tests execute component handlers with controlled
// hooks. Keep real React elements and the actual handlers; no DOM dependency.
const hooks = vi.hoisted(() => ({
  cells: [] as any[],
  cursor: 0,
  seed: { jobs: [], checks: {} } as any,
  effectsEnabled: false,
  effectCursor: 0,
  effects: [] as { deps: any[]; fn: () => any; cleanup?: () => void }[],
  pending: [] as (() => void)[],
  credential: { saved: true, verification: "verified" } as any,
  listeners: new Set<() => void>(),
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    useEffect: (fn: () => any, deps: any[]) => {
      if (!hooks.effectsEnabled) return;
      const i = hooks.effectCursor++,
        old = hooks.effects[i];
      if (!old || deps.some((v, j) => v !== old.deps[j]))
        hooks.pending.push(() => {
          old?.cleanup?.();
          const entry = {
            deps,
            fn,
            cleanup: undefined as (() => void) | undefined,
          };
          hooks.effects[i] = entry;
          entry.cleanup = fn();
        });
    },
    useCallback: (fn: any) => fn,
    useState: (initial: any) => {
      const i = hooks.cursor++;
      if (!(i in hooks.cells))
        hooks.cells[i] =
          initial && typeof initial === "object" && "jobs" in initial
            ? structuredClone(hooks.seed)
            : typeof initial === "function"
              ? initial()
              : initial;
      return [
        hooks.cells[i],
        (value: any) => {
          hooks.cells[i] =
            typeof value === "function" ? value(hooks.cells[i]) : value;
        },
      ];
    },
    useRef: (initial: any) => {
      const i = hooks.cursor++;
      return hooks.cells[i] ?? (hooks.cells[i] = { current: initial });
    },
  };
});
vi.mock("./knowledge-api", () => ({ indexRequest: vi.fn() }));
vi.mock("./saved-credentials", () => ({
  credentials: {
    getSnapshot: () => ({ openai: hooks.credential }),
    subscribe: (fn: () => void) => {
      hooks.listeners.add(fn);
      return () => hooks.listeners.delete(fn);
    },
  },
}));
import { isValidElement } from "react";
import { Button, IconButton, Tooltip } from "@mui/material";
import {
  IndexPanel,
  IndexResults,
  IndexConfirmation,
} from "./knowledge-index-panel";
import { indexRequest } from "./knowledge-api";
import { VectorButton } from "./knowledge-vector-inspector";
import type { StoredChunk } from "../shared/knowledge-chunk-config";
import {
  defaultEmbeddingModel as model,
  collections,
} from "../shared/embedding-config";

const request = vi.mocked(indexRequest);
const props = {
  docIds: ["selected-doc"],
  strategy: "Fixed Size" as const,
  batches: [],
  comparison: false,
};
function nodes(node: ReactNode): ReactElement<Record<string, any>>[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  return isValidElement<Record<string, any>>(node)
    ? [node, ...nodes(node.props.children)]
    : [];
}
function render(input: Parameters<typeof IndexPanel>[0] = props) {
  hooks.cursor = 0;
  hooks.effectCursor = 0;
  return nodes(IndexPanel(input));
}
function runEffects() {
  const work = hooks.pending.splice(0);
  work.forEach((fn) => fn());
}
function indicator(tree = render()) {
  const card = tree.find((n) => n.props.title === "Embeddings and indexing")!;
  const controls = nodes(card.props.aside);
  return {
    button: controls.find((n) => n.type === IconButton)!,
    tooltip: controls.find((n) => n.type === Tooltip)!,
  };
}
function button(tree = render({ ...props, comparison: true })) {
  return tree.find(
    (n) => n.type === Button && n.props.children === "Reconcile stored indexes",
  )!;
}
async function flush() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}
function deferred() {
  let resolve!: () => void, reject!: (e: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  hooks.cells = [];
  hooks.cursor = 0;
  hooks.seed = { jobs: [], checks: {} };
  request.mockReset();
  hooks.effectsEnabled = false;
  hooks.effectCursor = 0;
  hooks.effects = [];
  hooks.pending = [];
  hooks.listeners.clear();
  hooks.credential = { saved: true, verification: "verified" };
  vi.stubGlobal("window", { confirm: vi.fn(() => true) });
  request.mockImplementation(async () => structuredClone(hooks.seed));
});
afterEach(() => {
  hooks.effects.forEach((e) => e.cleanup?.());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("cancels without sending a request", async () => {
  vi.mocked(window.confirm).mockReturnValue(false);
  button().props.onClick();
  await flush();
  expect(request).not.toHaveBeenCalled();
  expect(button().props.disabled).toBe(false);
});
it("confirms the comparison scope, prevents duplicate clicks before rerender, and clears busy state", async () => {
  const gate = deferred();
  request.mockImplementation(async (path) =>
    path === "/reconcile" ? gate.promise : hooks.seed,
  );
  const clicked = button();
  clicked.props.onClick();
  clicked.props.onClick();
  await flush();
  expect(
    request.mock.calls.filter(([path]) => path === "/reconcile"),
  ).toHaveLength(1);
  expect(request).toHaveBeenCalledWith("/reconcile", {
    confirm: true,
    documents: ["selected-doc"],
  });
  expect(button().props.disabled).toBe(true);
  expect(button().props["aria-busy"]).toBe(true);
  gate.resolve();
  await flush();
  expect(button().props.disabled).toBe(false);
  expect(button().props["aria-busy"]).toBe(false);
});
it("comparison confirmation includes selected documents and both strategies", async () => {
  button(render({ ...props, comparison: true })).props.onClick();
  await flush();
  expect(request).toHaveBeenCalledWith("/reconcile", {
    confirm: true,
    documents: ["selected-doc"],
  });
});
it("refreshes a failed operation into its persisted partial state without changing selection or unrelated jobs", async () => {
  const selected = {
    id: "job",
    document_id: "selected-doc",
    strategy: "Fixed Size",
    model,
    collection: collections["Fixed Size"],
    status: "Partially Indexed",
    expected: 2,
    verified: 1,
    error: "Cleanup pending",
    busy: false,
  };
  const unrelated = {
    ...selected,
    id: "unrelated-job",
    document_id: "unrelated-doc",
    strategy: "Structure-based",
    status: "Indexed",
    verified: 2,
    error: null,
  };
  hooks.seed = {
    jobs: [
      { ...selected, status: "Indexed", verified: 2, error: null },
      unrelated,
    ],
    checks: {},
  };
  request.mockImplementation(async (path) => {
    if (path === "/reconcile") throw Error("Qdrant unavailable");
    return { jobs: [selected, unrelated], checks: {} };
  });
  const selection = structuredClone(props);
  button().props.onClick();
  await flush();
  expect(request.mock.calls.map(([path]) => path)).toEqual([
    "/reconcile",
    undefined,
  ]);
  const tree = render({ ...props, comparison: true }),
    results = tree.find((n) => n.type === IndexResults)!;
  expect(results.props.jobs).toEqual([selected]);
  expect(props).toEqual(selection);
  expect(
    hooks.cells.some((c) =>
      c?.jobs?.some(
        (j: any) => j.id === "unrelated-job" && j.status === "Indexed",
      ),
    ),
  ).toBe(true);
  expect(tree.some((n) => n.props.children === "Qdrant unavailable")).toBe(
    true,
  );
  expect(button(tree).props.disabled).toBe(false);
});

it("removes diagnostics from the compact card while retaining job metrics and actionable tooltip errors", () => {
  const job = {
    id: "job",
    document_id: "selected-doc",
    batch_id: "batch",
    strategy: "Fixed Size",
    model,
    status: "Partially Indexed",
    expected: 2,
    verified: 1,
    requests: 3,
    generated: 1,
    reused: 1,
    tokens: 200,
    cost: 0.01,
    duration_ms: 100,
    error: "Reconcile to retry the incomplete index.",
  };
  hooks.seed = {
    jobs: [
      job,
      { ...job, id: "second", status: "Indexed", error: null },
      { ...job, id: "third", status: "Indexed", error: null },
    ],
    checks: {},
  };
  const metrics = structuredClone(hooks.seed);
  const tree = render();
  const card = tree.find((n) => n.props.title === "Embeddings and indexing")!;
  const controls = nodes(card.props.children);
  expect(
    controls.filter((n) => n.props.select).map((n) => n.props.label),
  ).toEqual(["Embedding provider", "Embedding model"]);
  expect(
    controls.some(
      (n) => n.type === IndexResults || n.props.component === "details",
    ),
  ).toBe(false);
  expect(
    controls.filter((n) => n.type === Button).map((n) => n.props.children),
  ).toEqual(["Generate"]);
  expect(controls.find((n) => n.type === Button)!.props.fullWidth).toBe(true);
  const tooltip = controls.find((n) => n.type === Tooltip)!;
  expect(tooltip.props.describeChild).toBe(true);
  expect(tooltip.props.title).toContain(
    "Reconcile to retry the incomplete index.",
  );
  expect(hooks.seed).toEqual(metrics);
});

it("requires separate confirmation to repair an invalid embedding and uses the chunk/model scope", async () => {
  const chunk = {
    chunk_id: "chunk",
    batch_id: "batch",
    document_id: "selected-doc",
    file_name: "synthetic.txt",
    chunk_index: 0,
  } as StoredChunk;
  const invalid = {
    status: "invalid",
    model,
    dimensions: 1536,
    estimatedTokens: 2,
    estimatedCost: 0.000001,
  };
  const onUpdate = vi.fn();
  request.mockImplementation(async (path) =>
    path === "/inspect-embeddings"
      ? { chunk: invalid }
      : path === "/batch-embedding-status"
        ? { job: null }
        : { status: "available", vector: [1], model },
  );
  const vectorTree = () => {
    hooks.cursor = 0;
    return nodes(VectorButton({ chunk, model, onUpdate }));
  };
  vectorTree()
    .find((n) => n.type === Button && n.props.children === "Vector")!
    .props.onClick();
  await flush();
  vi.mocked(window.confirm).mockReturnValue(false);
  vectorTree()
    .find(
      (n) =>
        n.type === Button && n.props.children === "Repair invalid embedding",
    )!
    .props.onClick();
  await flush();
  expect(
    request.mock.calls.some(([path]) => path === "/repair-embedding"),
  ).toBe(false);
  vi.mocked(window.confirm).mockReturnValue(true);
  vectorTree()
    .find(
      (n) =>
        n.type === Button && n.props.children === "Repair invalid embedding",
    )!
    .props.onClick();
  await flush();
  expect(request).toHaveBeenCalledWith("/repair-embedding", {
    batch: "batch",
    chunk: "chunk",
    model,
    confirm: true,
  });
  expect(onUpdate).toHaveBeenLastCalledWith(
    expect.objectContaining({ status: "available" }),
  );
});

it("verifies once across Strict Mode effect replay, rerenders and job polling, then supports a manual retry", async () => {
  hooks.effectsEnabled = true;
  vi.useFakeTimers();
  request.mockImplementation(async (path) =>
    path === "/discover"
      ? { models: [model] }
      : path === "/connection"
        ? { points: 4 }
        : hooks.seed,
  );
  expect(indicator().button.props.color).toBe("default");
  runEffects();
  expect(indicator().button.props["aria-busy"]).toBe(true);
  hooks.effects.forEach((e) => {
    e.cleanup?.();
    e.cleanup = e.fn();
  });
  await flush();
  expect(indicator().button.props.color).toBe("success");
  runEffects();
  render();
  runEffects();
  await vi.advanceTimersByTimeAsync(6000);
  await flush();
  expect(request.mock.calls.filter(([p]) => p === "/discover")).toHaveLength(1);
  expect(request.mock.calls.filter(([p]) => p === "/connection")).toHaveLength(
    1,
  );
  const icon = indicator().button;
  icon.props.onClick();
  icon.props.onClick();
  render();
  runEffects();
  await flush();
  expect(request.mock.calls.filter(([p]) => p === "/discover")).toHaveLength(2);
  expect(request.mock.calls.filter(([p]) => p === "/verify")).toHaveLength(0);
  expect(indicator().tooltip.props.title).toContain(
    "without generating embeddings",
  );
});

it("shows the sanitized connection failure and recovers through the plug", async () => {
  hooks.effectsEnabled = true;
  vi.useFakeTimers();
  let fail = true;
  request.mockImplementation(async (path) => {
    if (path === "/discover" && fail)
      throw Error(
        "Model discovery failed (HTTP 401). Verify the saved OpenAI connection.",
      );
    return path === "/discover" ? { models: [model] } : hooks.seed;
  });
  render();
  runEffects();
  await flush();
  expect(indicator().button.props.color).toBe("error");
  expect(indicator().tooltip.props.title).toContain(
    "Model discovery failed (HTTP 401)",
  );
  fail = false;
  indicator().button.props.onClick();
  render();
  runEffects();
  await flush();
  expect(indicator().button.props.color).toBe("success");
  request.mockImplementation(async (path) => {
    if (path === "/reconcile") throw Error("OpenAI connection unavailable.");
    return hooks.seed;
  });
  button().props.onClick();
  await flush();
  expect(indicator().button.props.color).toBe("error");
  expect(indicator().tooltip.props.title).toBe(
    "OpenAI connection unavailable.",
  );
});

it("reuses provider verification for available models and invalidates credential checks", async () => {
  hooks.effectsEnabled = true;
  vi.useFakeTimers();
  let calls = 0;
  const other = "text-embedding-3-large" as const;
  request.mockImplementation(async (path) => {
    if (path === "/discover") {
      calls++;
      return { models: [model, other] };
    }
    return hooks.seed;
  });
  render();
  runEffects();
  await flush();
  expect(indicator().button.props.color).toBe("success");
  const changed = { ...props, selectedModel: other };
  render(changed);
  runEffects();
  await flush();
  expect(indicator(render(changed)).button.props.color).toBe("success");
  expect(calls).toBe(1);
  hooks.credential = { saved: true, verification: "checking" };
  hooks.listeners.forEach((fn) => fn());
  render(changed);
  runEffects();
  expect(indicator(render(changed)).button.props["aria-busy"]).toBe(true);
  hooks.credential = { saved: true, verification: "verified" };
  hooks.listeners.forEach((fn) => fn());
  render(changed);
  runEffects();
  await flush();
  expect(calls).toBe(2);
  expect(indicator(render(changed)).button.props.color).toBe("success");
  hooks.credential = { saved: false, verification: "unchecked" };
  hooks.listeners.forEach((fn) => fn());
  render(changed);
  runEffects();
  expect(indicator(render(changed)).button.props.color).toBe("default");
  expect(indicator(render(changed)).tooltip.props.title).toContain(
    "No saved OpenAI connection",
  );
  indicator(render(changed)).button.props.onClick();
  expect(indicator(render(changed)).button.props.color).toBe("error");
  expect(indicator(render(changed)).tooltip.props.title).toContain(
    "No saved OpenAI connection",
  );
});

it("updates the plug when a queued indexing job later reports a connection failure", async () => {
  hooks.effectsEnabled = true;
  vi.useFakeTimers();
  let fail = false;
  request.mockImplementation(async (path) =>
    path === "/discover"
      ? { models: [model] }
      : path === "/connection"
        ? {}
        : {
            jobs: fail
              ? [
                  {
                    id: "new-job",
                    document_id: "selected-doc",
                    strategy: "Fixed Size",
                    model,
                    status: "Failed",
                    error:
                      "OpenAI embeddings returned HTTP 401. Verify access or retry.",
                  },
                ]
              : [],
            checks: {},
          },
  );
  render();
  runEffects();
  await flush();
  expect(indicator().button.props.color).toBe("success");
  fail = true;
  await vi.advanceTimersByTimeAsync(5000);
  await flush();
  expect(indicator().button.props.color).toBe("error");
  expect(indicator().tooltip.props.title).toContain(
    "OpenAI embeddings returned HTTP 401",
  );
});

it("ignores a verification failure from the previous credential configuration", async () => {
  hooks.effectsEnabled = true;
  vi.useFakeTimers();
  let release!: () => void;
  let calls = 0;
  const delayed = new Promise<void>((resolve) => (release = resolve));
  request.mockImplementation(async (path) => {
    if (path === "/discover") {
      if (++calls === 1) {
        await delayed;
        throw Error("Previous OpenAI connection failed.");
      }
      return { models: [model] };
    }
    return hooks.seed;
  });
  render();
  runEffects();
  indicator().button.props.onClick();
  render();
  runEffects();
  await flush();
  expect(calls).toBe(1);
  hooks.credential = { saved: true, verification: "verified" };
  hooks.listeners.forEach((fn) => fn());
  render();
  runEffects();
  await flush();
  expect(indicator().button.props.color).toBe("success");
  release();
  await flush();
  expect(indicator().button.props.color).toBe("success");
  expect(calls).toBe(2);
});

const approvedProps = {
  ...props,
  batches: [
    {
      batch_id: "batch",
      document_id: "selected-doc",
      file_name: "synthetic.txt",
      active: 1,
      strategy: "Fixed Size",
      integrity: "Passed",
      status: "Approved",
    } as any,
  ],
};
const estimate = {
  strategy: "Fixed Size",
  model,
  collection: collections["Fixed Size"],
  total: 2,
  indexed: 0,
  required: 2,
  reusable: 0,
  tokens: 10,
  cost: 0.01,
  documents: [{ title: "Synthetic", batch: "batch" }],
};
function generationFixture({
  receipt = true,
  allIndexed = false,
  connectionFails = false,
  estimateFails = false,
  active = false,
} = {}) {
  hooks.effectsEnabled = true;
  vi.useFakeTimers();
  hooks.seed = {
    jobs: active
      ? [
          {
            id: "busy",
            document_id: "selected-doc",
            strategy: "Fixed Size",
            model,
            status: "Uploading Vectors",
          },
        ]
      : [],
    checks: receipt
      ? {
          [model]: {
            dimensions: 1536,
            actualTokens: 1,
            cost: 0,
            durationMs: 1,
            verifiedAt: "synthetic",
          },
        }
      : {},
  };
  request.mockImplementation(async (path) => {
    if (path === "/discover") return { models: [model] };
    if (path === "/connection") {
      if (connectionFails) throw Error("Qdrant connection unavailable.");
      return {};
    }
    if (path === "/estimate") {
      if (estimateFails) throw Error("Index estimate unavailable.");
      return { ...estimate, indexed: allIndexed ? 2 : 0 };
    }
    if (path === "/quote") return { ...estimate, ticket: "review-ticket" };
    return hooks.seed;
  });
  render(approvedProps);
  runEffects();
}
function generate() {
  return render(approvedProps).find(
    (n) => n.type === Button && n.props.children === "Generate",
  )!;
}
it.each([
  ["missing execution receipt", { receipt: false }],
  ["already indexed", { allIndexed: true }],
  ["connection failure", { connectionFails: true }],
  ["missing estimate", { estimateFails: true }],
  ["active indexing", { active: true }],
])(
  "preserves the disabled Generate prerequisite: %s",
  async (_label, options) => {
    generationFixture(options);
    await flush();
    expect(generate().props.disabled).toBe(true);
    expect(
      request.mock.calls.some(
        ([path]) => path === "/verify" || path === "/confirm",
      ),
    ).toBe(false);
  },
);

it("preserves quote confirmation and cancellation with Generate as the final card control", async () => {
  generationFixture();
  await flush();
  expect(generate().props.disabled).toBe(false);
  generate().props.onClick();
  await flush();
  let tree = render(approvedProps),
    dialog = tree.find((n) => n.type === IndexConfirmation)!;
  expect(dialog).toBeDefined();
  expect(
    nodes(
      tree.find((n) => n.props.title === "Embeddings and indexing")!.props
        .children,
    ),
  ).not.toContain(dialog);
  dialog.props.cancel();
  expect(render(approvedProps).some((n) => n.type === IndexConfirmation)).toBe(
    false,
  );
  expect(request.mock.calls.some(([path]) => path === "/confirm")).toBe(false);
  generate().props.onClick();
  await flush();
  dialog = render(approvedProps).find((n) => n.type === IndexConfirmation)!;
  dialog.props.confirm();
  await flush();
  expect(request).toHaveBeenCalledWith("/confirm", {
    confirm: true,
    ticket: "review-ticket",
  });
  expect(request.mock.calls.some(([path]) => path === "/verify")).toBe(false);
});

it("keeps successful provider verification through strategies, selection and approval changes", async () => {
  hooks.effectsEnabled = true;
  vi.useFakeTimers();
  request.mockImplementation(async (path) =>
    path === "/discover" ? { models: [model] } : hooks.seed,
  );
  render();
  runEffects();
  await flush();
  expect(indicator().button.props.color).toBe("success");
  for (const strategy of ["Structure-based", "Fixed Size"] as const) {
    const changed = {
      ...props,
      strategy,
      docIds: ["another-doc"],
      batches: [],
    };
    render(changed);
    runEffects();
    expect(indicator(render(changed)).button.props.color).toBe("success");
    expect(indicator(render(changed)).button.props["aria-busy"]).toBe(false);
    await flush();
  }
  expect(request.mock.calls.filter(([p]) => p === "/discover")).toHaveLength(1);
});
it("reuses successful provider state after remount and retries a failed state on reopening", async () => {
  hooks.effectsEnabled = true;
  vi.useFakeTimers();
  let fail = false;
  request.mockImplementation(async (path) => {
    if (path === "/discover") {
      if (fail) throw Error("OpenAI connection unavailable.");
      return { models: [model] };
    }
    return hooks.seed;
  });
  const remount = () => {
    hooks.effects.forEach((e) => e.cleanup?.());
    hooks.cells = [];
    hooks.effects = [];
    hooks.pending = [];
    render();
    runEffects();
  };
  render();
  runEffects();
  await flush();
  remount();
  expect(indicator().button.props.color).toBe("success");
  await flush();
  expect(request.mock.calls.filter(([p]) => p === "/discover")).toHaveLength(1);
  fail = true;
  indicator().button.props.onClick();
  render();
  runEffects();
  await flush();
  expect(indicator().button.props.color).toBe("error");
  fail = false;
  remount();
  await flush();
  expect(indicator().button.props.color).toBe("success");
  expect(request.mock.calls.filter(([p]) => p === "/discover")).toHaveLength(3);
});
it("checks unknown model availability separately without invalidating a known available model", async () => {
  hooks.effectsEnabled = true;
  vi.useFakeTimers();
  request.mockImplementation(async (path) =>
    path === "/discover" ? { models: [model] } : hooks.seed,
  );
  render();
  runEffects();
  await flush();
  const changed = {
    ...props,
    selectedModel: "text-embedding-3-large" as const,
  };
  render(changed);
  runEffects();
  await flush();
  expect(indicator(render(changed)).button.props.color).toBe("error");
  expect(indicator(render(changed)).tooltip.props.title).toContain(
    "model is unavailable",
  );
  render();
  runEffects();
  await flush();
  expect(indicator().button.props.color).toBe("success");
  expect(request.mock.calls.filter(([p]) => p === "/discover")).toHaveLength(2);
});

it("keeps provider verification green when only Qdrant index readiness fails", async () => {
  generationFixture({ connectionFails: true });
  await flush();
  expect(indicator(render(approvedProps)).button.props.color).toBe("success");
  expect(generate().props.disabled).toBe(true);
  const help = render(approvedProps).find(
    (n) => n.type === Tooltip && n.props.describeChild,
  )!;
  expect(help.props.title).toContain("Qdrant connection unavailable");
  expect(request.mock.calls.filter(([p]) => p === "/discover")).toHaveLength(1);
});
it("coalesces model changes during provider discovery and validates the current model", async () => {
  hooks.effectsEnabled = true;
  vi.useFakeTimers();
  let release!: (value: any) => void;
  request.mockImplementation(async (path) =>
    path === "/discover" ? new Promise((done) => (release = done)) : hooks.seed,
  );
  render();
  runEffects();
  await flush();
  const changed = {
    ...props,
    selectedModel: "text-embedding-3-large" as const,
  };
  render(changed);
  runEffects();
  await flush();
  expect(request.mock.calls.filter(([p]) => p === "/discover")).toHaveLength(1);
  release({ models: [model] });
  await flush();
  expect(indicator(render(changed)).button.props.color).toBe("error");
  expect(indicator(render(changed)).tooltip.props.title).toContain(
    "model is unavailable",
  );
  render();
  runEffects();
  await flush();
  expect(indicator().button.props.color).toBe("success");
});
