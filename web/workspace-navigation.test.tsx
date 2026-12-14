import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import ScienceOutlined from "@mui/icons-material/ScienceOutlined";
import ExtensionOutlined from "@mui/icons-material/ExtensionOutlined";
import { WorkspaceShell, SidebarToggle, persistSidebarPreference } from "./workspace-navigation";

const pages = [
  { id: "lab", label: "Labs", icon: ScienceOutlined },
  { id: "agents", label: "Agents", icon: ScienceOutlined },
  { id: "users", label: "Users", icon: ScienceOutlined },
  { id: "tools", label: "Plugins", icon: ExtensionOutlined },
  { id: "worker", label: "Worker", icon: ScienceOutlined },
  { id: "scheduler", label: "Scheduler", icon: ScienceOutlined },
  { id: "settings", label: "Providers", icon: ScienceOutlined },
] as const;

it.each(pages)("names the $label workspace and exposes the bell only in Labs", ({id, label}) => {
  const html = renderToStaticMarkup(
    <WorkspaceShell pages={pages} selected={id} providerProblem={false} onSelect={() => {}}>
      <p>Module content</p>
    </WorkspaceShell>
  );
  const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
  expect(header).not.toMatch(/(?:Week|Day) \d/);
  expect(header).not.toContain("Scheduler &amp; Background Tasks");
  expect(header).toMatch(new RegExp("<h1[^>]*>" + label + "</h1>"));
  expect(header.includes('aria-label="Notifications, 0 unread"')).toBe(id === "lab");
  expect(html.slice(0, html.indexOf("</nav>"))).not.toContain('aria-label="Notifications,');
});

it("restores expanded or collapsed sidebar preference with accessible control", () => {
  try {
    for(const [saved,expected] of [["true","Collapse sidebar"],["false","Expand sidebar"]] as const) {
      vi.stubGlobal("localStorage",{getItem:()=>saved,setItem:()=>{}});
      const html=renderToStaticMarkup(<WorkspaceShell pages={pages} selected="lab" providerProblem={false} onSelect={()=>{}}><p>Content</p></WorkspaceShell>);
      expect(html).toContain(`aria-label="${expected}"`);expect(html).toContain('aria-label="Primary navigation"');
    }
  } finally { vi.unstubAllGlobals(); }
});

it("sidebar control invokes its toggle and saves the chosen mode",()=>{
 const onToggle=vi.fn();const element=SidebarToggle({expanded:false,onToggle});
 const button=element.props.children as {props:{onClick:()=>void}};button.props.onClick();expect(onToggle).toHaveBeenCalledOnce();
 const setItem=vi.fn();try{vi.stubGlobal("localStorage",{setItem});persistSidebarPreference(true);persistSidebarPreference(false);expect(setItem.mock.calls).toEqual([["workspace.sidebar.expanded","true"],["workspace.sidebar.expanded","false"]]);}finally{vi.unstubAllGlobals();}
});
