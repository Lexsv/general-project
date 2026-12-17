import { admissionMessages } from "../shared/execution-policy";
import { useEffect, useRef, useState } from "react";
import { readExecutionResponse } from "../shared/execution-stream-client";
import {
  reduceExecution,
  type ExecutionProgress,
} from "../shared/execution-events";

type Message = { role: "user" | "assistant"; text: string };
type Catalog = {
  chats: { id: string; title: string }[];
  agents: { id: string; name: string }[];
};
export type SavedTrials = {
  configuration: { model: string; provider: string; maxTokens: number };
  items: {
    cursor: number;
    experiment: string;
    started: number;
    question: string;
    answer: string;
  }[];
  next: number | null;
};
type Trial = {
  notice?: string;
  agent: string;
  question: string;
  answer: string;
  status: "Running" | "Run complete" | "Stopped" | "Run interrupted";
};
class ConversationDenied extends Error {}
class AdmissionLimit extends Error {}
async function checkLimit(response: Response) {
  const data = await response.json().catch(() => null);
  if (typeof data?.limitCode === "string" && Object.hasOwn(admissionMessages, data.limitCode))
    throw new AdmissionLimit(admissionMessages[data.limitCode as keyof typeof admissionMessages]);
}

type Pending = { question: string; count: number; stopped: boolean };
type History = "loading" | "ready" | "failed" | "check";
const mode = () =>
  location.hash.startsWith("#playground") ? "playground" : "chat";

