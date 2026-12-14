import { Box, Stack, Tooltip } from "@mui/material";
import Stream from "@mui/icons-material/Stream";
import Visibility from "@mui/icons-material/Visibility";
import VisibilityOff from "@mui/icons-material/VisibilityOff";
import type { McpConnection, McpTool } from "./mcp-connections";

export function AsyncEvents({
  connection: c,
  tool,
}: {
  connection: McpConnection;
  tool: McpTool;
}) {
  const watching = tool.watchAttachedChats;
  const stream = c.sseActive
    ? "SSE stream open"
    : c.sseActive === false
      ? "no open SSE stream"
      : "live SSE state unknown";
  const observation =
    c.sseObserved === true
      ? "SSE previously observed"
      : c.sseObserved === false
        ? "standalone SSE GET returned 405"
        : "SSE availability unverified";
  const facts = [
    {
      Icon: Stream,
      color:
        c.error === "transport"
          ? "error.main"
          : c.sseActive
            ? "success.main"
            : c.sseActive === false && c.sseObserved != null
              ? "text.secondary"
              : "warning.main",
      title:
        stream +
        " · " +
        observation +
        (c.error === "transport"
          ? " · last discovery failed at transport"
          : ""),
    },
    {
      Icon: watching === false ? VisibilityOff : Visibility,
      color:
        watching == null
          ? "warning.main"
          : watching
            ? "success.main"
            : "text.secondary",
      title:
        "Automatic Resource Watching · " +
        (watching == null
          ? "saved setting unknown"
          : watching
            ? "enabled for attached chats"
            : "disabled for attached chats") +
        (!watching && tool.watchEnabled
          ? " · a separate scoped watch grant exists"
          : ""),
    },
  ];
  return (
    <Stack
      direction="row"
      alignItems="center"
      spacing={0.5}
      aria-label="SSE and watching status"
    >
      {facts.map(({ Icon, color, title }) => (
        <Tooltip title={title} key={title}>
          <Box
            component="span"
            role="img"
            tabIndex={0}
            aria-label={title}
            sx={{ display: "inline-flex", color }}
          >
            <Icon sx={{ fontSize: 18 }} />
          </Box>
        </Tooltip>
      ))}
    </Stack>
  );
}
