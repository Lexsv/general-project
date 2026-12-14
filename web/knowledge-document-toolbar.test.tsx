import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DocumentToolbar } from "./knowledge-base-chunks";
import type { DocumentRecord } from "../shared/knowledge-ingestion";

const documents = [
  { document_id: "one", file_name: "first.txt" },
] as DocumentRecord[];
const noop = () => {};

describe("document toolbar", () => {
  it("shows the shared selector and document actions in Chunks", () => {
    for (const id of ["all", "one"]) {
      const html = renderToStaticMarkup(
        <DocumentToolbar
          docs={documents}
          id={id}
          select={noop}
          manage={noop}
          add={noop}
        />,
      );
      expect(html).toContain("Documents (1)");
      expect(html).toContain("Add Documents");
      expect(html).toContain("All Documents");
      expect(html).toContain('role="combobox"');
    }
  });
  it("keeps Statistics read-only while retaining the same document selector", () => {
    const html = renderToStaticMarkup(
      <DocumentToolbar docs={documents} id="all" select={noop} />,
    );
    expect(html).toContain('role="combobox"');
    expect(html).toContain("All Documents");
    expect(html).not.toContain("Add Documents");
    expect(html).not.toContain("Documents (1)");
  });
  it("shows All Documents as the actual Statistics selector value", () => {
    const html = renderToStaticMarkup(<DocumentToolbar docs={documents} id="all" select={noop} showAllValue />);
    expect(html).toContain('value="All Documents"');
  });
  it("renders the missing-chunks action only when supplied", () => {
    const toolbar = (action?: React.ReactNode) =>
      renderToStaticMarkup(
        <DocumentToolbar
          docs={documents}
          id="all"
          select={noop}
          manage={noop}
          add={noop}
          action={action}
        />,
      );
    expect(toolbar()).not.toContain("Generate missing chunks");
    expect(toolbar(<button>Generate missing chunks</button>)).toContain(
      "Generate missing chunks",
    );
  });
});
