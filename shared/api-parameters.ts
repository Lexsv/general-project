export type ApiParameter = {
  id: string;
  enabled: boolean;
  key: string;
  value: string;
};
export const maxModelParameterRows = 20;
export const maxModelParameterValueLength = 128;
export const modelParameterKeyPattern = /^[a-z][a-z_0-9]{0,63}$/;
const protectedModelParameterKeys = new Set([
  "model", "provider", "provider_id", "endpoint", "url", "base_url", "headers",
  "api_key", "authorization", "access_token", "token", "credentials", "password",
  "store", "instructions", "input", "messages", "text", "response_format",
  "tools", "tool_choice", "stream", "stream_options", "reasoning",
  "previous_response_id", "conversation", "format", "options", "metadata", "include",
]);
export function isProtectedModelParameter(key: string) {
  return protectedModelParameterKeys.has(key);
}

export function newParameter(): ApiParameter {
  return { id: crypto.randomUUID(), enabled: false, key: "", value: "" };
}
export function parseParameterValue(value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    if (/^[\[{]/.test(trimmed))
      throw new Error("Invalid JSON object or array.");
    return value;
  }
}
export function validateParameters(
  parameters: ApiParameter[],
): string | undefined {
  const keys = new Set<string>();
  for (const row of parameters) {
    if (!row.enabled) continue;
    const key = row.key.trim();
    if (!key) return "Enabled parameters need a key.";
    if (key !== row.key)
      return "Parameter keys cannot start or end with whitespace.";
    if (keys.has(key)) return `Duplicate active parameter: ${key}.`;
    keys.add(key);
    try {
      parseParameterValue(row.value);
    } catch {
      return `Invalid JSON object or array for '${key}'.`;
    }
  }
  return undefined;
}
export function parameterPayload(
  parameters: ApiParameter[],
): Record<string, unknown> {
  const error = validateParameters(parameters);
  if (error) throw new Error(error);
  return Object.fromEntries(
    parameters
      .filter((p) => p.enabled)
      .map((p) => [p.key, parseParameterValue(p.value)]),
  );
}

/** Decode override rows at application request boundaries. */
export function readParameterRows(value: unknown): ApiParameter[] | undefined {
  if (!Array.isArray(value) || value.length > maxModelParameterRows) return;
  const keys = new Set<string>();
  const ids = new Set<string>();
  const rows: ApiParameter[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") return;
    const { id, key, value: text, enabled } = row;
    if (Object.keys(row).length !== 4 || typeof id !== "string" || !id || id.length > 100 ||
      typeof key !== "string" || (!modelParameterKeyPattern.test(key) && !(key === "" && enabled === false && text === "")) ||
      typeof text !== "string" || text.length > maxModelParameterValueLength || typeof enabled !== "boolean" ||
      (key !== "" && keys.has(key)) || ids.has(id)) return;
    if (key) keys.add(key);
    ids.add(id);
    rows.push({ id, key, value: text, enabled });
  }
  return rows;
}

export function generationParameterPayload(parameters: ApiParameter[], reasoning?: string) {
  const payload = parameterPayload(parameters);
  const { max_output_tokens, reasoning_effort, ...overrides } = payload;
  if (reasoning_effort !== undefined && reasoning) throw new Error("Conflicting reasoning settings.");
  if (Object.keys(overrides).some(key => isProtectedModelParameter(key) || key === 'max_completion_tokens')) throw new Error("Parameter conflicts with managed request fields.");
  return { maxOutputTokens: max_output_tokens, reasoning: reasoning_effort ?? reasoning, overrides };
}

/** Map the same resolved overrides to the provider's Responses or Chat wire fields. */
export function cloudGenerationFields(
  protocol: "responses" | "chat",
  { overrides, reasoning, maxOutputTokens }: ReturnType<typeof generationParameterPayload>,
  defaultOutput?: number,
  nested = false,
) {
  const output = maxOutputTokens ?? defaultOutput;
  const parameters = protocol === "chat" && reasoning !== undefined
    ? { ...overrides, reasoning_effort: reasoning } : overrides;
  return {
    ...(nested ? { parameters } : parameters),
    ...(protocol === "responses" && reasoning !== undefined && { reasoning: { effort: reasoning } }),
    ...(output !== undefined && (protocol === "responses" ? { max_output_tokens: output } : { max_completion_tokens: output })),
  };
}
