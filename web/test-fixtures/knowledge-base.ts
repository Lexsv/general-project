import {
  defaults,
  strategies,
  type Chunk,
  type KnowledgeDocument,
  type StructuralWarning,
  type ContextWarning,
  type FileKind,
  type Strategy,
} from "../knowledge-base-data";
type Sample = Pick<Chunk, "section" | "text"> & Partial<Pick<Chunk, "structural" | "context">>;
interface StoreFixture {
  id: string;
  title: string;
  name: string;
  kind: FileKind;
  bytes: number;
  topics: RegExp;
  answer: string;
  fixed: Sample[];
  structured: Sample[];
}
const locations =
  "| Store | District | Hours |\n| --- | --- | --- |\n| Alder | North Quay | 09:00–18:00 |\n| Cedar | Market Square | 10:00–19:00 |";
const returns =
  "Northline accepts unused merchandise within 30 days of purchase with a receipt.";
const stock = "Count fast-moving items every Monday before the store opens.";
const closing =
  "At closing, the shift lead reconciles the till, locks the stockroom and records any discrepancies in the shift log so the next team can follow up before opening.";
const service =
  "export function pickupWindow(readyHour: number): number {\n  return readyHour + 2;\n}";
const fixtures: StoreFixture[] = [
  {
    id: "loc",
    title: "Store directory",
    name: "store_locations.md",
    kind: "Markdown",
    bytes: 1480,
    topics: /location|district|hours|stores? open|open.*store/i,
    answer:
      "Alder is in North Quay and opens from 09:00 to 18:00. Cedar is in Market Square and opens from 10:00 to 19:00.",
    fixed: [
      {
        section: "Store directory",
        text: "# Store directory\n| Store | District | Hours |\n| --- | --- | --- |",
        structural: ["Table split"],
      },
      {
        section: "Store directory",
        text: "| Alder | North Quay | 09:00–18:00 |\n| Cedar | Market Square | 10:00–19:00 |",
        context: ["Missing heading context"],
      },
    ],
    structured: [
      { section: "Store directory", text: "# Store directory\n" + locations },
    ],
  },
  {
    id: "ops",
    title: "Store operations",
    name: "store_operations.pdf",
    kind: "PDF",
    bytes: 24608,
    topics: /closing|shift|operations/i,
    answer: closing,
    fixed: [
      {
        section: "Closing checklist",
        text: "Closing checklist\nAt closing, the shift lead reconciles the till, locks the stockroom and",
        structural: ["Sentence split"],
      },
      {
        section: "Closing checklist",
        text: "records any discrepancies in the shift log so the next team can follow up before opening.",
        context: ["Missing heading context"],
      },
    ],
    structured: [
      { section: "Closing checklist", text: "Closing checklist\n" + closing },
    ],
  },
  {
    id: "faq",
    title: "Customer FAQ",
    name: "faq.md",
    kind: "Markdown",
    bytes: 2080,
    topics: /return|receipt|refund/i,
    answer: returns,
    fixed: [
      { section: "Returns", text: "## Returns\n" + returns },
      {
        section: "Receipts",
        text: "A digital receipt is accepted at the service desk.",
        context: ["Missing heading context"],
      },
    ],
    structured: [
      {
        section: "Returns",
        text:
          "## Returns\n" +
          returns +
          " A digital receipt is accepted at the service desk.",
      },
    ],
  },
  {
    id: "inv",
    title: "Inventory policy",
    name: "inventory_policy.md",
    kind: "Markdown",
    bytes: 1940,
    topics: /inventory|stock|count|replenish/i,
    answer: stock,
    fixed: [
      {
        section: "Cycle counts",
        text:
          "## Cycle counts\n1. " +
          stock +
          "\n2. Compare the count to the ledger.",
        structural: ["List split"],
      },
      {
        section: "Cycle counts",
        text: "3. Ask the shift lead to sign off on adjustments.",
        context: ["Missing heading context"],
      },
    ],
    structured: [
      {
        section: "Cycle counts",
        text:
          "## Cycle counts\n1. " +
          stock +
          "\n2. Compare the count to the ledger.\n3. Ask the shift lead to sign off on adjustments.",
      },
    ],
  },
  {
    id: "svc",
    title: "Pickup service",
    name: "store_service.ts",
    kind: "Source code",
    bytes: 860,
    topics: /pickup|function|signature/i,
    answer: "The pickup window ends two hours after the order is ready.",
    fixed: [
      {
        section: "pickupWindow",
        text: "// Pickup expires two hours after the ready hour.\nexport function pickupWindow(readyHour: number): number {",
        structural: ["Function split"],
      },
      {
        section: "pickupWindow",
        text: "  return readyHour + 2;\n}",
        context: ["Missing function signature"],
      },
    ],
    structured: [
      {
        section: "pickupWindow",
        text: "// Pickup expires two hours after the ready hour.\n" + service,
      },
    ],
  },
];

