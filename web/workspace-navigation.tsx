import { useEffect, createContext, useContext, useState, type ReactNode } from "react";
import {
  Badge,
  Box,
  IconButton,
  Tab,
  Tabs,
  Tooltip,
  Typography,
} from "@mui/material";
import type { SvgIconComponent } from "@mui/icons-material";
import ScienceOutlined from "@mui/icons-material/ScienceOutlined";
import MenuOpenOutlined from "@mui/icons-material/MenuOpenOutlined";
import MenuOutlined from "@mui/icons-material/MenuOutlined";
import type { TabProps, TabsProps } from "@mui/material";
import { createPortal } from "react-dom";
import { GrandFinale } from "./grand-finale/GrandFinale";
import { NotificationCenter } from "./notification-center";
import { styled } from "@mui/material/styles";

const Segments = styled(Tabs)(({ theme }) => ({
  width: "max-content",
  maxWidth: "100%",
  minWidth: 0,
  minHeight: 0,
  padding: theme.spacing(0.375),
  backgroundColor: theme.palette.background.default,
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: theme.shape.borderRadius,
  "& .MuiTabs-indicator": { display: "none" },
  "& .MuiTabs-list": { flexWrap: "wrap", justifyContent: "center" },
  "& .MuiTab-root": {
    flex: "0 0 auto",
    minWidth: 0,
    maxWidth: "none",
    minHeight: 36,
    whiteSpace: "nowrap",
    padding: theme.spacing(0.5, 1.25),
    color: theme.palette.text.secondary,
    borderRadius: theme.shape.borderRadius,
    "& .MuiTab-icon": { marginRight: theme.spacing(0.75), fontSize: 18 },
    "&.Mui-selected": {
      color: theme.palette.primary.dark,
      backgroundColor: theme.palette.action.selected,
    },
  },
}));

export function WorkspaceTabs(props: TabsProps) {
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: "minmax(0, 1fr)",
        justifyItems: "center",
        minWidth: 0,
        flex: "1 1 auto",
      }}
    >
      <Segments {...props} variant="standard" />
    </Box>
  );
}

export function WorkspaceTab(props: TabProps) {
  return (
    <Tab
      aria-label={typeof props.label === "string" ? props.label : undefined}
      iconPosition="start"
      {...props}
    />
  );
}

function RailTab({ name, ...props }: TabProps & { name: string }) {
  return (
    <Tooltip title={name} placement="right">
      <Tab {...props} aria-label={name} />
    </Tooltip>
  );
}

type HeaderArea = "selector" | "navigation" | "actions";
const HeaderSlots = createContext<{
  module: string;
  selector: HTMLDivElement | null;
  navigation: HTMLDivElement | null;
  actions: HTMLDivElement | null;
} | null>(null);

// Keep controls in their module's React tree so handlers, state and dialogs retain their owner.
export function WorkspaceHeaderSlot({
  module,
  area,
  children,
}: {
  module: string;
  area: HeaderArea;
  children: ReactNode;
}) {
  const slots = useContext(HeaderSlots);
  if (!slots) return <>{children}</>;
  const target = slots[area];
  return slots.module === module && target
    ? createPortal(children, target)
    : null;
}

