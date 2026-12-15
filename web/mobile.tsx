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
import { useMobileWorkspace } from "./mobile-workspace";
export default function Mobile({
  end,
  refresh,
}: {
  end: () => void;
  refresh: () => void;
}) {
  const {
    tab,
    isChat,
    catalog,
    chat,
    agent,
    messages,
    trial,
    text,
    edit,
    disabled,
    history,
    notice,
    stopped,
    open,
    choose,
    running,
    delta,
    submit,
    stop,
  } = useMobileWorkspace(end, refresh);
  const busy = running || history === "loading";
  const list = isChat
    ? messages
    : trial
      ? [
          { role: "user", text: trial.question },
          { role: "assistant", text: trial.answer },
        ]
      : [];
  const error =
    !catalog || (isChat && history === "failed")
      ? "Unable to restore conversation."
      : isChat && history === "check"
        ? stopped
          ? "Stopped"
          : "Delivery unconfirmed"
        : "";
  const bottom = useRef<HTMLDivElement>(null);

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
            onChange={(e) => choose(e.target.value)}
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
        {notice}
        {error && (
          <Alert
            severity="error"
            action={
              <Button onClick={() => open(catalog ? chat : undefined)}>
                Check conversation
              </Button>
            }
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
        {running && <Typography alignSelf="flex-end">{text}</Typography>}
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
          onChange={(e) => edit(e.target.value)}
        />
        {running ? (
          <IconButton key="stop" aria-label="Stop" onClick={() => stop()}>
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