export const seedDocuments: KnowledgeDocument[] = fixtures.map(
  ({ id, title, name, kind, bytes }) => ({
    id,
    title,
    name,
    kind,
    bytes,
    added: "2026-11-30",
  }),
);
export function mockChunks(
  doc: KnowledgeDocument,
  strategy: Strategy,
  settings = defaults[strategy],
): Chunk[] {
  if (!doc.bytes) return [];
  const fixture = fixtures.find((f) => f.id === doc.id);
  const samples: Sample[] = fixture
    ? strategy === "Fixed Size"
      ? fixture.fixed
      : fixture.structured
    : [
        {
          section: "Document preview",
          text:
            "Sample passage for " +
            doc.name +
            ". Its contents have not been read.",
        },
      ];
  return samples.map((sample, i) => ({
    id: doc.id + "-" + (strategy === "Fixed Size" ? "F" : "S") + (i + 1),
    docId: doc.id,
    strategy,
    section: sample.section,
    text: sample.text,
    structural: sample.structural ?? [],
    context: sample.context ?? [],
    settings: { ...settings },
    approved: false,
  }));
}
export const seedChunks = seedDocuments.flatMap((doc) =>
  strategies.flatMap((strategy) => mockChunks(doc, strategy)),
);
export function mockAnswer(
  question: string,
  strategy: Strategy,
  topK: number,
  chunks: Chunk[],
  docs: KnowledgeDocument[] = seedDocuments,
) {
  if (!Number.isSafeInteger(topK) || topK < 1)
    return { error: "Top K must be a positive whole number." } as const;
  const named = docs.filter((doc) =>
    question.toLowerCase().includes(doc.name.toLowerCase()),
  );
  if (named.length > 1)
    return {
      error:
        "Several documents match that name. Inspect them individually in Chunks.",
    } as const;
  const doc = named[0];
  const topic = doc
    ? fixtures.find((f) => f.id === doc.id)
    : fixtures.find((f) => f.topics.test(question));
  const target = doc?.id ?? topic?.id;
  const available = chunks.filter(
    (c) => c.docId === target && c.strategy === strategy,
  );
  if (!available.length) {
    if (doc)
      return {
        error: doc.bytes
          ? "Generate mock chunks for " +
            doc.name +
            " in the selected index first."
          : doc.name + " is empty.",
      } as const;
    return {
      error:
        "No matching sample passage. Try a document name or a question about returns, opening hours, closing, inventory, or pickup.",
    } as const;
  }
  const hits = available
    .slice(0, topK)
    .map((chunk, i) => ({ chunk, score: 0.96 - i * 0.07 }));
  if (!topic) return { answer: hits[0].chunk.text, hits } as const;
  // A single fragment may omit the rest of the evidence. Only summarize a complete fixture.
  const answer =
    hits.length === available.length ||
    hits[0].chunk.text.includes(topic.answer)
      ? topic.answer
      : "The selected passage contains only part of this example. " +
        hits[0].chunk.text;
  return { answer, hits } as const;
}
