import { StrategyField } from "./knowledge-base-common";
import { it, expect, vi } from "vitest";
import { isValidElement, type ReactNode, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button, TextField } from "@mui/material";
import { ChunkingSettings } from "./knowledge-base-chunks";
import { defaults, type Strategy } from "./knowledge-base-data";
import { confirmRegeneration } from "./knowledge-base-workspace";
const noop = () => {};
function nodes(node: ReactNode): ReactElement<Record<string, any>>[] {
  return Array.isArray(node)
    ? node.flatMap(nodes)
    : isValidElement<Record<string, any>>(node)
      ? [node, ...nodes(node.props.children)]
      : [];
}
const base = {
  strategy: "Fixed Size" as const,
  changeStrategy: noop,
  value: defaults["Fixed Size"],
  change: noop,
  generate: noop,
  canGenerate: true,
};
it("renders only vertical strategies, size, overlap, errors and a full-width Generate button", () => {
  const html = renderToStaticMarkup(<ChunkingSettings {...base} />);
  for (const label of [
    "Chunking settings",
    "Fixed Size",
    "Structure-based",
    "Chunk size (characters)",
    "Chunk overlap (characters)",
    "Generate",
  ])
    expect(html).toContain(label);
  for (const removed of [
    "Settings for future generation",
    "Max input size (characters)",
    "Restore defaults",
    "Exact overlap",
    "Separators",
    "Stored batch settings",
    "Generate missing chunks",
  ])
    expect(html).not.toContain(removed);
  expect(html).toContain('role="radiogroup"');
  expect(html).toContain("MuiButton-fullWidth");
  expect(html.match(/<button\b/g) ?? []).toHaveLength(1);
});
it("preserves per-strategy values and hidden maxInput/separators through editing and generation", () => {
  let strategy: Strategy = "Fixed Size";
  const settings = {
    "Fixed Size": { ...defaults["Fixed Size"] },
    "Structure-based": { ...defaults["Structure-based"] },
  };
  const generate = vi.fn();
  const render = () =>
    nodes(
      ChunkingSettings({
        ...base,
        strategy,
        value: settings[strategy],
        changeStrategy: (s) => (strategy = s),
        change: (s) => (settings[strategy] = s),
        generate,
      }),
    );
  const field = (label: string) =>
    render().find((n) => n.type === TextField && n.props.label === label)!;
  field("Chunk size (characters)").props.onChange({ target: { value: "700" } });
  expect(settings["Fixed Size"]).toEqual({
    ...defaults["Fixed Size"],
    size: 700,
  });
  render()
    .find((n) => n.type === StrategyField)!
    .props.change("Structure-based");
  expect(field("Chunk size (characters)").props.value).toBe(500);
  field("Chunk overlap (characters)").props.onChange({
    target: { value: "80" },
  });
  expect(settings["Structure-based"]).toEqual({
    ...defaults["Structure-based"],
    overlap: 80,
  });
  render()
    .find((n) => n.type === StrategyField)!
    .props.change("Fixed Size");
  expect(field("Chunk size (characters)").props.value).toBe(700);
  render()
    .find((n) => n.type === Button)!
    .props.onClick();
  expect(generate).toHaveBeenCalledOnce();
});
it.each([
  { size: 0 },
  { size: 1.5 },
  { size: NaN },
  { overlap: -1 },
  { overlap: 500 },
  { maxInput: 0 },
  { size: 1000001 },
])("preserves settings validation for %o", (patch) => {
  const html = renderToStaticMarkup(
    <ChunkingSettings {...base} value={{ ...base.value, ...patch }} />,
  );
  expect(html).toContain('role="alert"');
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Generate<\/button>/);
});
it("disables generation when no documents are ready", () => {
  const html = renderToStaticMarkup(
    <ChunkingSettings {...base} canGenerate={false} />,
  );
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Generate<\/button>/);
});
it("requires confirmation only for an existing batch and respects cancellation", () => {
  const confirm = vi.fn().mockReturnValue(false);
  expect(confirmRegeneration("Fixed Size", false, confirm)).toBe(true);
  expect(confirm).not.toHaveBeenCalled();
  expect(confirmRegeneration("Structure-based", true, confirm)).toBe(false);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("approval"));
});
