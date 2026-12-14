/** Conservative local routing. Ambiguous requests stay on the existing analysis path. */
export function memoryOnlyQuestion(text: string): boolean {
  const memory = /\b(?:my|our)\s+(?:[\p{L}-]+\s+){0,3}(?:goals?|constraints?|decisions?|plans?|requirements?)\b|what (?:did|have) (?:we|I) (?:agree|decide|say|choose)|remind me|(?:моя|наша|мои|наши|меня)\s+(?:[\p{L}-]+\s+){0,3}(?:цел[ьи]|ограничени[яй]|требовани[яй]|решени[яй])/iu.test(text);
  const external = /\b(?:compare|check|validate|verify|compatible|consistent|comply|against|according|documents?|sources?|knowledge base|policy|policies|evidence|citations?)\b|документ|источник|сравни|сопостав|совместим|соответств/iu.test(text);
  return memory && !external;
}

// A fresh explicit command is independent of an unresolved target selection.
// Question vocabulary alone never grants mutation authority.
export function explicitMemoryMutation(text: string): boolean {
  return /(?:^|[.;!\n]\s*|\b(?:and|then)\s+)(?:(?:please|I want to|I would like to|I'd like to)\s+)?(?:remember|forget|save|change|update|replace|rename|set|assign|add|remove)\b|(?:^|[.;!\n]\s*|(?:^|\s)(?:и|затем)\s+)(?:пожалуйста[,\s]+)?(?:запомни|сохрани|измени|замени|обнови|добавь|удали|переименуй)(?!\p{L})/iu.test(text.trim());
}

export function readOnlyAnswerRequest(text: string): boolean {
  if (explicitMemoryMutation(text)) return false;
  const request = text.trim();
  // Historical field/version lookups keep the existing evidence-selecting path.
  if (/\b(?:previous|earlier|before|history|original)\b|раньше|в начале|истори|предыдущ|я (?:просил|говорил)/iu.test(request)) return false;
  return /^(?:(?:please|пожалуйста)[,\s]+)?(?:explain|describe|list|give|show|quote|find|search|compare|check|what|which|how|why|where|when|are|is|does|do|can|remind me)\s/iu.test(request) ||
    /^(?:а\s+)?(?:объясни|опиши|перечисли|найди|покажи|дай|напомни|сравни|сопоставь|как(?:ова|овы|ой|ие|ое|ую|им)?|что|сколько|где|почему|когда)(?:[,\s])/iu.test(request);
}
