// Shared by the backend Markdown parser and the production answer renderer.
// Keep this list aligned with the existing safe Markdown presentation.
export const answerElements = [
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "em",
  "del",
  "ul",
  "ol",
  "li",
  "blockquote",
  "a",
  "code",
  "pre",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "hr",
  "br",
  "sup",
  "span",
];
export type CitationTextNode = {
  type: string;
  value?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: CitationTextNode[];
};
const allowed = new Set(answerElements);
// Links (including reference links/autolinks), code and removed elements are not
// citation positions. Definitions/comments/raw HTML never become HAST text nodes.
export function mapCitationText(
  tree: CitationTextNode,
  map: (node: CitationTextNode) => CitationTextNode[],
) {
  if (
    tree.type === "element" &&
    (!allowed.has(tree.tagName ?? "") ||
      ["a", "code", "pre"].includes(tree.tagName ?? ""))
  )
    return;
  if (!tree.children) return;
  tree.children = tree.children.flatMap((child) => {
    if (child.type === "text") return map(child);
    mapCitationText(child, map);
    return [child];
  });
}
export function canonicalCitations(text: string) {
  return [...text.matchAll(/\[S[1-9]\d*\]/g)].map((match) => ({
    ref: match[0].slice(1, -1),
    start: match.index,
    end: match.index + match[0].length,
  }));
}
export function visibleCitations(tree: CitationTextNode) {
  const refs: string[] = [];
  mapCitationText(tree, (node) => {
    refs.push(...canonicalCitations(node.value ?? "").map((c) => c.ref));
    return [node];
  });
  return refs;
}
