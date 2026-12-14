// Browse reads only catalog metadata and static assets. Never fetch from a listed MCP origin.
const assetOrigins = new Set([
  "https://registry.modelcontextprotocol.io",
  "https://static.modelcontextprotocol.io",
  "https://raw.githubusercontent.com",
  "https://avatars.githubusercontent.com",
]);
const byteLimit = 512 * 1024;
const dimensionLimit = 1024;
export type RegistryIcon = { src: string; mime?: string };

function mimeType(type: string) {
  return type
    .toLowerCase()
    .split(";")[0]
    .trim()
    .replace(/^image\/jpg$/, "image/jpeg");
}

export function registryIcon(icons: unknown, remotes: unknown[]): RegistryIcon | undefined {
  if (!Array.isArray(icons)) return;
  const remoteOrigins = new Set<string>();
  for (const item of remotes) {
    if (!item || typeof item !== "object" || !("url" in item) || typeof item.url !== "string") continue;
    try {
      remoteOrigins.add(new URL(item.url).origin);
    } catch {
      /* Invalid remote metadata. */
    }
  }
  for (const icon of icons) {
    if (typeof icon?.src !== "string" || icon.src.length > 2048) continue;
    try {
      const url = new URL(icon.src);
      if (
        !assetOrigins.has(url.origin) ||
        remoteOrigins.has(url.origin) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        /\.svgz?$/i.test(url.pathname)
      )
        continue;
      const mime = typeof icon.mimeType === "string" ? mimeType(icon.mimeType) : undefined;
      if (mime && mime !== "image/png" && mime !== "image/jpeg") continue;
      return { src: url.href, mime };
    } catch {
      /* Try the next publisher-supplied icon. */
    }
  }
}

function withinBounds(w: number, h: number) {
  return w > 0 && h > 0 && w <= dimensionLimit && h <= dimensionLimit;
}

// Read dimensions before decoding. Reject animated PNGs before any frame reaches an <img>.
function rasterType(bytes: Uint8Array): string | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.length >= 33 &&
    view.getUint32(0) === 0x89504e47 &&
    view.getUint32(4) === 0x0d0a1a0a &&
    view.getUint32(8) === 13 &&
    view.getUint32(12) === 0x49484452
  ) {
    if (!withinBounds(view.getUint32(16), view.getUint32(20))) return;
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const size = view.getUint32(offset),
        type = view.getUint32(offset + 4);
      if (offset + size + 12 > bytes.length || type === 0x6163544c) return; // acTL
      if (type === 0x49454e44) return "image/png"; // IEND
      offset += size + 12;
    }
  }
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return;
  for (let pos = 2; pos + 4 <= bytes.length;) {
    if (bytes[pos++] !== 0xff) return;
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++];
    if (pos + 2 > bytes.length || marker === 0xda || marker === 0xd9) return;
    const size = view.getUint16(pos);
    if (size < 2 || pos + size > bytes.length) return;
    if ([0xc0, 0xc1, 0xc2].includes(marker))
      return size >= 8 && withinBounds(view.getUint16(pos + 5), view.getUint16(pos + 3))
        ? "image/jpeg"
        : undefined;
    pos += size;
  }
}

export async function loadRegistryIcon(icon: RegistryIcon, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(icon.src, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
  });
  const header = mimeType(response.headers.get("content-type") ?? "");
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get("content-length")) > byteLimit ||
    (header && !["image/png", "image/jpeg", "application/octet-stream"].includes(header))
  ) {
    await response.body?.cancel();
    throw Error("Unavailable icon");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > byteLimit) {
      await reader.cancel();
      throw Error("Oversized icon");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const type = rasterType(bytes);
  if (
    !type ||
    (icon.mime && type !== icon.mime) ||
    (header && header !== "application/octet-stream" && type !== header)
  )
    throw Error("Invalid icon");
  return new Blob([bytes], { type });
}
