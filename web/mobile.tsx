import { useEffect, useRef, useState } from "react";
import {
  Alert,
  BottomNavigation,
  BottomNavigationAction,
  Box,
  Button,
  CircularProgress,
  IconButton,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import ChatOutlined from "@mui/icons-material/ChatOutlined";
import ScienceOutlined from "@mui/icons-material/ScienceOutlined";
import Add from "@mui/icons-material/Add";
import Send from "@mui/icons-material/Send";
import Stop from "@mui/icons-material/Stop";
import { AnswerMarkdown } from "./answer-markdown";
import { readExecutionResponse } from "../shared/execution-stream-client";
import {
  reduceExecution,
  type ExecutionProgress,
} from "../shared/execution-events";

type Message = { role: "user" | "assistant"; text: string };
type Chat = { id: string; title: string };
type Catalog = { chats: Chat[]; agents: { id: string; name: string }[] };
const mode = (): "chat" | "playground" =>
  location.hash === "#playground" ? "playground" : "chat";
async function request(path: string, options?: RequestInit) {
  const response = await fetch("/api/mobile" + path, {
    cache: "no-store",
    redirect: "error",
    ...options,
  });
  if (response.status === 401) location.reload();
  if (!response.ok) throw Error();
  return response;
}
export default function Mobile() {
  const [tab, select] = useState(mode);
  const [catalog, setCatalog] = useState<Catalog>();
  const [agent, pick] = useState("");
  const [chat, open] = useState("");
  const [messages, show] = useState<Message[]>([]);
  const [trial, result] = useState<Message[]>([]);
  const [draft, edit] = useState({ chat: "", playground: "" });
  const [busy, working] = useState(true);
  const [error, fail] = useState("");
  const [delta, update] = useState("");
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const isChat = tab === "chat";
  const list = isChat ? messages : trial;
  const text = draft[tab];
  const disabled = busy || !catalog || (!isChat && !agent);
  useEffect(() => {
    const change = () => {
      if (abort.current) location.hash = tab;
      else select(mode());
    };
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, [tab]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const data: Catalog = await (await request("", { signal })).json();
      if (signal.aborted) return;
      setCatalog(data);
      pick(data.agents[0]?.id ?? "");
      open(data.chats[0]?.id ?? "");
    })()
      .catch(() => {
        if (!signal.aborted) fail("Unable to load workspace.");
      })
      .finally(() => {
        if (!signal.aborted) working(false);
      });
    return () => {
      controller.abort();
      abort.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!chat) {
      show([]);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    working(true);
    show([]);
    request("/chats/" + chat, { signal })
      .then((r) => r.json())
      .then((data) => {
        if (!signal.aborted) show(data.messages);
      })
      .catch(() => {
        if (!signal.aborted) fail("Unable to restore conversation.");
      })
      .finally(() => {
        if (!signal.aborted) working(false);
      });
    return () => controller.abort();
  }, [chat]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest" });
  }, [list, delta]);
  async function submit() {
    const question = text.trim();
    if (!question || disabled || abort.current) return;
    const controller = new AbortController();
    abort.current = controller;
    working(true);
    fail("");
    update("");
    const post = (path: string, body: object) =>
      request(path, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify(body),
      });
    let id = chat;
    try {
      if (isChat && !id) {
        const created: Chat = await (
          await post("/chats", { title: question.slice(0, 60) })
        ).json();
        id = created.id;
        setCatalog((c) => c && { ...c, chats: [created, ...c.chats] });
      }
      let progress: ExecutionProgress | undefined;
      const response = await readExecutionResponse(
        await post(
          isChat ? "/chats/" + id : "/playground",
          isChat ? { question } : { question, agentId: agent },
        ),
        {
          signal: controller.signal,
          onEvent(event) {
            progress = reduceExecution(progress, event);
            update(progress.text);
          },
        },
      );
      if (!response.ok) throw Error();
      const data = await response.json();
      if (isChat) show(data.messages);
      else
        result([
          { role: "user", text: question },
          { role: "assistant", text: data.answer },
        ]);
      edit((previous) => ({ ...previous, [tab]: "" }));
    } catch {
      if (!controller.signal.aborted)
        fail("Request interrupted. Check saved results before trying again.");
    } finally {
      if (isChat && id !== chat) open(id);
      abort.current = null;
      working(false);
      update("");
    }
  }
  const choices = isChat ? catalog?.chats : catalog?.agents;
  return (
    <Stack
      sx={{
        height: "100dvh",
        maxWidth: 680,
        mx: "auto",
        bgcolor: "background.paper",
      }}
    >
      <Stack
        spacing={1.5}
        sx={{ p: 2, borderBottom: 1, borderColor: "divider" }}
      >
        <Typography variant="h5">{isChat ? "Chat" : "Playground"}</Typography>
        <Stack direction="row" alignItems="center" spacing={1}>
          <TextField
            select
            size="small"
            fullWidth
            disabled={busy || !choices?.length}
            label={isChat ? "Conversation" : "Agent"}
            value={isChat ? chat : agent}
            onChange={(e) => {
              fail("");
              if (isChat) open(e.target.value);
              else {
                pick(e.target.value);
                result([]);
              }
            }}
          >
            <MenuItem value="">
              {isChat ? "New conversation" : "Select an agent"}
            </MenuItem>
            {choices?.map((item) => (
              <MenuItem key={item.id} value={item.id}>
                {"title" in item ? item.title : item.name}
              </MenuItem>
            ))}
          </TextField>
          {isChat && (
            <IconButton
              aria-label="New conversation"
              color="primary"
              disabled={busy}
              onClick={() => {
                open("");
                edit({ ...draft, chat: "" });
                fail("");
              }}
            >
              <Add />
            </IconButton>
          )}
        </Stack>
      </Stack>
      <Stack
        spacing={2}
        sx={{
          flex: 1,
          minHeight: 0,
          overflow: "auto",
          p: 2,
          overflowWrap: "anywhere",
        }}
      >
        {error && (
          <Alert
            severity="error"
            action={<Button onClick={() => location.reload()}>Reload</Button>}
          >
            {error}
          </Alert>
        )}
        {!busy && !list.length && (
          <Typography color="text.secondary">
            {isChat
              ? "Start a conversation with your assistant."
              : agent
                ? "Test a prompt with the selected agent. Each run is independent."
                : "No agents approved for this device."}
          </Typography>
        )}
        {list.map((m, i) => (
          <Box
            key={i}
            sx={{
              alignSelf: m.role === "user" ? "flex-end" : "flex-start",
              maxWidth: "95%",
            }}
          >
            {m.role === "user" ? (
              <Paper
                elevation={0}
                sx={{
                  px: 2,
                  py: 1,
                  bgcolor: "action.selected",
                  whiteSpace: "pre-wrap",
                }}
              >
                {m.text}
              </Paper>
            ) : (
              <AnswerMarkdown text={m.text} />
            )}
          </Box>
        ))}
        {abort.current && <Typography alignSelf="flex-end">{text}</Typography>}
        {delta ? (
          <AnswerMarkdown text={delta} />
        ) : (
          busy && <CircularProgress aria-label="Working" size={20} />
        )}
        <div ref={bottom} />
      </Stack>
      <Stack
        component="form"
        direction="row"
        alignItems="center"
        sx={{ px: 2, py: 1, gap: 1 }}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <TextField
          size="small"
          multiline
          maxRows={4}
          fullWidth
          label={isChat ? "Message" : "Prompt"}
          value={text}
          disabled={disabled}
          slotProps={{ htmlInput: { maxLength: 8000 } }}
          onChange={(e) => edit({ ...draft, [tab]: e.target.value })}
        />
        {abort.current ? (
          <IconButton
            key="stop"
            aria-label="Stop"
            onClick={() => abort.current?.abort()}
          >
            <Stop />
          </IconButton>
        ) : (
          <IconButton
            key="send"
            aria-label="Send"
            color="primary"
            type="submit"
            disabled={disabled || !text.trim()}
          >
            <Send />
          </IconButton>
        )}
      </Stack>
      <BottomNavigation
        component="nav"
        aria-label="Mobile"
        showLabels
        value={tab}
        onChange={(_, next) => {
          location.hash = next;
          fail("");
        }}
        sx={{ borderTop: 1, borderColor: "divider", flexShrink: 0 }}
      >
        <BottomNavigationAction
          disabled={busy}
          label="Chat"
          value="chat"
          icon={<ChatOutlined />}
        />
        <BottomNavigationAction
          disabled={busy}
          label="Playground"
          value="playground"
          icon={<ScienceOutlined />}
        />
      </BottomNavigation>
    </Stack>
  );
}
