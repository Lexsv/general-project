import { useEffect, useRef, useState } from "react";
import {
  Box,
  Button,
  Tooltip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  InputAdornment,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import Close from "@mui/icons-material/Close";
import Search from "@mui/icons-material/Search";
import Add from "@mui/icons-material/Add";
import ExtensionOutlined from "@mui/icons-material/ExtensionOutlined";
import {
  createRegistryFeed,
  type RegistryDraft,
  type RegistryEntry,
  type RegistryResults,
} from "./mcp-registry";
import { loadRegistryIcon, type RegistryIcon } from "./mcp-registry-icon";

function ServerIcon({ icon }: { icon?: RegistryIcon }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!icon) return;
    const controller = new AbortController();
    let localUrl: string | undefined;
    queueMicrotask(async () => {
      if (controller.signal.aborted) return;
      try {
        const blob = await loadRegistryIcon(icon, controller.signal);
        if (controller.signal.aborted) return;
        localUrl = URL.createObjectURL(blob);
        setUrl(localUrl);
      } catch {
        // The generic icon stays visible when the publisher image is unavailable.
      }
    });
    return () => {
      controller.abort();
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [icon]);
  return (
    <Box
      aria-hidden="true"
      sx={{
        width: 46,
        height: 46,
        flexShrink: 0,
        border: "1px solid",
        borderColor: "divider",
        borderRadius: "11px",
        display: "grid",
        placeItems: "center",
        color: "text.secondary",
        bgcolor: "background.paper",
      }}
    >
      {url ? (
        <Box
          component="img"
          src={url}
          alt=""
          onError={() => setUrl("")}
          sx={{ width: 32, height: 32, objectFit: "contain" }}
        />
      ) : (
        <ExtensionOutlined sx={{ fontSize: 26 }} />
      )}
    </Box>
  );
}

function RegistryRow({
  entry,
  showId,
  select,
}: {
  entry: RegistryEntry;
  showId: boolean;
  select: (draft: RegistryDraft) => void;
}) {
  const identity = entry.name === entry.id ? entry.id : entry.name + " (" + entry.id + ")";
  return (
    <Box
      component="li"
      sx={{
        display: "flex",
        alignItems: "center",
        minWidth: 0,
        gap: { xs: 1.25, sm: 1.75 },
        minHeight: 80,
        px: 0.5,
      }}
    >
      <ServerIcon icon={entry.icon} />
      <Tooltip
        describeChild
        title={[entry.id, entry.description].filter(Boolean).join(" · ")}
      >
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography noWrap sx={{ fontWeight: 720, fontSize: 18, letterSpacing: "-.025em" }}>
            {entry.name}
          </Typography>
          {showId && (
            <Typography noWrap variant="caption" display="block">
              {entry.id}
            </Typography>
          )}
          {entry.description && (
            <Typography noWrap sx={{ fontSize: 14, color: "text.secondary" }}>
              {entry.description}
            </Typography>
          )}
        </Box>
      </Tooltip>
      <Tooltip title={identity} describeChild>
        <IconButton
          size="small"
          aria-label={"Add " + identity}
          onClick={() => select(entry.draft)}
          sx={{ width: 34, height: 34, color: "text.primary" }}
        >
          <Add fontSize="small" />
        </IconButton>
      </Tooltip>
    </Box>
  );
}

