import { MemoryValidationError, type MemoryProposal } from "./memory-proposal.ts";
import {
  canonicalDay,
  explicitDate,
  locateEvidence,
  rosterReplacement,
  replacedRoster,
} from "./topic-evidence.ts";
import {
  clarificationSelects,
  identifiesTopic,
  topicWords,
  versions,
  type Catalog,
  type Source,
  compareSource,
} from "./topic-cards.ts";

const clean = (s: string) =>
  s
    .trim()
    .replace(/[.!;]+$/u, "")
    .trim()
    .toLowerCase();
const ambiguous = () => {
  throw Error("The memory target is ambiguous. Specify the topic.");
};
const unsupported = () => {
  throw Error("Unsupported field evidence.");
};
const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const wrap = (s: string) => " " + words(s).join(" ") + " ";
const scalarLabels: Record<string, string[]> = {
  status: ["статус", "состояние"],
  requirement: ["требование", "условие", "ограничение", "constraint"],
  goal: ["цель"],
  version: ["версия", "версию", "версии"],
  approach: ["подход", "способ", "решение"],
  scope: ["covers", "cover", "excludes", "exclude", "область", "охватывает", "constraint", "ограничение"],
};
function fieldLabel(field: string, clause: string) {
  return [field, ...(scalarLabels[field.toLowerCase()] ?? [])].some((label) =>
    wrap(clause).includes(wrap(label)),
  );
}
const restrictionPolarity =
  /\b(?:no|not|never|neither|nor|cannot|without|except|excluding|exclude[sd]?|but|false)\b|\b\p{L}+n['’]t\b|(?:^|\s)(?:не|нет|кроме|без)(?=\s|$)/iu;
const restrictionStatement = (clause: string) =>
  clean(clause).replace(/^(?:remember|запомни)(?:\s*:\s*|\s+)/iu, "");
// Short scalar evidence is safe only when the omitted declaration head is
// affirmative. Negation/exclusion in the head or operator requires the complete
// statement; trailing restrictions remain part of the value, never substrings.
function restrictionValue(field: string, clause: string) {
  const labels = [field, ...(scalarLabels[field.toLowerCase()] ?? [])]
    .map(label => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const declaration = clean(clause);
  const match = declaration.match(new RegExp(
    "(?:^|\\s)(?:" + labels.join("|") + ")(?:\\s+(?:is|are))?\\s*:?\\s+(.+)$", "iu",
  ));
  if (!match || restrictionPolarity.test(declaration.slice(0, declaration.length - match[1].length)))
    return undefined;
  return match[1];
}

const restrictionField = (field: string) => /^(?:scope|requirement|[a-z_]+_requirement)$/iu.test(field);
const sourceClauses = (text: string) => [...text.matchAll(/(?:[^.;!?\n]|\.(?=\S))+[.;!?]?/gu)];
const restrictionForms = (field: string, clause: string) =>
  [clean(clause),restrictionStatement(clause),restrictionValue(field,clause)].filter((v):v is string=>v!==undefined);

// Compatibility for the existing wire schema: derive equivalent restriction
// spans before validation. Do not normalize arbitrary substrings or qualifiers.
function groundedRestrictions(
  topic: Extract<MemoryProposal["topic"],{kind:"write"}>, catalog: Catalog, message: string,
) {
  const result=structuredClone(topic), original=catalog.pending?.text ?? message;
  const clauses=sourceClauses(original);
  for (const [u,update] of result.updates.entries()) {
    const grouped=new Map<RegExpMatchArray,number[]>();
    for (const [i,edit] of update.edits.entries()) {
      if (edit.kind !== "set" || !restrictionField(edit.field)) continue;
      const span=locateEvidence(edit.evidence.quote,original);
      const clause=clauses.find(c=>c.index!<=span.start && span.start+span.text.length<=c.index!+c[0].length);
      if (!clause) throw new MemoryValidationError({code:"source_span",path:`topic.updates[${u}].edits[${i}].evidence`,message:"Unsupported field evidence.",repairable:true});
      grouped.set(clause,[...(grouped.get(clause) ?? []),i]);
    }
    const remove=new Set<number>();
    for (const [clause,indices] of grouped) {
      const edits=indices.map(i=>update.edits[i]).filter(e=>e.kind==="set");
      if (edits.length>1 && edits.every(e=>e.field!=="scope")) {
        const target=update.target;
        const existing=target.kind==="existing" ? catalog.cards.find(card=>card.id===target.card) : undefined;
        // Canonicalizing a new compound group must not strand established field
        // histories or overwrite a different committed requirement.
        if (existing?.changes.some(change=>change.field==="requirement" || edits.some(edit=>edit.field===change.field)))
          throw new MemoryValidationError({code:"target",path:`topic.updates[${u}].edits`,message:"Compound restriction must reuse its existing field.",repairable:true});
        const spans=edits.map(e=>locateEvidence(e.evidence.quote,original)).sort((a,b)=>a.start-b.start);
        let end=clause.index!;
        const connector=(text:string)=>/^(?:\s|[,.!;]|\b(?:and|or)\b|(?:^|\s)(?:и|или)(?=\s|$))*$/iu.test(text);
        if (edits.some(e=>clean(e.value)!==clean(e.evidence.quote)) ||
            spans.some(span=>{const valid=span.start>=end && connector(original.slice(end,span.start));end=span.start+span.text.length;return !valid;}) ||
            !connector(original.slice(end,clause.index!+clause[0].length)))
          throw new MemoryValidationError({code:"restriction_coverage",path:`topic.updates[${u}].edits`,message:"Unsupported field evidence.",repairable:true});
        update.edits[indices[0]]={kind:"set",field:"requirement",value:clause[0].trim(),evidence:{...edits[0].evidence,quote:clause[0].trim()}};
        indices.slice(1).forEach(i=>remove.add(i));
      } else for(const [n,edit] of edits.entries()) {
        const value=clean(edit.value);
        if (!restrictionForms(edit.field,clause[0]).includes(value) ||
            !clean(edit.evidence.quote).includes(value))
          throw new MemoryValidationError({code:"value_mismatch",path:`topic.updates[${u}].edits[${indices[n]}].value`,message:"Unsupported field evidence.",repairable:true});
        // Keep the authorized value (including existing display formatting),
        // while selecting its exact original span from a broader quotation.
        edit.evidence.quote=locateEvidence(edit.value.trim(),original).text;
      }
    }
    update.edits=update.edits.filter((_,i)=>!remove.has(i));
  }
  return result;
}

// A compound goal must be an unqualified task objective, not arbitrary prose
// that may encode another scope or command. This positive MVP vocabulary is
// intentionally closed: unknown modifiers fail validation, irrespective of
// polarity keywords. Product identifiers and explicitly quoted names are data.
const goalAction = /^(?:to\s+)?(?:prepare|review|audit|test|check|inspect|deploy|подготовить|проверить|исследовать|развернуть)\s+/iu;
const goalNouns = new Set(words(
  "a an the task project service system application configuration settings cache authentication retention audit review deployment " +
  "задачу проект сервис систему приложение настройки кеша кэша аутентификацию аудит проверку сервиса системы приложения",
));
function unqualifiedGoal(goal: string) {
  const action = goal.match(goalAction);
  if (!action) return false;
  const object = goal.slice(action[0].length).replace(/«[^«»]+»|"[^"]+"/gu, " namedentity ");
  const tokens = object.split(/\s+/u).filter(Boolean);
  return tokens.length > 0 && tokens.every(token => goalNouns.has(token.toLowerCase()) ||
    token === "namedentity" || /^(?=[\w.-]*\d)(?=[\w.-]*[a-z])[\w.-]+$/iu.test(token));
}

// Inspect the original instruction before any edit/evidence selection. A model
// cannot evade this check with notes, a different field, or an empty edits list.
// Return only clauses whose independence from the complete goal was established;
// their own restriction/value validation still runs below.
function completeGoalContext(
  clauses: RegExpMatchArray[],
  description: string,
  target: Extract<MemoryProposal["topic"], {kind:"write"}>["updates"][number]["target"],
  edits: Extract<MemoryProposal["topic"], {kind:"write"}>["updates"][number]["edits"],
) {
  const declarations = clauses.map(clause => restrictionStatement(clause[0]).match(
    /^(?:(?:my|our) goal is|(?:моя|наша) цель\s*[—–-])\s*(.+)$/iu,
  ));
  const index = declarations.findIndex(Boolean);
  if (index < 0) {
    if (clauses.some(clause => fieldLabel("goal",clause[0]))) return unsupported();
    return clauses;
  }
  if (index !== 0 || declarations.filter(Boolean).length !== 1) return unsupported();
  const goal = declarations[0]![1];
  const sameGoal = (value: string) => clean(value).replace(/^to\s+/u, "") === goal.replace(/^to\s+/u, "");
  if (!unqualifiedGoal(goal) ||
      !(sameGoal(description) || target.kind === "existing" &&
        edits.some(edit => edit.kind === "set" && edit.field === "goal" && sameGoal(edit.value))))
    return unsupported();
  const goalTerms = new Set(topicWords(goal));
  for (const clause of clauses.slice(1)) {
    const text = clean(clause[0]);
    // Shared subject/action words may qualify the objective, rather than add
    // an independent constraint. Unknown relationships require clarification.
    if (words(text).some(word => goalAction.test(word + " ")) ||
        topicWords(text).some(word => goalTerms.has(word) && word !== "the"))
      return unsupported();
    if (!edits.some(edit => (edit.kind === "append_note" || edit.kind === "set") &&
        (edit.kind === "append_note" ? clean(edit.evidence.quote) === text :
          restrictionForms(edit.field,clause[0]).includes(clean(edit.value)) && clause[0].includes(edit.evidence.quote)))) return unsupported();
  }
  return clauses.slice(1);
}

// The scalar contract cannot interpret compound restrictions. Before allowing
// evidence to select one clause, prove every omitted clause is independent.
// Unknown/implicit subjects, corrections and dependent qualifiers fail closed,
// regardless of their wording or whether they precede the cited declaration.
function completeRestrictionContext(
  clauses: RegExpMatchArray[], selected: RegExpMatchArray,
  mention: ReturnType<typeof locateEvidence>, fields: string[],
) {
  if (clauses.length === 1) return;
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const names = [...new Set(["scope", "version", ...Object.keys(scalarLabels), ...fields])];
  const operators = new Map(names.flatMap(field =>
    [field, ...(scalarLabels[field] ?? [])].map(label => [label, field] as const)));
  const declaration = new RegExp(
    "^(?:the|a|an) ([\\p{L}-]+(?: [\\p{L}-]+){0,5}?) (" +
    [...operators.keys()].map(escape).join("|") + ")(?: is| are)?\\s+(.+)$", "iu",
  );
  const head = (text: string) => {
    const match = restrictionStatement(text).match(declaration);
    if (!match || restrictionPolarity.test(match[1])) return;
    return { subject: words(match[1]), field: operators.get(match[2].toLowerCase()), value: match[3] };
  };
  const anchor = clauses.find(c => c.index! <= mention.start &&
    mention.start + mention.text.length <= c.index! + c[0].length);
  const target = anchor && head(anchor[0]);
  // The model cannot move the evidence onto a neighbouring entity's statement.
  if (!target || anchor !== selected || target.field !== "scope") return unsupported();
  const otherFieldCommand = new RegExp(
    "^(?:(?:do not|never|don't) )?(?:change|update|replace) (?:the )?(" +
    names.filter(f => f !== "scope").map(escape).join("|") + ")$", "iu",
  );
  for (const clause of clauses) {
    if (clause === selected) continue;
    const text = restrictionStatement(clause[0]);
    if (otherFieldCommand.test(text)) continue;
    const other = head(text);
    if (other) {
      // Independence is proven only for a simple separate declaration, not
      // prose which could contain another command or a qualifier of this edit.
      if (!/^[\p{L}\p{N}._-]+(?:\s*(?:,|and|or)\s+[\p{L}\p{N}._-]+)*$/u.test(other.value))
        return unsupported();
      const sameSubject = other.subject.join(" ") === target.subject.join(" ");
      if (sameSubject && other.field !== "scope" &&
          /^[\p{L}\p{N}._-]+$/u.test(other.value) && !restrictionPolarity.test(other.value)) continue;
      // Only a distinct, explicitly named subject with no reference back to
      // this target can establish independence. Overlap remains ambiguous.
      if (!target.subject.some(word => words(text).includes(word)) &&
          !/\b(?:it|its|this|that|same|former|latter|above)\b/iu.test(text)) continue;
    }
    return unsupported();
  }
}
const conditional =
  /(?:^|[^\p{L}])(?:не|нет|если|возможно|может быть|отмен[а-яё]*|вместо|not|never|if|maybe|instead of|cancelled)(?!\p{L})|[?？]/iu;

// Ground identity in the user's title, including qualifiers a short model quote
// may omit. Generic category words can narrow candidates but cannot select one.
const genericTerms = new Set(
  topicWords(
    "trip trips holiday vacation plan planning project task поездка путешествие отдых планирование проект задача the for with про для",
  ),
);
const planningLead =
  /^(?:(?:(?:let['’]s|let us|please|I want to|I['’]d like to)\s+)?(?:start planning|plan|organize|create)|(?:давай(?:те)?\s+)?(?:спланируем|запланируем|начнём планировать|начнем планировать|создадим))\s+/iu;
const distinctLabel =
  /^(?:(?:a|an|the)\s+)?(?:(?:separate|another|distinct|отдельн[а-яё]*|друг(?:ая|ую|ой|ое))\s+|(?:new|нов[а-яё]*)\s+(?=trip|plan|project|task|topic|journey|поездк|проект|задач|тем|путешеств))/iu;
const withoutArticle = (s: string) => clean(s).replace(/^(?:a|an|the)\s+/u, "");

function creationReference(
  message: string,
  mention: ReturnType<typeof locateEvidence>,
) {
  const start = message.slice(0, mention.start).search(/[^.!?;\n]*$/u);
  const clause = message
    .slice(start)
    .split(/[.!?;\n]/u)[0]
    .trim();
  const heading = clause.split(":")[0].trim();
  const named = heading.includes(mention.text.trim().replace(/[.!?]$/u, ""))
    ? heading
    : mention.text;
  return clean(named.replace(planningLead, ""));
}

function resolveCreation(catalog: Catalog, reference: string) {
  if (distinctLabel.test(reference)) return { kind: "new" } as const;
  const terms = topicWords(reference);
  const labels = catalog.cards.map((card) => ({
    card,
    terms: new Set(topicWords([card.description, ...card.tags].join(" "))),
  }));
  const specific = terms.filter((t) => !genericTerms.has(t));
  const candidates = labels.filter((c) =>
    (specific.length ? specific : terms).some((t) => c.terms.has(t)),
  );
  if (!candidates.length) return { kind: "new" } as const;
  const matches = candidates.filter(
    (c) => specific.length && specific.every((t) => c.terms.has(t)),
  );
  if (
    matches.length === 1 &&
    identifiesTopic(catalog.cards, matches[0].card.id, reference)
  )
    return { kind: "existing", card: matches[0].card } as const;
  return { kind: "clarify", cards: candidates.map((c) => c.card) } as const;
}

function isPlanningLabel(clause: string, mention: string) {
  const statement = clean(clause);
  if (
    !planningLead.test(statement) ||
    /[:,;!?]|\s(?:and then|so that|потом|чтобы)\s/iu.test(statement)
  )
    return false;
  const label = withoutArticle(statement.replace(planningLead, "")).replace(
    distinctLabel,
    "",
  );
  const name = withoutArticle(clean(mention).replace(planningLead, "")).replace(
    distinctLabel,
    "",
  );
  // The citation can name just the destination in a longer planning request.
  // A second assertion needs its own evidence, not the planning directive.
  return (
    label === name ||
    (label.includes(name) &&
      !/[0-9]|\s(?:and|must|will|is|are|и|нужно|надо|обязательно|берёт|будет)\s/iu.test(
        label,
      ))
  );
}

type ProposalTopic = MemoryProposal["topic"];
type Assignment = Extract<
  Extract<ProposalTopic, { kind: "write" }>["updates"][number]["edits"][number],
  { kind: "assign" }
>;

function assignmentObject(edit: Assignment, statement: string) {
  const actor = clean(edit.person),
    text = clean(statement),
    item = clean(edit.item);
  for (const verb of [
    "берёт",
    "берет",
    "несёт",
    "несет",
    "takes",
    "brings",
    "will bring",
  ]) {
    const prefix = actor + " " + verb + " ";
    if (!text.startsWith(prefix)) continue;
    const object = text.slice(prefix.length);
    if (object && [object, verb + " " + object, text].includes(item))
      return object;
  }
}

// Compare the substance of repairs. A nonexistent pending source can only be
// corrected to current if its exact quote already exists there. Execution
// still validates the original wire source independently on every attempt.
/** Repair may restore omitted restriction text, never redirect a claim. The
 * caller still maps the repaired proposal against the original source. */
export function repairsRestriction(
  before: Extract<ProposalTopic, {kind:"write"}>, after: Extract<ProposalTopic, {kind:"write"}>,
  catalog: Catalog, message: string,
): boolean {
  const candidate = structuredClone(after);
  if (before.updates.length !== candidate.updates.length) return false;
  for (let i=0;i<before.updates.length;i++) {
    const old = before.updates[i], next = candidate.updates[i];
    if (old.edits.length !== next.edits.length) return false;
    for (let j=0;j<old.edits.length;j++) {
      const a=old.edits[j], b=next.edits[j];
      if (a.kind === "set" && b.kind === "set" && a.value !== b.value) {
        if (!["scope","requirement"].includes(a.field) || a.field !== b.field ||
            !clean(b.value).includes(clean(a.value)) || clean(b.value) !== clean(b.evidence.quote)) return false;
        b.value=a.value;
      }
    }
  }
  return repairClaims(before,catalog,message) === repairClaims(candidate,catalog,message);
}

export function repairClaims(
  topic: Extract<ProposalTopic, { kind: "write" }>,
  catalog: Catalog,
  message: string,
) {
  try { topic=groundedRestrictions(topic,catalog,message); } catch { /* Invalid claims remain comparable; the mapper still rejects them. */ }
  const citation = (span: Assignment["evidence"]) => {
    if (
      span.source === "pending" &&
      !catalog.pending &&
      message.includes(span.quote)
    )
      return { ...span, source: "current" as const };
    return span;
  };
  const comparable = resolveProposalTarget(
    {
      ...topic,
      updates: topic.updates.map(({ target, edits }) => ({
        target: { ...target, mention: citation(target.mention) },
        edits: edits.map((edit) =>
          edit.kind === "assign"
            ? {
                ...edit,
                item: assignmentObject(edit, edit.evidence.quote) ?? edit.item,
                evidence: citation(edit.evidence),
              }
            : { ...edit, evidence: citation(edit.evidence) },
        ),
      })),
    },
    catalog,
    message,
  );
  // An ambiguous proposal cannot gain equivalence through its clarification text.
  const write = comparable.kind === "write" ? comparable : topic;
  // An existing target is identified by its card ID. Its mention is proof
  // checked anew by the mapper, not part of the edit being authorized.
  // Compare edit sources as before: a clarification cannot change authorship.
  return JSON.stringify(write, (key, value) => {
    if (key === "target" && value.kind === "existing")
      return { kind: "existing", card: value.card };
    if (key === "quote") return undefined;
    if (key === "value" && typeof value === "string") return clean(value);
    return value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((k) => [k, value[k]]),
        )
      : value;
  });
}

// Resolve before comparing repair claims so a corrected wire handle for the
// same verified card does not look like a request to edit a different card.
export function resolveProposalTarget(
  topic: MemoryProposal["topic"],
  catalog: Catalog,
  message: string,
): MemoryProposal["topic"] {
  if (topic.kind !== "write" || topic.updates.length !== 1) return topic;
  const { target, edits } = topic.updates[0];
  if (target.kind !== "new" || target.mention.source !== "current")
    return topic;
  let span;
  try {
    span = locateEvidence(target.mention.quote, message);
  } catch {
    return topic;
  } // The mapper will reject the original invalid citation.
  const resolution = resolveCreation(catalog, creationReference(message, span));
  if (resolution.kind === "clarify") {
    const titles = resolution.cards.map((c) => c.description).join(" / ");
    return {
      kind: "clarify",
      intent: "write",
      question:
        (/[а-яё]/iu.test(message)
          ? "Какую задачу вы имеете в виду? "
          : "Which task do you mean? ") + titles,
    };
  }
  if (resolution.kind === "existing") {
    return {
      kind: "write",
      updates: [
        {
          target: {
            kind: "existing",
            card: resolution.card.id,
            mention: target.mention,
          },
          edits,
        },
      ],
    };
  }
  return topic;
}

// A text exercise has an explicit read-only instruction and a supplied
// passage. A colon delimits the passage; after a full stop require quotation
// or a verbatim specimen. A second independent instruction is not a passage.
function isTextExercise(message: string) {
  const match = /^(?:please\s+)?(?:read|summari[sz]e|translate|proofread|перескажи|прочти|прочитай|переведи)\s+((?:(?:the|this|following|sample|этот|следующий|данный)\s+)*(?:text|passage|excerpt|sample|текст|отрывок|образец)(?: текста)?)([.:])\s*([\s\S]+)$/iu.exec(message.trim());
  if (!match) return false;
  const [, object, separator, passage] = match;
  if (/^["«“]/u.test(passage)) return /^(?:"[^"]+"|«[^»]+»|“[^”]+”)[.!]?$/u.test(passage);
  if (separator === ":" && !/[.!?;\n].*\S/su.test(passage)) return true;
  const sentences = passage.split(/[.!?]+/u).map(s => s.trim()).filter(Boolean);
  return sentences.length > 0 && sentences.every(s => s.toLowerCase() === object.toLowerCase());
}

export function mapMemoryTopic(
  topic: MemoryProposal["topic"],
  catalog: Catalog,
  message: string,
  source: Source,
) {
  if (
    catalog.pending?.intent === "read" &&
    (topic.kind === "dialogue" || topic.kind === "write")
  ) {
    const selected = catalog.cards.filter((c) =>
      clarificationSelects(catalog.cards, c.id, message),
    );
    if (selected.length === 1)
      return { action: "read", queries: [{ id: selected[0].id }] };
  }
  if (
    catalog.pending?.intent === "write" &&
    (topic.kind === "dialogue" || topic.kind === "read") &&
    catalog.cards.some((c) =>
      clarificationSelects(catalog.cards, c.id, message),
    )
  ) {
    throw Error("A resolved pending update requires a grounded write.");
  }
  if (topic.kind === "abstain") {
    if (!catalog.pending && isTextExercise(message)) return { action: "dialogue", textOnly: true };
    throw Error("The proposed memory change could not be grounded.");
  }
  if (topic.kind === "read") {
    if (!topic.queries.length) throw Error("Missing memory query.");
    return {
      action: "read",
      purpose: topic.purpose,
      queries: topic.queries.map(({ card, field, selector }) => {
        if (
          catalog.pending &&
          !clarificationSelects(catalog.cards, card, message)
        )
          ambiguous();
        if (!field && selector.kind !== "current")
          throw Error("Historical lookup requires a field.");
        const selection =
          selector.kind === "at_change"
            ? { at: { field: selector.field, version: selector.version } }
            : selector.kind === "time"
              ? { time: selector.utc }
              : selector.kind === "version"
                ? { version: selector.number }
                : selector.kind === "history"
                  ? { history: true }
                  : {};
        return { id: card, ...(field ? { field } : {}), ...selection };
      }),
    };
  }
  if (topic.kind !== "write") return { ...topic, action: topic.kind };
  topic = groundedRestrictions(topic,catalog,message);
  const pending = catalog.pending;
  if (pending?.intent === "read" || !topic.updates.length) return ambiguous();
  const multi = topic.updates.length > 1;
  const targets = new Set<string>();
  // Every explicitly named candidate in a multi-topic instruction needs
  // a disposition. A repaired response cannot silently save a prefix.
  const mentionedCards = new Set<string>();
  for (const token of topicWords(message)) {
    const matches = catalog.cards.filter((c) =>
      topicWords([c.description, ...c.tags].join(" ")).includes(token),
    );
    if (matches.length === 1) mentionedCards.add(matches[0].id);
  }
  const updates = topic.updates.map(({ target, edits }) => {
    if (target.mention.source !== "current") return ambiguous();
    const mention = locateEvidence(target.mention.quote, message);
    const card =
      target.kind === "existing"
        ? catalog.cards.find((c) => c.id === target.card)
        : undefined;
    if (target.kind === "existing" && !card) return ambiguous();
    const id = card?.id ?? "new";
    if (targets.has(id) || (multi && (!card || !edits.length || pending)))
      return ambiguous();
    targets.add(id);
    let description =
      target.kind === "new" ? target.description : card!.description;
    let tags = target.kind === "new" ? target.tags : card!.tags;
    const original = pending?.text ?? message;
    const substitution = edits.length === 1 && edits[0].kind === "set_roster"
      ? rosterReplacement(locateEvidence(edits[0].evidence.quote, original).text) : undefined;
    if (substitution?.destination) {
      const destination = resolveCreation(catalog, substitution.destination);
      if (destination.kind !== "existing" || destination.card.id !== id) return ambiguous();
    }
    const explicit =
      card && (identifiesTopic(catalog.cards, id, mention.text) ||
        (!!substitution?.destination && mention.text.includes(substitution.destination)));
    if (pending && (!card || !clarificationSelects(catalog.cards,id,message)))
      return ambiguous();
    if (
      card &&
      !explicit &&
      (multi ||
        pending ||
        catalog.active !== id ||
        catalog.cards.some((c) =>
          identifiesTopic(catalog.cards, c.id, message),
        ))
    )
      return ambiguous();
    if (
      !card &&
      (pending ||
        !topicWords(description).some((w) =>
          topicWords(mention.text).includes(w),
        ))
    )
      return ambiguous();
    const origin = pending?.source ?? source;
    // Decimal/version dots belong to their token, not to a sentence boundary.
    const clauses = sourceClauses(original);
    const restrictionClauses = completeGoalContext(clauses,description,target,edits);
    const scopeCards = card
      ? catalog.cards
      : [...catalog.cards, { id, description, tags, changes: [] }];
    const owners = (text: string) => {
      const found = new Set<string>();
      for (const token of topicWords(text)) {
        const matching = scopeCards.filter((c) =>
          topicWords([c.description, ...c.tags].join(" ")).includes(token),
        );
        if (matching.length === 1) found.add(matching[0].id);
      }
      return found;
    };
    const changes = new Map<
      string,
      {
        field: string;
        value: string | string[];
        evidence: string | { instruction: string; clarification: string };
      }
    >();
    let redundantWithdrawal: {person:string; evidence:string} | undefined;
    for (const edit of edits) {
      if (edit.evidence.source !== (pending ? "pending" : "current"))
        return unsupported();
      let span = locateEvidence(edit.evidence.quote, original);
      // A full list may be followed by a corroborating withdrawal. Use the
      // declaration as its citation only after checking both original sentences.
      if (edit.kind === "set_roster") {
        const first = clauses.findIndex(c=>c.index! + c[0].length > span.start);
        const next = clauses[first+1];
        const departed = next?.[0].trim().match(/^([\p{Lu}][\p{L}'’-]*) не (?:едет|поедет|идёт|идет)[.!]?$/u);
        if (first >= 0 && departed && !substitution) {
          const declaration = clauses[first][0].trim();
          const alsoCited = span.text === original.slice(clauses[first].index!,next.index!+next[0].length).trim();
          if (edit.names.some(n=>clean(n)===clean(departed[1]))) return unsupported();
          if (alsoCited || clean(span.text)===clean(declaration)) {
            redundantWithdrawal = {person:departed[1],evidence:next[0].trim()};
            if (alsoCited) span = locateEvidence(declaration, original);
          }
        }
      }
      if (edit.kind==="withdraw" && redundantWithdrawal?.person===edit.person &&
          span.text===redundantWithdrawal.evidence && changes.has("participants")) continue;
      const clause = clauses.find(
        (c) =>
          c.index! <= span.start &&
          span.start + span.text.length <= c.index! + c[0].length,
      );
      if (!clause) return unsupported();
      if (
        multi &&
        !(
          clause.index! <= mention.start &&
          mention.start + mention.text.length <=
            clause.index! + clause[0].length
        )
      )
        return ambiguous();
      if (!pending) {
        // Carry an explicit topic over subsequent sentences, stopping at the
        // next named topic. Never borrow a fact from a neighbouring trip.
        let owner: Set<string> | undefined;
        for (const part of clauses) {
          const named = owners(part[0]);
          if (named.size) owner = named;
          else if (
            /^[^:]+:/u.test(part[0]) &&
            !/^(?:constraint|requirement|goal|ограничение|требование|цель)$/iu.test(part[0].split(":")[0].trim()) &&
            !fieldLabel(
              edit.kind === "set" ? edit.field : "participants",
              part[0].split(":")[0],
            )
          )
            owner = undefined;
          if (part === clause) break;
        }
        if (owner && (owner.size !== 1 || !owner.has(id))) return ambiguous();
        if (
          !owner &&
          clause[0].includes(":") &&
          !clause[0].includes(mention.text) &&
          !/^(?:constraint|requirement|goal|ограничение|требование|цель)$/iu.test(clause[0].split(":")[0].trim()) &&
          !fieldLabel(
            edit.kind === "set" ? edit.field : "participants",
            clause[0].split(":")[0],
          )
        )
          return ambiguous();
        if (!owner && (multi || (!card && !clause[0].includes(mention.text))))
          return ambiguous();
      }
      const text = clean(span.text);
      const field =
        edit.kind === "set"
          ? edit.field
          : edit.kind === "set_roster" || edit.kind === "withdraw"
            ? "participants"
            : "notes";
      if (edit.kind === "set" && field.toLowerCase() === "scope")
        completeRestrictionContext(restrictionClauses, clause, mention, card?.changes.map(change => change.field) ?? []);
      if (
        !pending &&
        edit.kind === "append_note" &&
        isPlanningLabel(clause[0], mention.text) &&
        clause[0].includes(span.text)
      )
        continue;
      if (changes.has(field))
        throw Error(
          "Several edits to the same field need one grounded declaration.",
        );
      const prior =
        card &&
        versions(card, field)
          .filter((v) => compareSource(v, origin) < 0)
          .at(-1)?.value;
      let value: string | string[];
      const completeRestriction = text === clean(clause[0]) || text === restrictionStatement(clause[0]);
      const supportedRestriction = completeRestriction ||
        (edit.kind === "set" && text === restrictionValue(field, clause[0]));
      const uncertainRestriction = /\b(?:if|maybe|perhaps|instead of)\b|если|возможно|[?？]/iu.test(clause[0]);
      if (edit.kind === "set" && field.toLowerCase() === "scope" && uncertainRestriction)
        return unsupported();
      const explicitRestriction = /^(?:remember|запомни)(?:\s|:)/iu.test(original.trim()) &&
        !uncertainRestriction &&
        supportedRestriction;
      if (edit.kind === "set" && (field.toLowerCase() === "scope" || restrictionPolarity.test(clause[0])) &&
          (clean(edit.value) !== text || !supportedRestriction))
        return unsupported();
      if (edit.kind !== "withdraw" && !substitution && conditional.test(clause[0]) && !explicitRestriction)
        return unsupported();
      if (edit.kind === "set" && ["description", "tag"].includes(field)) {
        if (
          !card ||
          !explicit ||
          pending ||
          multi ||
          clean(edit.value) !== text
        )
          return unsupported();
        const directive =
          field === "description"
            ? /(?:rename|description|назов[иё]|переимен|описание)/iu
            : /(?:tag|тег|метк)/iu;
        if (!directive.test(clause[0])) return unsupported();
        if (field === "description") description = span.text;
        else tags = [...new Set([...tags, span.text])];
        continue;
      }
      if (edit.kind === "set") {
        value = edit.value;
        if (/^(?:participants|roster|notes?|участники|заметки)$/iu.test(field))
          return unsupported();
        if (/^(?:date|deadline|дата|срок)$/iu.test(field)) {
          const datePattern =
            /\d{4}-\d{2}-\d{2}|\d{1,2}\s+\p{L}+\s+\d{4}(?:\s+года)?|\p{L}+\s+\d{1,2},?\s+\d{4}/giu;
          const dateText = text.match(datePattern) ?? [text];
          const datesInClause = clause[0].match(datePattern) ?? [];
          if (/\d{4}/u.test(dateText[0])) {
            const day = canonicalDay(dateText[0]);
            if (!day) return unsupported();
            value = day;
          }
          if (
            datesInClause.length === 1 &&
            !explicitDate(edit.value, clean(datesInClause[0]))
          )
            return unsupported();
          if (datesInClause.length > 1) {
            const destination = clause[0].match(
              /(?:\sна|\sto)\s+([^,;.!?]+)[.!]?$/iu,
            )?.[1];
            if (
              datesInClause.length !== 2 ||
              !destination ||
              !explicitDate(edit.value, clean(destination))
            )
              return unsupported();
          }
          if (
            dateText.length !== 1 ||
            !explicitDate(edit.value, clean(dateText[0]))
          )
            return unsupported();
        } else if (
          !(fieldLabel(field, clause[0]) || restrictionField(field) && explicitRestriction && supportedRestriction) ||
          (clean(edit.value) !== text &&
            !text.endsWith(": " + clean(edit.value)) &&
            !text.endsWith(" is " + clean(edit.value)))
        )
          return unsupported();
      } else if (edit.kind === "set_roster" && substitution) {
        if (!card || clean(span.text)!==clean(clause[0])) return unsupported();
        if (!pending && !substitution.destination &&
            catalog.cards.filter(c=> {
              const roster=versions(c,field).filter(v=>compareSource(v,origin)<0).at(-1)?.value;
              return Array.isArray(roster) && roster.includes(substitution.outgoing);
            }).length!==1 && !explicit) return ambiguous();
        const roster = replacedRoster(prior, substitution);
        if (!roster || roster.length!==edit.names.length ||
            !roster.every((n,i)=>n===edit.names[i])) return unsupported();
        value = roster;
      } else if (edit.kind === "set_roster") {
        const declaration = clean(clause[0]).match(
          /(?:^|[:,]\s*|\s)(?:идут|едут|участники|состав|участвуют|participants(?: are)?|attendees are|roster)\s*:?\s+(.+)$/iu,
        );
        const names = declaration?.[1]
          .split(/\s*,\s*|\s+(?:и|and)\s+/iu)
          .map(clean);
        if (
          !names ||
          !names.length ||
          names.length !== edit.names.length ||
          new Set(names).size !== names.length ||
          !edit.names.every(
            (name, i) => clean(name) === names[i] && text.includes(names[i]),
          )
        )
          return unsupported();
        value = edit.names;
      } else if (edit.kind === "withdraw") {
        const escaped = edit.person.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const withdrawal = new RegExp(
          "^(?:" +
            escaped +
            ")\\s+(?:не (?:сможет (?:поехать|прийти)|поедет|едет)|cannot (?:come|attend)|can't come|withdrew)$",
          "iu",
        );
        if (
          !withdrawal.test(text) ||
          !Array.isArray(prior) ||
          !prior.includes(edit.person) ||
          clean(clause[0]) !== text
        )
          return unsupported();
        if (
          !pending &&
          !explicit &&
          catalog.cards.filter((c) => {
            const roster = versions(c, field).at(-1)?.value;
            return Array.isArray(roster) && roster.includes(edit.person);
          }).length > 1
        )
          return ambiguous();
        value = prior.filter((name) => name !== edit.person);
      } else {
        if (edit.kind === "assign") {
          const declaration = clean(clause[0]).split(":").at(-1)!.trim();
          if (declaration !== text) return unsupported();
          if (!assignmentObject(edit, span.text)) return unsupported();
        }
        const old = Array.isArray(prior) ? prior : prior ? [prior] : [];
        value = old.includes(span.text) ? old : [...old, span.text];
      }
      changes.set(field, {
        field,
        value,
        evidence: pending
          ? { instruction: span.text, clarification: mention.text }
          : span.text,
      });
    }
    return {
      id,
      description,
      tags,
      changes: [...changes.values()],
      targetEvidence: mention.text,
    };
  });
  if (
    mentionedCards.size > 1 &&
    [...mentionedCards].some((card) => !targets.has(card))
  )
    return ambiguous();
  return multi
    ? { action: "write", updates }
    : { action: "write", ...updates[0] };
}
