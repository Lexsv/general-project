import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "./main";
import { AiConfigurationPage } from "./ai-configuration-page";
import { aiSystemDefaults } from "../shared/ai-configuration-contract";
import { createProviderRegistry } from "../shared/provider-registry";

describe("application shell", () => {
  it("keeps the AI configuration sections with Apply and Restore Default in the inspector", () => {
    const html = renderToStaticMarkup(<AiConfigurationPage
      configuration={{ schemaVersion: 1, revision: 1, activeRevision: 1, updatedAt: 1, assignments: aiSystemDefaults, draft: null }}
      registry={createProviderRegistry()} onChange={() => {}} />);
    expect(html).toContain("AI Configuration actions");
    expect(html).toContain("RAG &amp; knowledge");
    expect(html).toContain("Worker");
    expect(html).not.toContain("All groups");
    expect(html).not.toContain("Save Draft");
    expect(html).not.toContain("Export JSON");
    const inspector = html.slice(html.indexOf('aria-label="Component configuration"'));
    expect(inspector).toContain(">Apply</button>");
    expect(inspector).toContain(">Restore Default</button>");
    expect(html.slice(0, html.indexOf('aria-label="Component configuration"'))).not.toContain(">Apply</button>");
  });

  it("exposes the navigation pages and keeps the batch action in Playground", () => {
    const html = renderToStaticMarkup(<App />);
    const primaryTabs = html.slice(
      html.indexOf('aria-label="Primary navigation"'),
      html.indexOf('id="panel-lab"'),
    );
    expect(html).not.toMatch(/Week \d/);
    expect(
      Array.from(
        primaryTabs.matchAll(/aria-controls="panel-([^"]+)"/g),
        (match) => match[1],
      ),
    ).toEqual(["lab", "agents", "users", "tools", "worker", "scheduler", "settings", "ai-configuration", "monitoring", "reports"]);
    expect(primaryTabs).toContain('aria-label="Reports"');
    expect(primaryTabs).toContain('aria-label="Labs"');
    expect(primaryTabs).toContain('aria-label="Plugins"');
    expect(primaryTabs).toContain('aria-orientation="vertical"');
    expect(html).toContain('id="labs-panel-chat"');
    expect(html).toContain('id="labs-panel-playground"');
    const playground = html.slice(html.indexOf('id="labs-panel-playground"'), html.indexOf('id="labs-panel-chat"'));
    expect(playground).not.toMatch(/playground-tab-|Saved workspace|Manage experts|Open results/);
    const sections = ["Tasks (", "Participating Experts", "Run Mode", ">Results</h2>"];
    const positions = sections.map(label => playground.indexOf(label));
    expect(positions.every(position => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(playground).toContain('aria-label="Create agent in Agents"');
    expect(playground).not.toContain("Evaluator settings");
    expect(playground).toContain('aria-label="Add Task"');
    expect(playground).not.toContain("Results &amp; Evaluation");
    expect(playground).not.toContain("Open Full Report");
    expect(playground.indexOf('aria-label="Filter results"')).toBeLessThan(playground.indexOf('aria-label="Results actions"'));
    expect(playground).toContain('aria-label="Results actions"');
    expect(playground.match(/>Run Experiment</g)).toHaveLength(1);
    expect(html).not.toContain("Experiment Studio");
  });

  it("shows a centered creation entry point in place of the empty agent list and details", () => {
    const html = renderToStaticMarkup(<App />);
    const agents = html.slice(html.indexOf('id="panel-agents"'), html.indexOf('id="panel-tools"'));
    expect(agents).toContain("No agents yet");
    expect(agents).toContain("Create your first agent to start building your team.");
    expect(agents).toContain(">Create Agent</button>");
    expect(agents).not.toContain('aria-label="Agents"');
    expect(agents).not.toContain("Add New Agent");
    expect(agents).not.toContain('id="agent-general-tab"');
  });

  it("shows built-in tools, a pending custom catalog, and no direct tool execution action", () => {
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain('aria-label="Built-in tools"');
    expect(html).toContain("Tax Calculator");
    expect(html).toContain("Currency Converter");
    expect(html).toContain("Exchange Rate");
    expect(html).toContain("Loading custom tools…");
    expect(html).not.toContain("No custom tools yet");
    expect(html).not.toContain(">Run Tool<");
  });
});
