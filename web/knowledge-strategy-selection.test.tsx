import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StrategyField } from "./knowledge-base-common";
import { ingestionConfig, uploadIssue } from "../shared/knowledge-ingestion";

it("renders the same vertical two-strategy group for Q&A and Chunks", () => {
  const html = renderToStaticMarkup(
    <StrategyField value="Fixed Size" change={() => {}} />,
  );
  expect(html).toContain('role="radiogroup"');
  expect(html).toContain('aria-label="Chunking strategy"');
  expect(html.match(/type="radio"/g) ?? []).toHaveLength(2);
  expect(html).not.toContain('role="combobox"');
  expect(html.indexOf('value="Fixed Size"')).toBeLessThan(
    html.indexOf('value="Structure-based"'),
  );
  expect(html).toContain("flex-direction:column");
});
it("labels the existing both-strategies value All and sends the original strategy values", () => {
  const change = vi.fn();
  const group = StrategyField({
    value: "Both strategies",
    change,
    includeAll: true,
    label: "Generate with",
  });
  expect(group.props.value).toBe("Both strategies");
  expect(group.props.children.map((option: {props: {label: string}}) => option.props.label)).toEqual([
    "All",
    "Fixed Size",
    "Structure-based",
  ]);
  for (const value of ["Both strategies", "Fixed Size", "Structure-based"])
    group.props.onChange({ target: { value } });
  expect(change.mock.calls).toEqual([
    ["Both strategies"],
    ["Fixed Size"],
    ["Structure-based"],
  ]);
  const html = renderToStaticMarkup(group);
  expect(html).toMatch(
    /type="radio"[^>]*checked=""[^>]*value="Both strategies"/,
  );
});
it("disables every strategy option while its owning operation is disabled", () => {
  const html = renderToStaticMarkup(
    <StrategyField
      value="Structure-based"
      change={() => {}}
      disabled
      includeAll
    />,
  );
  expect(html.match(/disabled=""[^>]*type="radio"/g) ?? []).toHaveLength(3);
});
it("preserves the upload validation and file-size limit", () => {
  expect(uploadIssue("synthetic.txt", ingestionConfig.maxBytes)).toBe("");
  expect(
    uploadIssue("synthetic.txt", ingestionConfig.maxBytes + 1),
  ).toBeTruthy();
  expect(uploadIssue("archive.zip", 100)).toBeTruthy();
});