function WorkspaceHeader({
  name,
  selectorRef,
  navigationRef,
  actionsRef,
  children,
}: {
  name: string;
  selectorRef: (node: HTMLDivElement | null) => void;
  navigationRef: (node: HTMLDivElement | null) => void;
  actionsRef: (node: HTMLDivElement | null) => void;
  children: ReactNode;
}) {
  return (
    <Box
      component="header"
      sx={{
        display: "grid",
        alignItems: "center",
        minHeight: 60,
        bgcolor: "background.paper",
        borderRadius: 0,
        borderBottom: 1,
        borderColor: "divider",
        px: { xs: 1.5, sm: 3 },
        py: 0.5,
        gridTemplateColumns: {
          xs: name === "Labs" ? "minmax(0,1fr) auto minmax(0,1fr)" : "1fr auto",
          md: name === "Labs" ? "minmax(0,1fr) auto minmax(0,1fr)" : "auto auto minmax(0,1fr) auto",
        },
        gridTemplateAreas: {
          xs: name === "Labs" ? '"identity selector actions" "navigation navigation navigation"' : '"identity actions" "selector selector" "navigation navigation"',
          md: name === "Labs" ? '"identity selector actions" "navigation navigation navigation"' : '"identity selector navigation actions"',
        },
        columnGap: 1,
        ...(name === "Labs" && {
          "@container (max-width: 275px)": {
            gridTemplateColumns: "minmax(0,1fr) auto",
            gridTemplateAreas: '"identity actions" "selector selector" "navigation navigation"',
          },
        }),
      }}
    >
      <Box sx={{ gridArea: "identity", display: "flex", alignItems: "center", gap: 1.5, minWidth: 0 }}>
        {name === "Labs" && <Box sx={{ display: { xs: "none", sm: "flex" }, p: 1, borderRadius: 1.5, color: "primary.main", bgcolor: "action.selected" }}><ScienceOutlined /></Box>}
        <Box>
        <Typography component="h1" variant="h5" sx={{ lineHeight: 1.2 }}>
          {name}
        </Typography>
        </Box>
      </Box>
      <Box ref={selectorRef} sx={{ gridArea: "selector", justifySelf: name === "Labs" ? "center" : "stretch", minWidth: 0, py: { xs: 0.5, md: 0 }, "&:empty": { display: "none" } }} />
      <Box
        ref={navigationRef}
        sx={{
          gridArea: "navigation",
          minWidth: 0,
          maxWidth: "100%",
          py: { xs: 0.5, md: 0 },
          "&:empty": { display: "none" },
        }}
      />
      <Box
        sx={{
          gridArea: "actions",
          justifySelf: "end",
          display: "flex",
          alignItems: "center",
        }}
      >
        <Box ref={actionsRef} />
        {children}
      </Box>
    </Box>
  );
}

export function persistSidebarPreference(expanded: boolean) {
  try { localStorage.setItem("workspace.sidebar.expanded", String(expanded)); } catch { /* Preference storage is optional. */ }
}
export function SidebarToggle({expanded,onToggle}:{expanded:boolean;onToggle:()=>void}) {
  return <Tooltip title={expanded ? "Collapse sidebar" : "Expand sidebar"}><IconButton sx={{px:expanded ? 1 : 0.5}} aria-label={expanded ? "Collapse sidebar" : "Expand sidebar"} onClick={onToggle}>{expanded ? <MenuOpenOutlined/> : <MenuOutlined/>}</IconButton></Tooltip>;
}

