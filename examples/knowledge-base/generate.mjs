// Rebuild the fictional corpus locally using the project's existing pdfmake dependency.
import { ingestionConfig } from "../../shared/knowledge-ingestion.ts";
import { createRequire } from "node:module";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
const require = createRequire(import.meta.url),
  pdf = require("pdfmake/build/pdfmake");
pdf.addVirtualFileSystem(require("pdfmake/build/vfs_fonts"));
const root = fileURLToPath(new URL("./", import.meta.url)),
  pos = join(root, "positive"),
  neg = join(root, "negative");
mkdirSync(pos, { recursive: true });
mkdirSync(neg, { recursive: true });
// Boundary cases can be materialized separately without replacing the checked-in corpus.
const oversized = { name: "oversized.txt", bytes: ingestionConfig.maxBytes + 1 };
const overCharacterLimit = { name: "long.txt", characters: ingestionConfig.maxCharacters + 1 };
if (process.argv.includes("--large-negatives")) {
  writeFileSync(join(neg, oversized.name), Buffer.alloc(oversized.bytes, 65));
  writeFileSync(join(neg, overCharacterLimit.name), "x".repeat(overCharacterLimit.characters));
  process.exit(0);
}
const procedures = [
  [
    "Opening the sales floor",
    "Walk the public route from the bus stop entrance to the service desk. Check that baskets and promotional racks leave the marked turning areas clear.",
    "Record the route on the opening sheet. Move a temporary display before admitting the first queue.",
    "An obstructed entrance remains closed until the duty lead confirms a second walk.",
  ],
  [
    "Receiving deliveries",
    "Match each sealed carton to the purchase order before moving it from the receiving bay. Count units in the supplier pack size.",
    "Enter the arrival time and counted quantity. Keep the carrier receipt with the shipment record.",
    "Separate damaged cartons and photograph the packaging before signing the delivery note.",
  ],
  [
    "Shelf availability",
    "Check the shelf label against the article number on the carton. Replenish the oldest sellable stock first.",
    "Mark the facing count after restocking and record empty positions on the floor map.",
    "A full back-room location with an empty shelf requires a replenishment ticket.",
  ],
  [
    "Cycle counts",
    "Count fast-moving items every Monday before opening. A second colleague counts disagreements without seeing the first total.",
    "Compare both counts with the stock ledger and record the signed variance.",
    "The shift lead investigates unresolved variances before approving an adjustment.",
  ],
  [
    "Store transfers",
    "Confirm that the destination accepts the quantity and has a receiving window. Print one dispatch list for each container.",
    "Both locations record the same transfer identifier and the number of sealed containers.",
    "When the destination receives fewer containers, leave the missing units in transit.",
  ],
  [
    "Customer returns",
    "Ask for the receipt and inspect the unused merchandise. Northline accepts eligible returns within thirty days of purchase.",
    "Record the item, receipt reference and condition. Route the unit to sellable stock or inspection.",
    "Ask the duty lead to review an exception before promising a refund.",
  ],
  [
    "Pickup preparation",
    "Match the order line to the shelf label, then verify size and colour. Place the order in a numbered pickup bay.",
    "Record the ready time only after the complete order is present. The pickup window spans two hours.",
    "Tell the customer about a missing line before marking a partial order ready.",
  ],
  [
    "Reserve stock",
    "Review confirmed reservations before releasing surplus units to the shop floor. Assign a visible reservation label.",
    "Link the holding location to the reservation and enter its expiry time.",
    "A reservation with no matching inventory goes to the shift lead for reconciliation.",
  ],
  [
    "Price changes",
    "Compare the approved price list with the shelf label and checkout price before trading starts.",
    "Sample one scan per changed item and initial the dated change sheet.",
    "Withdraw the incorrect label and resolve the discrepancy before displaying the promotion.",
  ],
  [
    "Promotional displays",
    "Measure the available footprint and keep the access line clear. Display the advertised unit size next to the offer.",
    "Record the campaign identifier, start date and location of the display.",
    "Remove expired offer signs during the closing walk even if stock remains.",
  ],
  [
    "Till opening",
    "Assign a drawer to one operator and count its opening float with a witness. Check the receipt printer and paper supply.",
    "Seal the float sheet and record the register identifier in the handover ledger.",
    "A mismatched float stays out of service until the supervisor reconciles it.",
  ],
  [
    "Till closing",
    "Reconcile the till with the shift report, lock the stockroom and record discrepancies for the opening team.",
    "Keep the counted amount and expected amount in separate fields. Both colleagues sign the reconciliation.",
    "A discrepancy creates an investigation entry without overwriting the original count.",
  ],
  [
    "Queue coverage",
    "Observe the queue from the marked checkpoint. Assign a colleague to the next available register during a sustained surge.",
    "Note the observation time and the register that opened. Recheck the queue after ten minutes.",
    "Keep the accessible service position available when changing the queue layout.",
  ],
  [
    "Supplier substitutions",
    "Compare the proposed replacement with the ordered specification. Verify pack size and return conditions with purchasing.",
    "Record the substitute article and the original line as a linked pair.",
    "Reject a substitution that changes a customer commitment without prior consent.",
  ],
  [
    "Damaged goods",
    "Move damaged units to the marked inspection shelf. Keep the item label visible while isolating the affected quantity.",
    "Record the condition, quantity and receiving or floor location.",
    "Do not release inspected units until their disposition is signed off.",
  ],
  [
    "Label reprints",
    "Verify the article identifier against a known sellable unit before requesting a new shelf label.",
    "Scan the new label at the register and log the reprint reason.",
    "A mismatch during the verification scan requires a corrected master record.",
  ],
  [
    "Click and collect handover",
    "Ask for the collection reference, locate the numbered bay and count the packages with the customer.",
    "Record the collection time and close the reservation after the packages change hands.",
    "If the reference points to another location, contact that desk before releasing anything.",
  ],
  [
    "Interstore inquiries",
    "Use the directory to identify the correct branch. Ask the receiving colleague to check the physical shelf.",
    "Write the branch name and confirmation time in the inquiry note.",
    "A displayed balance without a physical check cannot guarantee availability.",
  ],
  [
    "Seasonal stock rotation",
    "Arrange incoming seasonal items behind existing sellable units. Recheck display quantities against the campaign plan.",
    "Log items moved to secondary storage with their new locations.",
    "Quarantine units whose packaging obscures the required article information.",
  ],
  [
    "Signage translation",
    "Read the approved language pair from the signage register. Ask a second colleague to compare accents and numbers.",
    "Record the language, revision date and location for each installed sign.",
    "Retain the previous approved text until the replacement has been reviewed.",
  ],
  [
    "Service desk handover",
    "Review unresolved customer cases with the next colleague. Summarize the promised next action and deadline.",
    "Each case keeps its original reference and the name of the responsible role.",
    "Escalate a missed commitment to the duty lead before the outgoing shift leaves.",
  ],
  [
    "Staff induction",
    "Demonstrate the service route and storage layout using a sample transaction. Invite the trainee to repeat the workflow.",
    "Record the demonstrated tasks and one follow-up observation for the next shift.",
    "Assign supervised practice if an essential step was missed.",
  ],
  [
    "Weekly ordering",
    "Combine confirmed demand with the latest counted balance. Account for open purchase orders and in-transit stock.",
    "Record the proposed quantity and the reason for changing the previous order.",
    "A supplier allocation smaller than expected prompts a review of local reservations.",
  ],
  [
    "Shelf plan review",
    "Compare the bay layout with the current plan. Check that neighbouring labels have not shifted after replenishment.",
    "Mark the revised position on the bay map and date the correction.",
    "Keep temporary seasonal changes on a separate overlay until they are approved.",
  ],
  [
    "Courier collection",
    "Stage outbound parcels by route and match them to the manifest before the driver arrives.",
    "Count sealed parcels together and keep the signed collection reference.",
    "Hold unlisted parcels until the dispatch record is corrected.",
  ],
  [
    "Customer feedback",
    "Record the customer's concern in their chosen language. Summarize the observed issue separately from the requested remedy.",
    "Assign an owner and a review date. Return a case reference to the customer.",
    "Route repeated issues from different branches to the regional review meeting.",
  ],
  [
    "Equipment checks",
    "Review the scanner, label printer and charging stations before the busiest trading period.",
    "Record the asset identifier and observed condition in the equipment register.",
    "Move a failing device out of circulation and issue a checked spare.",
  ],
  [
    "Stockroom zoning",
    "Keep returns, outgoing transfers and sellable stock in their marked bays. Verify each location label from the main aisle.",
    "Record moved cartons against their destination zone and update the location map.",
    "Unidentified stock stays in the inspection area until purchasing confirms its origin.",
  ],
  [
    "Branch comparisons",
    "Compare like-for-like trading days and document local events that affected traffic. Check both stores used the same period.",
    "Publish counts alongside rates so a reader can see the denominator.",
    "Flag a partial trading day separately before comparing performance.",
  ],
  [
    "Month-end review",
    "Gather outstanding transfers, unresolved discrepancies and open returns from each shift ledger.",
    "Reconcile each case against its latest physical evidence and assign a named follow-up role.",
    "Keep unresolved cases open across the period boundary and record the reason.",
  ],
];
const body = procedures.flatMap(([title, action, evidence, exception], i) => [
  {
    text: "NORTHLINE RETAIL   /   FIELD MANUAL",
    color: "#245486",
    fontSize: 11,
    ...(i ? { pageBreak: "before" } : {}),
  },
  { text: title, fontSize: 24, bold: true, margin: [0, 14, 0, 10] },
  {
    text: `Procedure ${String(i + 1).padStart(2, "0")}   ·   Store operations   ·   Internal training edition`,
    color: "#445566",
    margin: [0, 0, 0, 22],
  },
  { text: "At the branch", bold: true },
  { text: action, margin: [0, 5, 0, 18] },
  { text: "Evidence to retain", bold: true },
  { text: evidence, margin: [0, 5, 0, 18] },
  { text: "Exception handling", bold: true },
  { text: exception, margin: [0, 5, 0, 20] },
  {
    table: {
      widths: ["auto", "*"],
      body: [
        ["Handover field", "Training exercise"],
        [
          "Observation",
          "Describe what the colleague can verify at the branch.",
        ],
        ["Decision", exception],
        ["Review", "Identify who will check completion at the next handover."],
      ],
    },
  },
]);
async function makePDF(path, content) {
  const buffer = await new Promise((resolve) =>
    pdf
      .createPdf({
        pageSize: "A4",
        pageMargins: 50,
        defaultStyle: { font: "Roboto", fontSize: 12 },
        content,
      })
      .getBuffer(resolve),
  );
  writeFileSync(path, buffer);
}
await makePDF(join(pos, "northline-field-manual.pdf"), body);
await makePDF(join(neg, "image-only.pdf"), [
  {
    canvas: [{ type: "rect", x: 20, y: 20, w: 200, h: 100, color: "#446688" }],
  },
]);
writeFileSync(
  join(pos, "store-directory.md"),
  "# Northline Retail\n\n## Store directory\n\n| Branch | District | Hours |\n| --- | --- | --- |\n| Alder | North Quay | 09:00–18:00 |\n| Cedar | Market Square | 10:00–19:00 |\n\n## Handover\n\n- Confirm the branch.\n  - Check holiday hours.\n  - Ask for physical stock.\n\n```text\n# This is a sample label, not a section.\n```\n",
);
writeFileSync(
  join(pos, "handover.txt"),
  "\uFEFFBranch handover\r\n\r\nCafé pickup · Montréal · 東京 · Київ\r\n\r\n\r\n\r\nWhen the customer requests an interstore transfer after the collection route has closed, record the receiving branch and explain that confirmation depends on the next physical count rather than the balance displayed during the previous shift.\u0007\r\n",
);
for (const [name, source] of Object.entries({
  "service.ts":
    "// Pickup window in whole hours\r\nexport function pickupWindow(readyHour: number): number {\r\n    return readyHour + 2;\r\n}\r\n",
  "stock.js":
    "export function available(onHand, reserved) {\n  return Math.max(0, onHand - reserved);\n}\n",
  "returns.py":
    "def eligible(age_days: int, unused: bool) -> bool:\n    # Count calendar days.\n    return unused and age_days <= 30\n",
  "Branch.java":
    "record Branch(String district, int bays) {\n    boolean hasPickup() { return bays > 0; }\n}\n",
  "Store.kt":
    "fun needsCount(expected: Int, observed: Int): Boolean {\n    return expected != observed\n}\n",
  README:
    "Northline Retail training collection\nUse the field manual and directory together for shift handover.\n",
}))
  writeFileSync(join(pos, name), source);
for (const [name, bytes] of [
  ["empty.txt", ""],
  ["unsupported.xyz", "Northline fixture"],
  ["duplicate.md", readFileSync(join(pos, "store-directory.md"))],
  ["corrupt.pdf", "%PDF-1.7\ninvalid training fixture"],
  ["invalid.txt", Buffer.from([0xc3, 0x28])],
])
  writeFileSync(join(neg, name), bytes);
writeFileSync(
  join(neg, "requests.json"),
  JSON.stringify(
    {
      unsafeNames: ["../directory.md", "folder/service.ts"],
      oversized,
      overCharacterLimit,
    },
    null,
    2,
  ),
);