function RegistryList({ active, search, select }: { active: boolean; search: string; select: (draft: RegistryDraft) => void }) {
  const region = useRef<HTMLDivElement>(null);
  const load = useRef<ReturnType<typeof createRegistryFeed> | undefined>(undefined);
  const [state, setState] = useState<RegistryResults>({ entries: [], loading: true, hasMore: true });
  const tooShort = search !== "" && Array.from(search).length < 3;
  useEffect(() => {
    if (tooShort) return;
    const controller = new AbortController();
    const next = createRegistryFeed(search, controller.signal, setState);
    load.current = next;
    const timer = window.setTimeout(() => void next(), search ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      load.current = undefined;
    };
  }, [search, tooShort]);

  useEffect(() => {
    const el = region.current;
    if (!active || !el || state.loading || state.error || !state.hasMore || tooShort) return;
    // Short or duplicate-only pages may leave no scrollbar. Fill the visible region in that case.
    function fill() {
      if (
        el &&
        (!state.entries.length || el.scrollHeight <= el.clientHeight + 1 ||
          (el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight <= 48))
      )
        void load.current?.();
    }
    const observer = new ResizeObserver(fill);
    observer.observe(el);
    return () => observer.disconnect();
  }, [active, state, tooShort]);

  const counts = new Map<string, number>();
  for (const entry of state.entries) counts.set(entry.name, (counts.get(entry.name) ?? 0) + 1);
  const waiting = state.loading || (!state.entries.length && state.hasMore && !state.error);
  const message = tooShort
    ? "Enter at least 3 characters to search."
    : state.error ||
      (waiting
        ? state.entries.length
          ? "Loading more servers…"
          : "Loading servers…"
        : !state.entries.length
          ? "No servers found."
          : "");
  return (
    <DialogContent
      ref={region}
      role="region"
      aria-label="Registry results"
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        if (active && el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight <= 48) void load.current?.();
      }}
      sx={{
        px: { xs: 1.5, sm: 2.5 },
        pt: 0.5,
        pb: 0,
        mb: { xs: 2, sm: 10 },
        minHeight: 0,
        overscrollBehavior: "contain",
        scrollbarGutter: "stable",
        scrollbarWidth: "thin",
        overflowAnchor: "none",
      }}
    >
      {state.entries.length > 0 && (
        <Box
          component="ul"
          sx={{
            listStyle: "none",
            p: 0,
            m: 0,
            display: "grid",
            gridTemplateColumns: { xs: "minmax(0,1fr)", sm: "repeat(2,minmax(0,1fr))" },
            columnGap: 2,
          }}
        >
          {state.entries.map((entry) => (
            <RegistryRow
              key={entry.id}
              entry={entry}
              select={select}
              showId={entry.name !== entry.id && (counts.get(entry.name) ?? 0) > 1}
            />
          ))}
        </Box>
      )}
      {message && (
        <Stack
          alignItems="center"
          justifyContent="center"
          spacing={1}
          sx={{ py: 2, minHeight: state.entries.length ? 0 : "90%" }}
          role={state.error ? "alert" : "status"}
        >
          {waiting && !tooShort && <CircularProgress size={20} />}
          <Typography variant="body2" color="text.secondary">
            {message}
          </Typography>
          {state.error && <Button onClick={() => void load.current?.(true)}>Retry</Button>}
        </Stack>
      )}
    </DialogContent>
  );
}

export function McpRegistryDialog({
  active,
  close,
  select,
}: {
  active: boolean;
  close: () => void;
  select: (draft: RegistryDraft) => void;
}) {
  const [input, setInput] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const search = input.trim();
  return (
    <Dialog
      open={active}
      keepMounted
      onClose={close}
      aria-labelledby="mcp-registry-title"
      maxWidth={false}
      sx={{
        "& .MuiDialog-container": { pt: { xs: 0, md: "min(11.5vh, 116px)" }, boxSizing: "border-box" },
        "& .MuiBackdrop-root": { backgroundColor: "rgba(19, 26, 49, .42)" },
      }}
      slotProps={{
        transition: { onEntering: () => searchInput.current?.focus({ preventScroll: true }) },
        paper: { sx: { width: 740, height: 544, m: { xs: 1.5, sm: 3 }, maxHeight: "calc(100% - 24px)" } },
      }}
    >
      <DialogTitle
        id="mcp-registry-title"
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          px: { xs: 2, sm: 3.5 },
          pt: 2.25,
          pb: 2,
          fontSize: 25,
          fontWeight: 750,
          letterSpacing: "-.035em",
        }}
      >
        Browse MCP servers
        <IconButton sx={{ color: "text.primary" }} aria-label="Close Browse" onClick={close}>
          <Close />
        </IconButton>
      </DialogTitle>
      <Box sx={{ px: { xs: 2, sm: 3.5 }, pb: 2 }}>
        <TextField
          inputRef={searchInput}
          placeholder="Search servers"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          slotProps={{
            htmlInput: { "aria-label": "Search servers" },
            input: {
              sx: {
                height: 44,
                "& input::placeholder": { color: "text.secondary", opacity: 1 },
                "& .MuiOutlinedInput-notchedOutline": { borderColor: "text.secondary" },
              },
              startAdornment: (
                <InputAdornment position="start">
                  <Search />
                </InputAdornment>
              ),
            },
          }}
        />
      </Box>
      <RegistryList key={search} active={active} search={search} select={select} />
    </Dialog>
  );
}
