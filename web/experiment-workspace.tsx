import { useEffect, useRef, useState, type SetStateAction } from "react";
import { Alert, Button } from "@mui/material";
import {
  emptyExperimentWorkspace,
  type ExperimentWorkspace,
  type Experiment,
} from "../shared/experiment-contract";
import { ExperimentWriter, restoreExperimentWorkspace } from "./experiment-api";
import type { Run } from "../shared/models";
const selectionKey = "expert-lab:experiment-selection:v1";
export function useExperimentWorkspace(
  initial: Partial<ExperimentWorkspace> = {},
) {
  const [workspace, setWorkspace] = useState<ExperimentWorkspace>(() => ({
    ...emptyExperimentWorkspace(),
    ...initial,
  }));
  const [runs, setRuns] = useState<Run[]>([]),
    [historicalRuns, setHistoricalRuns] = useState<Run[]>([]),
    [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(0),
    [error, setError] = useState("");
  const writer = useRef<ExperimentWriter | undefined>(undefined);
  const current = useRef(workspace);
  current.current = workspace;
  const savedWorkspace = useRef("");
  const [dirty, setDirty] = useState(false);
  const apply = (record: Experiment) => {
    writer.current = new ExperimentWriter(
      record.id,
      record.revision,
      record.runs,
    );
    savedWorkspace.current = JSON.stringify(record.workspace);
    setWorkspace(record.workspace);
    current.current = record.workspace;
    setRuns(record.runs.map((r) => r.run));
    setSelected(record.id);
    setError("");
    setDirty(false);
    try {
      localStorage.setItem(selectionKey, record.id);
    } catch {
      /* Selection is convenience only; records remain in SQLite. */
    }
  };
  const applyRestored = (restored: Awaited<ReturnType<typeof restoreExperimentWorkspace>>) => {
    apply(restored.current);
    setHistoricalRuns(restored.history);
  };
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        let id = "";
        try {
          id = localStorage.getItem(selectionKey) ?? "";
        } catch {}
        const restored = await restoreExperimentWorkspace(current.current, id);
        if (live) {
          applyRestored(restored);
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, []);
  const perform = async <T,>(action: () => Promise<T>) => {
    setSaving((n) => n + 1);
    try {
      const value = await action();
      // A successful checkpoint must not hide another still-unsaved operation.
      if (!writer.current?.dirty) setError("");
      setDirty(writer.current?.dirty ?? false);
      return value;
    } catch (e) {
      setError((e as Error).message);
      setDirty(true);
      throw e;
    } finally {
      setSaving((n) => n - 1);
    }
  };
  useEffect(() => {
    if (
      !selected ||
      loading ||
      JSON.stringify(workspace) === savedWorkspace.current
    )
      return;
    setDirty(true);
    const assignedWriter = writer.current!;
    const timer = setTimeout(() => {
      const text = JSON.stringify(workspace);
      void perform(() => assignedWriter.saveWorkspace(workspace))
        .then(() => {
          if (writer.current === assignedWriter) savedWorkspace.current = text;
        })
        .catch(() => {});
    }, 200);
    return () => clearTimeout(timer);
  }, [workspace, selected, loading]);
  useEffect(() => {
    const prevent = (e: BeforeUnloadEvent) => {
      if (dirty || saving || writer.current?.dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty, saving]);
  const flush = async () => {
    if (!writer.current)
      throw Error("The durable workspace is still loading. Please retry.");
    const value = current.current;
    await perform(async () => {
      await writer.current!.saveWorkspace(value);
      await writer.current!.retry();
    });
    savedWorkspace.current = JSON.stringify(value);
  };
  return {
    workspace,
    runs,
    setRuns,
    historicalRuns,
    selected,
    loading,
    saving,
    dirty,
    error,
    field:
      <K extends keyof ExperimentWorkspace>(key: K) =>
      (value: SetStateAction<ExperimentWorkspace[K]>) =>
        setWorkspace((w) => ({
          ...w,
          [key]:
            typeof value === "function"
              ? (
                  value as (v: ExperimentWorkspace[K]) => ExperimentWorkspace[K]
                )(w[key])
              : value,
        })),
    flush,
    checkpoint: (run: Run) =>
      perform(() => {
        if (!writer.current) throw Error("Workspace is still loading.");
        if (historicalRuns.some((saved) => saved.id === run.id))
          throw Error("Historical results are read-only.");
        return writer.current.saveRun(run);
      }),
    retry: () =>
      perform(async () => {
        if (writer.current) await writer.current.retry();
        else {
          let id = "";
          try {
            id = localStorage.getItem(selectionKey) ?? "";
          } catch {}
          const restored = await restoreExperimentWorkspace(
            current.current,
            id,
          );
          applyRestored(restored);
        }
      }),
    clear: async () => {
      await perform(async () => {
        if (!writer.current) throw Error("Workspace is still loading.");
        await writer.current.clearRuns();
        setRuns([]);
      });
    },
    deleteRun: async (id: string) => {
      await perform(async () => {
        if (!writer.current) throw Error("Workspace not loaded.");
        await writer.current.deleteRun(id);
        setRuns((runs) => runs.filter((run) => run.id !== id));
      });
    },
  };
}
export function ExperimentPersistenceNotice({
  state,
}: {
  state: ReturnType<typeof useExperimentWorkspace>;
}) {
  if (!state.error) return null;
  return (
    <Alert
      severity="error"
      action={
        <Button
          disabled={!!state.saving}
          onClick={() => void state.retry().catch(() => {})}
        >
          Retry saving
        </Button>
      }
    >
      {state.error}
    </Alert>
  );
}
