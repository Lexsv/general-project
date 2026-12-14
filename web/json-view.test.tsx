import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { JsonView } from "./json-view";

it("highlights all JSON token types with line numbers and preserves indentation and Unicode", () => {
  const value = {
    ключ: "Русский текст — café 🚀",
    count: -1.25e30,
    enabled: true,
    other: false,
    missing: null,
    list: [1, "a:b"],
  };
  const html = renderToStaticMarkup(<JsonView value={value} editor />);
  for (const kind of [
    "key",
    "string",
    "number",
    "boolean",
    "null",
    "punctuation",
  ])
    expect(html).toContain(`data-json-token="${kind}"`);
  expect(html).toContain("Русский текст — café 🚀");
  expect((html.match(/data-json-line=/g) ?? []).length).toBe(
    JSON.stringify(value, null, 2).split("\n").length,
  );
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain(
    'data-json-token="key" style="color:#075985">&quot;ключ&quot;',
  );
  expect(html).toContain(
    'data-json-token="string" style="color:#166534">&quot;a:b&quot;',
  );
  expect(html).toContain("white-space:pre");
});

it("renders remote JSON as escaped React text, including HTML and escaped quotes", () => {
  const html = renderToStaticMarkup(
    <JsonView
      value={{
        content: '</script><img src=x onerror="alert(1)">',
        'quote"key': "\\path\nПривет",
      }}
      editor
    />,
  );
  expect(html).not.toContain("<img");
  expect(html).not.toContain("</script>");
  expect(html).toContain("&lt;img");
  expect(html).toContain("Привет");
  expect(html).toContain("\\n");
  expect(html).toContain('data-json-token="key"');
});

it("uses a bounded light editor with wrapping and one number per logical line without affecting existing views", () => {
  const value = {
    content: "long_identifier_".repeat(200),
    nested: { prompt: "Русский текст ".repeat(200) },
  };
  const editor = renderToStaticMarkup(<JsonView value={value} editor />);
  expect(editor).toContain('role="region"');
  expect(editor).toContain('tabindex="0"');
  for (const style of [
    "#f8fafc",
    "max-height:420px",
    "overflow-y:auto",
    "overflow-x:hidden",
    "overflow-wrap:anywhere",
    "white-space:pre-wrap",
    "minmax(0,1fr)",
    "max-width:100%",
    "box-sizing:border-box",
    "ui-monospace",
  ])
    expect(editor).toContain(style);
  expect((editor.match(/data-json-line=/g) ?? []).length).toBe(
    JSON.stringify(value, null, 2).split("\n").length,
  );
  expect((editor.match(/data-json-content=/g) ?? []).length).toBe(
    JSON.stringify(value, null, 2).split("\n").length,
  );
  const regular = renderToStaticMarkup(<JsonView value={{ count: 1 }} />);
  expect(regular).not.toContain("data-json-line");
  expect(regular).not.toContain("#f8fafc");
  const journal = renderToStaticMarkup(
    <JsonView value={[{ count: 1 }]} journal />,
  );
  expect(journal).not.toContain("data-json-line");
  expect(journal).toContain("48vh");
});
