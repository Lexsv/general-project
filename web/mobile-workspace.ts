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
type Trial = {
  agent: string;
  question: string;
  answer: string;
  status: "Running" | "Run complete" | "Stopped" | "Run interrupted";
};
type Pending = { question: string; count: number; stopped: boolean };
type History = "loading" | "ready" | "failed" | "check";
const mode = () =>
  location.hash.startsWith("#playground") ? "playground" : "chat";

export function useMobileWorkspace(end: () => void, refresh: () => void) {
  const [tab, select] = useState(mode);
  const [catalog, setCatalog] = useState<Catalog>();
  const [chat, setChat] = useState("");
  const [agent, setAgent] = useState("");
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
  const disabled =
    !catalog || running || (isChat ? history !== "ready" : !agent);
  const selected = catalog?.agents.find((a) => a.id === agent);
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
    if (r.status === 403) refresh();
    if (!r.ok) throw Error();
    return r;
  }
  // Refresh the shared list when the picker opens without resetting an unsent draft.
  async function refreshChats(signal: AbortSignal) {
    try {
      const data: Catalog = await (await request("", signal)).json();
      if (!signal.aborted) setCatalog((c) => c && { ...c, chats: data.chats });
    } catch {
      // Keep the last permitted list offline. request handles authorization loss.
    }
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
        const data: Catalog = await (await request("", c.signal)).json();
        if (c.signal.aborted) return;
        setCatalog(data);
        setAgent(data.agents[0]?.id ?? "");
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
    } catch {
      if (!c.signal.aborted) setHistory("failed");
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
  function choose(id: string) {
    if (isChat) void open(id);
    else if (id !== agent) {
      setAgent(id);
      result(undefined);
      keep(undefined);
    }
  }
  async function submit() {
    const question = text.trim();
    if (!question || disabled || active.current || read.current) return;
    const controller = new AbortController();
    active.current = controller;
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
            progress = reduceExecution(progress, event);
            update(progress.text);
          },
        },
      );
      if (!response.ok) throw Error();
      const data = await response.json();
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
    } catch {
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
          const data: Catalog = await (
            await request(
              "",
              AbortSignal.any([signal, AbortSignal.timeout(10000)]),
            )
          ).json();
          if (
            (isChat && id && !data.chats.some((x) => x.id === id)) ||
            (!isChat && !data.agents.some((x) => x.id === agent))
          )
            refresh();
        } catch {
          /* The draft stays in memory while offline. */
        }
      }
    } finally {
      active.current = null;
      working(false);
      update("");
    }
  }
  return {
    refreshChats,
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
