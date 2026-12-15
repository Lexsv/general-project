import { memo, useLayoutEffect, useEffect, useRef, useState } from "react";
import {
  BottomNavigation,
  BottomNavigationAction,
  Button,
  ButtonBase,
  IconButton,
  TextField,
  CircularProgress,
  Drawer,
  ListItemButton,
} from "@mui/material";
import ChatOutlined from "@mui/icons-material/ChatOutlined";
import ScienceOutlined from "@mui/icons-material/ScienceOutlined";
import AutoAwesomeOutlined from "@mui/icons-material/AutoAwesomeOutlined";
import Add from "@mui/icons-material/Add";
import Check from "@mui/icons-material/Check";
import Close from "@mui/icons-material/Close";
import ExpandMore from "@mui/icons-material/ExpandMore";
import PlayArrowOutlined from "@mui/icons-material/PlayArrowOutlined";
import Send from "@mui/icons-material/SendOutlined";
import Stop from "@mui/icons-material/Stop";
import { AnswerMarkdown } from "./answer-markdown";
import { useMobileWorkspace } from "./mobile-workspace";
import "./mobile.css";

const Reply = memo(function Reply({
  text,
  name = "Assistant",
}: {
  text: string;
  name?: string;
}) {
  return (
    <article className="answer" aria-label={name}>
      <strong className="sender">
        <AutoAwesomeOutlined />
        {name}
      </strong>
      <AnswerMarkdown text={text} />
    </article>
  );
});
function Question({ text }: { text: string }) {
  return (
    <div className="bubble" role="group" aria-label="You">
      {text}
    </div>
  );
}
export default function Mobile(props: {
  end: () => void;
  refresh: () => void;
}) {
  const w = useMobileWorkspace(props.end, props.refresh);
  const { isChat, chat, agent, catalog, history: phase, running, trial } = w;
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    if (!sheet || !isChat) return;
    const controller = new AbortController();
    void w.refreshChats(controller.signal);
    return () => controller.abort();
  }, [sheet, isChat]);
  const picker = useRef<HTMLButtonElement>(null);
  const lane = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const close = () => {
    if (window.history.state?.mobileSheet) window.history.back();
    else setSheet(false);
  };
  useEffect(() => {
    const pop = () => setSheet(false);
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  useLayoutEffect(() => {
    follow.current = true;
  }, [chat, isChat, agent]);
  useLayoutEffect(() => {
    const el = lane.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [w.delta, w.messages, trial, phase, isChat, running]);
  const name = isChat ? w.title : (w.selected?.name ?? "No approved agents");
  const options = isChat ? catalog?.chats : catalog?.agents;
  const label = isChat ? "Conversations" : "Select an agent";
  const loading = phase === "loading" && (isChat || !catalog);
  const unavailable = !catalog && !loading;
  const locked = running || loading;
  const status = loading
    ? "Loading conversation…"
    : running
      ? isChat
        ? "Generating reply"
        : "Running experiment"
      : isChat
        ? w.notice
        : trial?.status;
  return (
    <main className="gp-mobile workspace">
      <header className={isChat ? "chat-title" : "experiment"}>
        {!isChat && <h1>Playground</h1>}
        <ButtonBase
          className="picker"
          ref={picker}
          aria-haspopup="dialog"
          aria-expanded={sheet}
          aria-label={label + ", " + name}
          disabled={locked || !options?.length}
          onClick={() => {
            window.history.pushState({ mobileSheet: true }, "", location.href);
            setSheet(true);
          }}
        >
          {!isChat && <ScienceOutlined color="primary" />}
          <span>
            <small>{isChat ? label : "Agent"}</small>
            <strong>{name}</strong>
          </span>
          <ExpandMore />
        </ButtonBase>
        {isChat && (
          <IconButton
            className="new"
            aria-label="New conversation"
            disabled={locked || !catalog}
            onClick={() => w.choose("")}
          >
            <Add />
          </IconButton>
        )}
      </header>
      <Drawer
        anchor="bottom"
        open={sheet}
        onClose={close}
        slotProps={{
          paper: {
            role: "dialog",
            "aria-labelledby": "selection-title",
            className: "gp-mobile sheet",
          },
          transition: { onExited: () => picker.current?.focus() },
        }}
      >
        <div className="grip" />
        <div className="sheet-title">
          <h2 id="selection-title">{label}</h2>
          <IconButton aria-label="Close" onClick={close}>
            <Close />
          </IconButton>
        </div>
        {!isChat && <p>Only agents approved for this device appear here.</p>}
        <div className="rows">
          {options?.map((item) => {
            const current = item.id === (isChat ? chat : agent);
            return (
              <ListItemButton
                component="button"
                key={item.id}
                selected={current}
                aria-current={current}
                onClick={() => {
                  close();
                  w.choose(item.id);
                }}
              >
                {isChat ? <ChatOutlined /> : <ScienceOutlined />}
                <span>{"title" in item ? item.title : item.name}</span>
                {current && <Check color="primary" />}
              </ListItemButton>
            );
          })}
        </div>
      </Drawer>
      <section
        className="lane"
        aria-label={isChat ? "Conversation" : "Experiment"}
        ref={lane}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current =
            el.scrollHeight - el.clientHeight - el.scrollTop <= 48;
        }}
      >
        {isChat
          ? w.messages.map((m, i) =>
              m.role === "user" ? (
                <Question key={i} text={m.text} />
              ) : (
                <Reply key={i} text={m.text} />
              ),
            )
          : trial && <Question text={trial.question} />}
        {running && isChat && <Question text={w.text} />}
        {!locked &&
          catalog &&
          (isChat ? !w.messages.length && phase === "ready" : !trial) && (
            <p className="hint">
              {isChat
                ? "Start a conversation with your assistant."
                : agent
                  ? "Test a question with the selected agent. Each run is independent."
                  : "No agents approved for this device. Ask your server owner for access."}
            </p>
          )}
        <div
          role="status"
          className={status === "Run complete" ? "outcome complete" : "outcome"}
        >
          {(loading || running) && <CircularProgress size={16} />}
          {status === "Run complete" && <Check />}
          {status}
        </div>
        {running && w.delta ? (
          <Reply text={w.delta} name={isChat ? "Assistant" : trial?.agent} />
        ) : (
          !isChat &&
          trial &&
          (trial.answer ? (
            <Reply name={trial.agent} text={trial.answer} />
          ) : (
            <strong className="sender">{trial.agent}</strong>
          ))
        )}
        {!isChat &&
          trial &&
          !running &&
          trial.status !== "Run complete" &&
          w.confirmed && (
            <section aria-label="Last completed experiment">
              <p className="hint">Last completed experiment</p>
              <Question text={w.confirmed.question} />
              <Reply name={w.confirmed.agent} text={w.confirmed.answer} />
            </section>
          )}
        {(unavailable ||
          (isChat && (phase === "failed" || phase === "check"))) &&
          !running && (
            <div role="alert" className="recovery">
              {phase === "check"
                ? w.stopped
                  ? "Stopped. Check saved messages before sending again."
                  : "Delivery unconfirmed. Check saved messages before sending again."
                : unavailable
                  ? "Unable to load workspace."
                  : "Unable to load this conversation."}
              <Button onClick={() => void w.open(catalog ? chat : undefined)}>
                {phase === "check" ? "Check conversation" : "Retry loading"}
              </Button>
            </div>
          )}
      </section>
      <form
        className={isChat ? "compose" : "compose experiment-form"}
        onSubmit={(e) => {
          e.preventDefault();
          if (!running) void w.submit();
        }}
      >
        <TextField
          multiline
          fullWidth
          maxRows={4}
          placeholder={isChat ? "Message" : "Experiment question"}
          value={w.text}
          disabled={w.disabled && !running}
          slotProps={{
            htmlInput: {
              maxLength: 8000,
              "aria-label": isChat ? "Message" : "Experiment question",
            },
            input: { readOnly: running },
          }}
          onChange={(e) => w.edit(e.target.value)}
        />
        <Button
          key={running ? "stop" : "send"}
          variant="contained"
          color={running ? "error" : "primary"}
          disabled={!running && (w.disabled || !w.text.trim())}
          type={running ? "button" : "submit"}
          onClick={running ? w.stop : undefined}
          aria-label={running ? "Stop" : isChat ? "Send" : "Run experiment"}
        >
          {running ? <Stop /> : isChat ? <Send /> : <PlayArrowOutlined />}
          {!isChat && (running ? "Stop" : "Run experiment")}
        </Button>
      </form>
      <BottomNavigation
        component="nav"
        aria-label="Mobile"
        showLabels
        value={w.tab}
        onChange={(_, next) => {
          location.hash = next;
        }}
      >
        <BottomNavigationAction
          disabled={locked}
          aria-current={isChat ? "page" : undefined}
          label="Chat"
          value="chat"
          icon={<ChatOutlined />}
        />
        <BottomNavigationAction
          disabled={locked}
          aria-current={!isChat ? "page" : undefined}
          label="Playground"
          value="playground"
          icon={<ScienceOutlined />}
        />
      </BottomNavigation>
    </main>
  );
}
