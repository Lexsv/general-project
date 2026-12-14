// Only JSON bodies enter history: never pass headers, credential stores or transports.
// The transport additionally supplies its known secret to redact provider echoes.
export function executionSnapshot(value, secret) {
  const redact = (text) => {
    if (secret) text = text.split(secret).join("[redacted]");
    return text
      .replace(/\bBearer\s+[^\s"\\]+/gi, "Bearer [redacted]")
      .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[redacted]");
  };
  const visit = (item) => {
    if (typeof item === "string") return redact(item);
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === "object")
      return Object.fromEntries(
        Object.entries(item).map(([key, content]) => [
          key,
          /^(authorization|proxy-authorization|headers|api[-_]?key|token|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|credentials?|secret|authentication)$/i.test(
            key,
          )
            ? "[redacted]"
            : visit(content),
        ]),
      );
    return item;
  };
  return visit(value);
}
