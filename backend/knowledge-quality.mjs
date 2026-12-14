import { randomUUID } from "node:crypto";
import {
  structuralMetrics,
  contextMetrics,
} from "../shared/knowledge-chunk-config.ts";
import { sentenceEnds } from "./knowledge-boundaries.mjs";
import { sha } from "./knowledge-chunk-integrity.mjs";

const [sentence, paragraph, func, code, table, list] = structuralMetrics;
const [heading, signature, enclosing, header, intro, partial] = contextMetrics;
const explanation = {
  [sentence]: "A boundary falls inside a possible sentence.",
  [paragraph]: "A boundary falls inside a paragraph.",
  [func]: "A boundary cuts a detected function or method.",
  [code]: "A boundary cuts a code block.",
  [table]: "A boundary divides a Markdown table.",
  [list]: "A boundary divides a list.",
  [heading]: "Content begins after its governing heading.",
  [signature]: "This function fragment starts after its signature.",
  [enclosing]: "The opening line of this code block is outside the chunk.",
  [header]: "The table header is outside this fragment.",
  [intro]: "This list fragment omits its introduction or first item.",
  [partial]: "The chunk starts or ends within a possible sentence.",
};
function upperBound(rows, pos, key) {
  let a = 0,
    b = rows.length;
  while (a < b) {
    const m = (a + b) >>> 1;
    if (rows[m][key] <= pos) a = m + 1;
    else b = m;
  }
  return a;
}
function inside(rows, pos) {
  const r = rows[upperBound(rows, pos, "start") - 1];
  return r && r.start < pos && pos < r.end ? r : null;
}
export function inspectStructure(doc) {
  const text = doc.normalized_text,
    cp = new Uint32Array(text.length + 1);
  let cu = 0,
    n = 0;
  for (const c of text) {
    cp[cu] = n++;
    cu += c.length;
  }
  cp[cu] = n;
  const lines = Array.from(text.matchAll(/[^\n]*\n|[^\n]+$/g), (m) => ({
    text: m[0].replace(/\n$/, ""),
    start: cp[m.index],
    end: cp[m.index + m[0].trimEnd().length],
  }));
  const ranges = Object.fromEntries(
    [...structuralMetrics, ...contextMetrics].map((k) => [k, []]),
  );
  const supported = new Set(),
    sections = [];
  const markdown = doc.file_type === "Markdown",
    source = doc.file_type === "Source code";
  function support(...k) {
    k.forEach((x) => supported.add(x));
  }
  function add(k, start, end, confidence = "heuristic") {
    if (start < end) ranges[k].push({ start, end, confidence });
  }
  if (markdown) {
    support(code, enclosing, table, header, heading);
    for (const h of doc.structure.sections) {
      const line = lines[h.line - 1];
      if (line) sections.push({ start: line.start, title: h.title });
    }
    sections.forEach((h, i) =>
      add(heading, h.start, sections[i + 1]?.start ?? n),
    );
    for (let i = 0; i < lines.length; i++) {
      const marker = lines[i].text.match(/^ {0,3}(\x60{3,}|~{3,})/);
      if (marker) {
        let j = i + 1;
        while (
          j < lines.length &&
          !new RegExp(
            "^ {0,3}" + marker[1][0] + "{" + marker[1].length + ",}\\s*$",
          ).test(lines[j].text)
        )
          j++;
        const end = lines[Math.min(j, lines.length - 1)].end;
        add(
          code,
          lines[i].start,
          end,
          j < lines.length ? "confirmed" : "heuristic",
        );
        add(enclosing, lines[i].start, end);
        i = j;
        continue;
      }
      if (
        lines[i].text.includes("|") &&
        /^\s*\|?\s*:?-{3,}:?\s*\|/.test(lines[i + 1]?.text ?? "")
      ) {
        let j = i + 2;
        while (j < lines.length && lines[j].text.includes("|")) j++;
        add(table, lines[i].start, lines[j - 1].end, "confirmed");
        add(header, lines[i].start, lines[j - 1].end);
        i = j - 1;
      }
    }
  }
  if (!source) {
    support(sentence, partial, paragraph);
    if (doc.file_type !== "PDF") support(list, intro);
    let i = 0;
    while (i < lines.length) {
      const l = lines[i];
      if (!l.text.trim() || inside(ranges[code], l.start + 1)) {
        i++;
        continue;
      }
      if (supported.has(list) && /^\s*(?:[-*+]|\d+[.)])\s/.test(l.text)) {
        let j = i + 1;
        while (
          j < lines.length &&
          /^\s*(?:[-*+]|\d+[.)])\s/.test(lines[j].text)
        )
          j++;
        add(list, l.start, lines[j - 1].end);
        add(
          intro,
          lines[i - 1]?.text.trim() ? lines[i - 1].start : l.start,
          lines[j - 1].end,
        );
        i = j;
        continue;
      }
      if (
        markdown &&
        (/^\s*#/.test(l.text) || inside(ranges[table], l.start + 1))
      ) {
        i++;
        continue;
      }
      let j = i + 1;
      while (
        j < lines.length &&
        lines[j].text.trim() &&
        !/^\s*(?:[#|]|\x60{3,}|~{3,}|[-*+] |\d+[.)] )/.test(lines[j].text)
      )
        j++;
      add(paragraph, l.start, lines[j - 1].end);
      const group = lines
        .slice(i, j)
        .map((l) => l.text)
        .join("\n");
      let last = 0;
      const ends = sentenceEnds(group);
      if (ends.at(-1) !== group.length) ends.push(group.length);
      let local = 0;
      for (const end of ends) {
        const part = group.slice(last, end),
          body = part.trim(),
          lead = part.length - part.trimStart().length;
        const first = l.start + local + Array.from(part.slice(0, lead)).length,
          limit = first + Array.from(body).length;
        if (body) {
          add(sentence, first, limit);
          add(partial, first, limit);
        }
        local += Array.from(part).length;
        last = end;
      }
      i = j;
    }
  }
  if (source && /\.(?:[cm]?[jt]sx?|py|java|kts?)$/i.test(doc.file_name)) {
    support(func, signature, code, enclosing);
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i],
        t = l.text.trim();
      const py = /^(?:async\s+)?def\s+\w+\s*\(/.test(t);
      const fn =
        py ||
        /\b(?:function|fun)\s+\w+\s*\(|=>\s*\{/.test(t) ||
        /^(?!(?:if|for|while|switch|catch)\b)[\w<>\[\] ,:]+\([^;]*\)\s*(?::[^{}]+)?\s*\{/.test(
          t,
        );
      if (!fn) continue;
      let j = i;
      if (py) {
        const indent = l.text.search(/\S/);
        while (
          j + 1 < lines.length &&
          (!lines[j + 1].text.trim() || lines[j + 1].text.search(/\S/) > indent)
        )
          j++;
      } else {
        let depth = 0,
          opened = false;
        for (; j < lines.length; j++) {
          for (const c of lines[j].text) {
            if (c === "{") {
              depth++;
              opened = true;
            } else if (c === "}") depth--;
          }
          if ((opened && depth <= 0) || !opened) break;
        }
        j = Math.min(j, lines.length - 1);
      }
      while (j > i && !lines[j].text.trim()) j--;
      for (const k of [func, code, signature, enclosing])
        add(k, l.start, lines[j].end);
      i = j;
    }
    // A complete method can still lack its enclosing class. Use balanced braces or
    // Python indentation as an explicitly heuristic class range.
    for (let i = 0; i < lines.length; i++) {
      const first = lines[i];
      if (
        !/^\s*(?:(?:export|public|private|abstract|open|data|sealed|final)\s+)*(?:class|interface|record|object)\s+\w+/.test(
          first.text,
        )
      )
        continue;
      let j = i;
      if (/\.py$/i.test(doc.file_name)) {
        const indent = first.text.search(/\S/);
        while (
          j + 1 < lines.length &&
          (!lines[j + 1].text.trim() || lines[j + 1].text.search(/\S/) > indent)
        )
          j++;
      } else {
        if (!first.text.includes("{")) continue;
        let depth = 0;
        for (; j < lines.length; j++) {
          for (const c of lines[j].text) {
            if (c === "{") depth++;
            else if (c === "}") depth--;
          }
          if (depth <= 0) break;
        }
        j = Math.min(j, lines.length - 1);
      }
      while (j > i && !lines[j].text.trim()) j--;
      for (const k of [code, enclosing]) add(k, first.start, lines[j].end);
      i = j;
    }
    for (const k of [code, enclosing]) {
      // Nested class/method spans denote the same category at a given boundary.
      const union = [];
      for (const r of ranges[k].sort(
        (a, b) => a.start - b.start || b.end - a.end,
      )) {
        const last = union.at(-1);
        if (last && r.start < last.end) last.end = Math.max(last.end, r.end);
        else union.push(r);
      }
      ranges[k] = union;
    }
  }
  return {
    ranges,
    supported: [...supported],
    sections,
    pages: doc.structure.pages,
  };
}
export function makeChunk(
  doc,
  batch,
  index,
  span,
  previousEnd,
  chars,
  structure,
) {
  const [start, end] = span,
    text = chars.slice(start, end).join("");
  const pages = [];
  for (
    let i = upperBound(structure.pages, start, "end");
    i < structure.pages.length && structure.pages[i].start < end;
    i++
  )
    pages.push(structure.pages[i].page);
  return {
    chunk_id: randomUUID(),
    document_id: doc.document_id,
    source: doc.source,
    title: doc.title,
    file_name: doc.file_name,
    section:
      structure.sections[upperBound(structure.sections, start, "start") - 1]
        ?.title ?? null,
    chunk_index: index,
    chunking_strategy: batch.strategy,
    batch_id: batch.batch_id,
    character_count: end - start,
    start_offset: start,
    end_offset: end,
    actual_overlap: Math.max(0, previousEnd - start),
    content_hash: sha(text),
    page_references: pages,
    created_at: batch.created_at,
    text,
  };
}
export function analyzeChunk(chunk, structure) {
  const result = { structural: [], context: [] };
  for (const k of structure.supported) {
    const structural = structuralMetrics.includes(k),
      positions =
        structural || k === partial
          ? [chunk.start_offset, chunk.end_offset]
          : [chunk.start_offset];
    for (const position of positions) {
      const span = inside(structure.ranges[k], position);
      if (!span) continue;
      result[structural ? "structural" : "context"].push({
        category: k,
        explanation: explanation[k],
        confidence: span.confidence,
        position,
        chunk_id: chunk.chunk_id,
      });
    }
  }
  return result;
}
export function summarize(chunks, supported) {
  const seen = Object.fromEntries(supported.map((k) => [k, new Set()]));
  const sizes = chunks.map((c) => c.character_count);
  for (const c of chunks) {
    for (const w of c.structural) seen[w.category].add(w.position);
    for (const w of c.context) seen[w.category].add(c.chunk_id);
  }
  return {
    count: chunks.length,
    total: sizes.reduce((a, b) => a + b, 0),
    min: Math.min(...sizes),
    max: Math.max(...sizes),
    structuralAffected: chunks.filter((c) => c.structural.length).length,
    contextAffected: chunks.filter((c) => c.context.length).length,
    metrics: Object.fromEntries(
      Object.entries(seen).map(([k, v]) => [k, v.size]),
    ),
    distribution: [
      sizes.filter((n) => n <= 300).length,
      sizes.filter((n) => n > 300 && n <= 500).length,
      sizes.filter((n) => n > 500).length,
    ],
  };
}
