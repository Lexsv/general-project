export type QuestionContract = {
  question: string;
  reference: string;
  format: "integer" | "integer-array";
};

export type AnswerCheck = {
  format: "valid" | "invalid";
  completeness: "complete" | "incomplete" | "unknown";
  correctness: "correct" | "incorrect" | "unassessed";
};

function parseAnswer(
  format: QuestionContract["format"],
  text: string,
): number[] | undefined {
  const value = text.trim();
  if (format === "integer") {
    if (!/^[+-]?\d+$/.test(value)) return;
    const integer = Number(value);
    return Number.isSafeInteger(integer) ? [integer] : undefined;
  }
  if (
    format !== "integer-array" ||
    !value.startsWith("[") ||
    !value.endsWith("]")
  )
    return;
  // Validate literal syntax before numeric conversion so a rounded decimal cannot pass.
  const fields = value.slice(1, -1);
  if (/^[ \t\r\n]*$/.test(fields)) return [];
  const items = fields.split(",");
  if (
    !items.every((item) => /^[ \t\r\n]*-?(?:0|[1-9]\d*)[ \t\r\n]*$/.test(item))
  )
    return;
  const integers = items.map(Number);
  return integers.every(Number.isSafeInteger) ? integers : undefined;
}

export function questionValidator(contract: QuestionContract) {
  const { format } = contract;
  const expected = parseAnswer(format, contract.reference);
  if (!contract.question.trim() || !expected)
    throw new Error("Invalid question or expected answer.");
  return (
    text: string,
    finish: "complete" | "output-limit" | "incomplete",
  ): AnswerCheck => {
    const actual = parseAnswer(format, text);
    const correct =
      actual &&
      actual.length === expected.length &&
      actual.every((n, i) => n === expected[i]);
    return {
      format: actual ? "valid" : "invalid",
      completeness:
        finish === "complete"
          ? actual
            ? "complete"
            : "unknown"
          : finish === "output-limit" && correct
            ? "complete"
            : "incomplete",
      correctness: actual ? (correct ? "correct" : "incorrect") : "unassessed",
    };
  };
}
