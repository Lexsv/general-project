// UTF-16 indices are used only inside regex/string operations. Emitted spans use code points.
export function sentenceEnds(text) {
  const ends = [];
  for (const m of text.matchAll(/[.!?。！？]+["'”’)\]]*(?=\s|$)|[。！？]+/gu)) {
    if (
      m[0] === "." &&
      /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc|e\.g|i\.e)|\b[A-Z])$/iu.test(
        text.slice(Math.max(0, m.index - 10), m.index),
      )
    )
      continue;
    ends.push(m.index + m[0].length);
  }
  return ends;
}