export function WorkspaceShell<Page extends string>({
  pages,
  selected,
  onSelect,
  providerProblem,
  children,
}: {
  pages: readonly { id: Page; label: string; icon: SvgIconComponent }[];
  selected: Page;
  onSelect: (page: Page) => void;
  providerProblem: boolean;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(() => { try { return localStorage.getItem("workspace.sidebar.expanded") === "true"; } catch { return false; } });
  const [counts, setCounts] = useState({ unread: 0, through: 0 });
  const moduleName = pages.find((page) => page.id === selected)!.label;
  const [navigation, setNavigation] = useState<HTMLDivElement | null>(null);
  const [selector, setSelector] = useState<HTMLDivElement | null>(null);
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  return (
    <Box
      sx={{
        display: "grid",
        gridTemplateColumns: {
          xs: expanded ? "160px minmax(0,1fr)" : "36px minmax(0,1fr)",
          sm: expanded ? "200px minmax(0,1fr)" : "60px minmax(0,1fr)",
        },
        minHeight: "100dvh",
      }}
    >
      <Box
        component="nav"
        aria-label="Application modules"
        sx={{
          position: "sticky",
          top: 0,
          height: "100dvh",
          display: "flex",
          alignItems: "center",
          flexDirection: "column",
          borderRight: 1,
          borderColor: "divider",
          py: { xs: 1, sm: 2 },
        }}
      >
        <Tabs
          orientation="vertical"
          aria-label="Primary navigation"
          value={selected}
          onChange={(_, next: Page) => onSelect(next)}
          variant="scrollable"
          scrollButtons={false}
          sx={{
            minHeight: 0,
            width: expanded ? "100%" : "auto",
            // Leave room for the launcher and the wrapped offline version label on short screens.
            "& .MuiTabs-list": { gap: { xs: 0.5, sm: "clamp(3px, calc((100dvh - 700px) / 9), 16px)" } },
            "& .MuiTabs-indicator": { display: "none" },
            "& .MuiTab-root": {
              p: 0,
              width: expanded ? "100%" : { xs: 32, sm: 36 },
              justifyContent: expanded ? "flex-start" : "center",
              px: expanded ? 1 : 0,
              minWidth: 0,
              minHeight: 44,
              borderRadius: 1.5,
            },
          }}
        >
          {pages.map(({ id, label, icon: Icon }) => (
            <RailTab
              key={id}
              name={label}
              label={expanded ? label : undefined}
              iconPosition={expanded ? "start" : "top"}
              aria-description={
                id === "lab" && counts.unread
                  ? `${counts.unread} unread notifications`
                  : undefined
              }
              value={id}
              id={`tab-${id}`}
              aria-controls={`panel-${id}`}
              icon={
                id === "lab" && counts.unread > 0 ? (
                  <Badge color="error" variant="dot">
                    <Icon />
                  </Badge>
                ) : id === "settings" && providerProblem ? (
                  <Badge color="error" variant="dot">
                    <Icon aria-label="Configured provider needs attention" />
                  </Badge>
                ) : (
                  <Icon />
                )
              }
            />
          ))}
        </Tabs>
        <GrandFinale />
        <ComponentVersions expanded={expanded} />
        <SidebarToggle expanded={expanded} onToggle={()=>setExpanded(value=>{const next=!value;persistSidebarPreference(next);return next;})}/>
      </Box>
      <Box sx={{ minWidth: 0, containerType: "inline-size" }}>
        <WorkspaceHeader
          name={moduleName}
          selectorRef={setSelector}
          navigationRef={setNavigation}
          actionsRef={setActions}
        >
          <NotificationCenter
            showBell={selected === "lab"}
            counts={counts}
            setCounts={setCounts}
          />
        </WorkspaceHeader>
        <Box
          component="main"
          sx={{ px: { xs: 1, sm: 2, md: 3 }, py: 1, minWidth: 0 }}
        >
          <HeaderSlots.Provider
            value={{ module: selected, selector, navigation, actions }}
          >
            {children}
          </HeaderSlots.Provider>
        </Box>
      </Box>
    </Box>
  );
}

export function buildEnvironmentLabel(expected: string | null, actual?: string) {
  if (!actual) return "unavailable";
  return actual === expected && ["STAGE", "PROD"].includes(actual)
    ? actual : "Mismatch (" + (expected || "unknown") + " / " + actual + ")";
}

declare const __WEB_VERSION__: string;

function ComponentVersions({ expanded }: { expanded: boolean }) {
  const [backend, setBackend] = useState<{version: string; environment: string}>();
  const expected = typeof document === "undefined" ? null : document.querySelector<HTMLMetaElement>('meta[name="app-environment"]')?.content ?? null;
  useEffect(() => {
    let current: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout>;
    async function refresh() {
      clearTimeout(retry);
      current?.abort();
      const request = current = new AbortController();
      try {
        const response = await fetch("/api/version", {
          cache: "no-store",
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]),
        });
        if (!response.ok) throw new Error("Backend unavailable");
        const { version, environment } = await response.json();
        if (typeof version !== "string" || !version.trim()) throw new Error("Missing version");
        if (!request.signal.aborted) setBackend({version, environment: typeof environment === "string" ? environment : "unknown"});
      } catch {
        if (request.signal.aborted) return;
        setBackend(undefined);
        retry = setTimeout(refresh, 10000);
      }
    }
    void refresh();
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      current?.abort();
      clearTimeout(retry);
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  const env = buildEnvironmentLabel(expected, backend?.environment);
  const version = backend?.version ?? "unavailable";
  const label = `${env} | F: ${__WEB_VERSION__} / B: ${version}`;
  return (
    <Tooltip title={label}>
      <Typography component="span" variant="caption" color="text.secondary"
        sx={{ pt: 1, textAlign: "center", overflowWrap: "anywhere",
          width: "100%", px: expanded ? 1 : 0, lineHeight: 1.4 }}>
        {expanded ? label : <>{env}<br />F: {__WEB_VERSION__}<br />B: {version}</>}
      </Typography>
    </Tooltip>
  );
}
