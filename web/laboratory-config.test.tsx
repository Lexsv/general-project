import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { appConfig, localServer } from "../shared/app-config";
import { chatViews, labsViews, WorkspaceViewTabs } from "./labs-navigation";

it("uses a semantic product title while retaining storage identity and service settings", () => {
  expect(appConfig.displayTitle).toBe("RAG Knowledge Base Laboratory");
  expect(appConfig.id).toBe("day21");
  expect(localServer).toMatchObject({ host: "127.0.0.1", apiPort: 3021, uiPort: 5185 });
});

it("associates semantic workspace tabs with stable panel IDs", () => {
  const sets = [
    ["labs", labsViews, "playground"],
    ["chat", chatViews, "conversations"],
  ] as const;
  for (const [scope, views, value] of sets) {
    const html = renderToStaticMarkup(<WorkspaceViewTabs<string> scope={scope} label={scope} views={views} value={value} change={() => {}} />);
    for (const id of Object.keys(views)) {
      expect(html).toContain(`id="${scope}-tab-${id}"`);
      expect(html).toContain(`aria-controls="${scope}-panel-${id}"`);
    }
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html).not.toMatch(/(?:Week|Day) \d/);
  }
});
