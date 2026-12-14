import { Tabs } from "@mui/material";
import { WorkspaceTab, WorkspaceTabs } from "./workspace-navigation";

export const labsViews = { playground: "Playground", chat: "Chat" } as const;
export const chatViews = {
  conversations: "Conversations",
  questions: "Q&A",
  documents: "Docs",
  chunks: "Chunks",
  statistics: "Statistics",
  explorer: "RAG 3D",
} as const;
export type LabsView = keyof typeof labsViews;
export type ChatView = keyof typeof chatViews;
export type KnowledgeView = Exclude<ChatView, "conversations">;

export function WorkspaceViewTabs<View extends string>({
  scope, label, views, value, change, segmented = false,
}: {
  scope: string;
  label: string;
  views: Record<View, string>;
  value: View;
  change: (view: View) => void;
  segmented?: boolean;
}) {
  const tabs = (Object.keys(views) as View[]).map(view => (
    <WorkspaceTab key={view} value={view} label={views[view]}
      id={scope + "-tab-" + view} aria-controls={scope + "-panel-" + view} />
  ));
  const props = { value, onChange: (_: unknown, view: View) => change(view), "aria-label": label };
  return segmented ? <WorkspaceTabs {...props}>{tabs}</WorkspaceTabs> : (
    <Tabs {...props} variant="scrollable" scrollButtons="auto" allowScrollButtonsMobile
      sx={{ minHeight: 42, borderBottom: 1, borderColor: "divider",
        "& .MuiTab-root": { minHeight: 42, minWidth: 0, px: { xs: 1, sm: 1.75 }, whiteSpace: "nowrap" } }}>
      {tabs}
    </Tabs>
  );
}