export function useMobileWorkspace(end: () => void, refresh: () => void) {
  const [tab, select] = useState(mode);
  const [catalog, setCatalog] = useState<Catalog>();
  const [chat, setChat] = useState("");
  const [agent, setAgent] = useState("");
  const selectedId = useRef("");
  const catalogRequest = useRef(0);
  const appliedCatalog = useRef(0);
  const experiment = useRef<AbortController | null>(null);
  const [messages, show] = useState<Message[]>([]);
  const [history, setHistory] = useState<History>("loading");
  const [notice, say] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const pending = useRef(new Map<string, Pending>());
  const [trial, result] = useState<Trial>();
  const [confirmed, keep] = useState<Trial>();
  const [running, working] = useState(false);
  const [delta, update] = useState("");
  const read = useRef<AbortController | null>(null);
  const active = useRef<AbortController | null>(null);
  const isChat = tab === "chat";
  const key = isChat ? chat : "playground";
  const text = drafts[key] ?? "";
  const edit = (value: string) => setDrafts((d) => ({ ...d, [key]: value }));
  const selected = catalog?.agents.find((a) => a.id === agent);
  const disabled =
    !catalog || running || (isChat ? history !== "ready" : !selected);
  const title =
    catalog?.chats.find((c) => c.id === chat)?.title ?? "New conversation";
  async function request(path: string, signal: AbortSignal, body?: object) {
    const r = await fetch("/api/mobile" + path, {
      cache: "no-store",
      redirect: "error",
      signal,
      ...(body
        ? {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "text/event-stream",
            },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (r.status === 401) end();
    if (r.status === 403) {
      if (body) await checkLimit(r);
      if (path.startsWith("/chats/")) throw new ConversationDenied();
      refresh();
    }
    if (!r.ok) throw Error();
    return r;
  }
  function selectAgent(id: string) {
    selectedId.current = id;
    setAgent(id);
    result(undefined);
    keep(undefined);
  }
  // A pending Chat read may finish after the user has selected or run an agent.
  async function loadCatalog(signal: AbortSignal) {
    const sequence = ++catalogRequest.current;
    const data: Catalog = await (await request("", signal)).json();
    if (signal.aborted || sequence <= appliedCatalog.current) return;
    const initial = appliedCatalog.current === 0;
    appliedCatalog.current = sequence;
    setCatalog(data);
    if (initial) selectAgent(data.agents[0]?.id ?? "");
    else if (
      selectedId.current &&
      !data.agents.some((a) => a.id === selectedId.current)
    ) {
      selectAgent("");
      setDrafts((d) => ({ ...d, playground: "" }));
      if (experiment.current) {
        experiment.current.abort();
        update("");
      }
    }
    return data;
  }
  async function refreshChats(signal: AbortSignal) {
    try {
      await loadCatalog(signal);
    } catch {
      // Keep the last permitted list offline. request handles authorization loss.
    }
  }
  // A deleted chat invalidates its own transcript and draft, never a parallel trial.
  async function discardChat(id: string, signal: AbortSignal, data?: Catalog) {
    pending.current.delete(id);
    setDrafts((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    setCatalog(
      (c) =>
        c && {
          ...c,
          chats: data?.chats ?? c.chats.filter((x) => x.id !== id),
        },
    );
    show([]);
    setChat("");
    say(
      "Conversation unavailable. Select another conversation or start a new one.",
    );
    if (!data) {
      setHistory("loading");
      await refreshChats(AbortSignal.any([signal, AbortSignal.timeout(10000)]));
    }
    if (!signal.aborted || active.current?.signal === signal)
      setHistory("ready");
  }
  // A selection owns its read and its draft. No previous transcript survives a switch.
  async function open(id?: string) {
    if (active.current) return;
    read.current?.abort();
    const c = new AbortController();
    read.current = c;
    show([]);
    say("");
    setHistory("loading");
    try {
      if (id === undefined || (id === "" && pending.current.has(""))) {
        const data = await loadCatalog(c.signal);
        if (!data) return;
        id ??= data.chats[0]?.id ?? "";
      }
      setChat(id);
      const rows: Message[] = id
        ? (await (await request("/chats/" + id, c.signal)).json()).messages
        : [];
      if (c.signal.aborted) return;
      show(rows);
      const previous = pending.current.get(id);
      if (previous) {
        pending.current.delete(id);
        if (
          rows
            .slice(previous.count)
            .some((m) => m.role === "user" && m.text === previous.question)
        ) {
          const confirmed = id;
          setDrafts((d) => ({ ...d, [confirmed]: "" }));
          say("Message confirmed in saved history.");
        } else say("No matching message found. Review before sending again.");
      }
      setHistory("ready");
    } catch (error) {
      if (c.signal.aborted) return;
      if (id && error instanceof ConversationDenied) {
        await discardChat(id, c.signal);
      } else setHistory("failed");
    } finally {
      if (read.current === c) read.current = null;
    }
  }
  useEffect(() => {
    void open();
    let current = mode();
    const change = () => {
      if (active.current) window.history.replaceState(null, "", "#" + current);
      else {
        current = mode();
        select(current);
      }
    };
    window.addEventListener("hashchange", change);
    return () => {
      window.removeEventListener("hashchange", change);
      read.current?.abort();
      active.current?.abort();
    };
  }, []);
  async function savedTrials(
    signal: AbortSignal,
    before?: number,
  ): Promise<SavedTrials> {
    const params = new URLSearchParams({ agentId: agent });
    if (before !== undefined) params.set("before", String(before));
    return (await request("/playground?" + params, signal)).json();
  }
  function choose(id: string) {
    if (isChat) void open(id);
    else if (id !== agent && catalog?.agents.some((a) => a.id === id))
      selectAgent(id);
  }
  async function submit() {
    const question = text.trim();
    if (!question || disabled || active.current || (isChat && read.current))
      return;
    const controller = new AbortController();
    active.current = controller;
    if (!isChat) experiment.current = controller;
    const withdrawn = () => !isChat && selectedId.current !== agent;
    const signal = controller.signal;
    working(true);
    update("");
    say("");
    let id = chat;
    const trialInfo = { question, agent: selected?.name ?? "" };
    if (!isChat) result({ ...trialInfo, answer: "", status: "Running" });
    try {
      if (isChat && !id) {
        const created = await (
          await request("/chats", signal, { title: question.slice(0, 60) })
        ).json();
        id = created.id;
        setCatalog((c) => c && { ...c, chats: [created, ...c.chats] });
        setDrafts((d) => ({ ...d, "": "", [id]: text }));
        setChat(id);
      }
      let progress: ExecutionProgress | undefined;
      const response = await readExecutionResponse(
        await request(
          isChat ? "/chats/" + id : "/playground",
          signal,
          isChat ? { question } : { question, agentId: agent },
        ),
        {
          signal,
          onEvent(event) {
            if (withdrawn()) return;
            progress = reduceExecution(progress, event);
            update(progress.text);
          },
        },
      );
      // A stream can report an authorization failure after HTTP headers were sent.
      if (response.status === 401) return end();
      if (response.status === 403) {
        await checkLimit(response);
        if (isChat) throw new ConversationDenied();
        return refresh();
      }
      if (!response.ok) throw Error();
      const data = await response.json();
      if (withdrawn()) return;
      if (isChat) show(data.messages);
      else {
        const complete: Trial = {
          ...trialInfo,
          answer: data.answer,
          status: "Run complete",
        };
        result(complete);
        keep(complete);
      }
      setDrafts((d) => ({ ...d, [isChat ? id : "playground"]: "" }));
    } catch (error) {
      if (withdrawn()) return;
      if (error instanceof AdmissionLimit) {
        if (isChat) say(error.message);
        else result({...trialInfo, status:"Run interrupted", answer:"", notice:error.message});
        return;
      }
      if (isChat && id && error instanceof ConversationDenied) {
        await discardChat(id, signal);
        return;
      }
      if (isChat) {
        pending.current.set(id, {
          question,
          count: messages.length,
          stopped: signal.aborted,
        });
        setHistory("check");
      } else
        result({
          ...trialInfo,
          status: signal.aborted ? "Stopped" : "Run interrupted",
          answer: "",
        });
      // A cancelled SSE terminal may indicate a revoked grant. Only retry a read.
      if (!signal.aborted) {
        try {
          const data = await loadCatalog(
            AbortSignal.any([signal, AbortSignal.timeout(10000)]),
          );
          if (data && isChat && id && !data.chats.some((x) => x.id === id))
            await discardChat(id, signal, data);
        } catch {
          /* The draft stays in memory while offline. */
        }
      }
    } finally {
      experiment.current = null;
      active.current = null;
      working(false);
      update("");
    }
  }
  return {
    refreshChats,
    savedTrials,
    tab,
    isChat,
    catalog,
    chat,
    agent,
    title,
    selected,
    choose,
    open,
    history,
    notice,
    stopped: pending.current.get(chat)?.stopped,
    messages,
    trial,
    confirmed,
    text,
    edit,
    disabled,
    running,
    delta,
    submit,
    stop: () => active.current?.abort(),
  };
}
