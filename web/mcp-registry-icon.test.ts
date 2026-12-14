import { describe, it, expect, vi, afterEach } from "vitest";
import { loadRegistryIcon, registryIcon } from "./mcp-registry-icon";

const src = "https://raw.githubusercontent.com/fixture/example/main/logo.png";
const signal = () => new AbortController().signal;
const png = () =>
  Uint8Array.from(
    atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6ZkAAAAASUVORK5CYII="),
    (c) => c.charCodeAt(0),
  );
afterEach(() => vi.unstubAllGlobals());
describe("registry icons", () => {
  it("chooses a supplied raster asset and skips absent, unsafe, SVG and MCP-hosted sources", () => {
    expect(registryIcon(null, [])).toBeUndefined();
    for (const url of [
      "http://raw.githubusercontent.com/icon.png",
      "https://unlisted.invalid/logo.png",
      "https://raw.githubusercontent.com.evil.invalid/logo.png",
      "https://u@raw.githubusercontent.com/a.png",
      src + "?key=x",
      "data:image/svg+xml,example",
      "file:///icon.png",
      src + ".svg",
    ]) {
      expect(registryIcon([{ src: url }], [])).toBeUndefined();
    }
    expect(registryIcon([{ src }], [{ url: "https://raw.githubusercontent.com/mcp" }])).toBeUndefined();
    expect(
      registryIcon(
        [
          { src, mimeType: "image/svg+xml" },
          { src, mimeType: "image/png" },
        ],
        [],
      ),
    ).toEqual({ src, mime: "image/png" });
  });
  it("checks content and uses an anonymous, referrer-free request that refuses redirects", async () => {
    const send = vi
      .fn()
      .mockResolvedValue(new Response(png(), { headers: { "content-type": "application/octet-stream" } }));
    vi.stubGlobal("fetch", send);
    expect((await loadRegistryIcon({ src, mime: "image/png" }, signal())).type).toBe("image/png");
    expect(send.mock.calls[0][1]).toMatchObject({
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
  });
  it("rejects disguised SVG, mismatched MIME, oversized images, over-limit streams, animation and failed loads", async () => {
    const huge = png();
    new DataView(huge.buffer).setUint32(16, 65535);
    const animated = png();
    new DataView(animated.buffer).setUint32(37, 0x6163544c);
    for (const response of [
      new Response("<svg/>", { headers: { "content-type": "image/png" } }),
      new Response(png(), { headers: { "content-type": "image/jpeg" } }),
      new Response(huge),
      new Response(animated),
      new Response(new Uint8Array(513 * 1024)),
      new Response(null, { status: 404 }),
    ]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
      await expect(loadRegistryIcon({ src }, signal())).rejects.toThrow();
    }
  });
});
