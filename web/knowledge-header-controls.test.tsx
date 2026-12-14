import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DocumentManager } from "./knowledge-base-documents";
import { emptyIndex } from "./knowledge-document-state";

it("exposes the document count and upload entry point in the page instead of a dialog", () => {
  const html = renderToStaticMarkup(<DocumentManager docs={[]} batches={[]} index={emptyIndex}
    refresh={async () => {}} onAdd={() => {}} />);
  expect(html).toContain("Documents (0)");
  expect(html).toContain("Upload documents");
  expect(html).toContain("Search documents");
  expect(html).not.toContain('role="dialog"');
});
