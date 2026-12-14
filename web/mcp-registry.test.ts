import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchRegistryPage, createRegistryFeed, type RegistryResults } from "./mcp-registry";

const read = (search = "", cursor = "") => fetchRegistryPage(search, cursor, new AbortController().signal);
const record = (fields: object, status = "active") => ({
  server: { name: "org.example/tool", ...fields },
  _meta: { "io.modelcontextprotocol.registry/official": { status } },
});
const list = (servers: unknown[], nextCursor?: string) =>
  Response.json({ servers, metadata: { nextCursor } });
afterEach(() => vi.unstubAllGlobals());

describe("public MCP registry", () => {
  it("uses declared header requirements for the chosen endpoint and keeps unknown methods open", async () => {
    const transport = {type:"sse",url:"https://example.invalid/mcp"};
    const bearer = {...transport,headers:[{name:"Authorization",isRequired:true,value:"Bearer {access_token}"}]};
    const custom = {...transport,headers:[{name:"X-Access-Key",isRequired:true,isSecret:true}]};
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(list([
      record({remotes:[bearer,custom]}),record({remotes:[bearer]}),
      record({description:"OAuth login",remotes:[{...transport,headers:[{name:"Authorization"}]}]}),
    ])));
    const entries = (await read()).entries;
    expect(entries.map(entry=>entry.draft.authMethods)).toEqual([["bearer","headers"],["bearer"],undefined]);
  });
  it("sends anonymous name searches and opaque cursors, and refetches previous pages", async () => {
    const cursor = "org.example/tool:1+2&special";
    const send = vi
      .fn()
      .mockResolvedValueOnce(list([record({})], cursor))
      .mockResolvedValueOnce(list([]))
      .mockResolvedValueOnce(list([record({})], cursor));
    vi.stubGlobal("fetch", send);
    const first = await read("name & other");
    expect(first.nextCursor).toBe(cursor);
    expect(await read("name & other", cursor)).toEqual({ entries: [], nextCursor: undefined });
    await read("name & other");
    const urls = send.mock.calls.map(([url]) => url as URL);
    expect(urls[0].origin + urls[0].pathname).toBe("https://registry.modelcontextprotocol.io/v0.1/servers");
    expect(Object.fromEntries(urls[0].searchParams)).toEqual({
      limit: "16",
      version: "latest",
      search: "name & other",
    });
    expect(urls[1].searchParams.get("cursor")).toBe(cursor);
    expect(urls[2].href).toBe(urls[0].href);
    expect(send.mock.calls[0][1]).toMatchObject({
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
    });
  });

  it("copies only public draft fields and prefers a concrete Streamable HTTP remote", async () => {
    const fields = {
      title: "Fixture",
      description: "Use OAuth",
      websiteUrl: "https://publisher.invalid", version:"1.2.3",
      remotes: [
        { type: "sse", url: "https://legacy.invalid/events" },
        { type: "streamable-http", url: "https://one.invalid/{tenant}" },
        { type: "streamable-http", url: "https://one.invalid/mcp", headers: [{ name: "Authorization" }] },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(list([record(fields), record({ remotes: [fields.remotes[0]] })])),
    );
    const [modern, legacy] = (await read()).entries;
    expect(modern.draft).toEqual({
      name: "Fixture",
      description: "Use OAuth",
      websiteUrl: "https://publisher.invalid/", registryVersion:"1.2.3",
      endpoint: "https://one.invalid/mcp",
      transport: "streamable-http",
    });
    expect(legacy.draft).toEqual({
      name: "org.example/tool",
      description: "",
      endpoint: "https://legacy.invalid/events",
      transport: "sse",
    });
  });

  it("admits only explicitly active listings with a usable remote on mixed pages", async () => {
    const remote = { remotes: [{ type: "sse", url: "https://example.invalid/mcp" }] };
    const records = [
      record({ packages: [{ identifier: "example" }] }),
      ...[
        "https://example.invalid/%7Btenant%7D",
        "https://name@example.invalid/mcp",
        "https://example.invalid/?api_key=x",
        "http://example.invalid/mcp",
      ].map((url) => record({ remotes: [{ type: "sse", url }] })),
      record({ remotes: [{ type: "stdio", url: "https://example.invalid" }] }),
      record(remote, "deprecated"),
      record(remote, "deleted"),
      { server: record(remote).server },
      record({ ...remote, name: "" }),
      record({ ...remote, name: "org.example/eligible", packages: [{}] }),
    ];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(list(records)));
    const entries = (await read()).entries;
    expect(entries.map(entry => entry.id)).toEqual(["org.example/eligible"]);
  });

  it("can retry a rate limit, service failure, or invalid page without retaining the failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 429 }))
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(Response.json({ servers: null }))
        .mockResolvedValueOnce(list([])),
    );
    await expect(read()).rejects.toThrow(/too many/);
    await expect(read()).rejects.toThrow(/unavailable/);
    await expect(read()).rejects.toThrow(/unreadable/);
    expect((await read()).entries).toEqual([]);
  });
});

describe("infinite results", () => {
  const row = (id: string) => record({ name: id, title: "Shared title", remotes: [{ type: "streamable-http", url: "https://example.com/mcp" }] });
  it("keeps the cursor through filtered pages and admits a later compatible version of a hidden entry", async () => {
    const hidden = record({ name: "later", packages: [{ identifier: "pkg" }] });
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(list([hidden], "two"))
      .mockResolvedValueOnce(list([], "three"))
      .mockResolvedValueOnce(list([hidden, row("later"), row("later")])));
    const publish = vi.fn();
    const load = createRegistryFeed("search", new AbortController().signal, publish);
    for (let page = 0; page < 2; page++) {
      await load();
      expect(publish.mock.lastCall?.[0]).toMatchObject({ entries: [], hasMore: true });
    }
    await load();
    expect(publish.mock.lastCall?.[0]).toMatchObject({ entries: [{ id: "later" }], hasMore: false });
  });
  it("coalesces scroll bursts, deduplicates identities, retries a failed cursor and stops on exhaustion", async () => {
    let release!: (response: Response) => void;
    const send = vi
      .fn()
      .mockResolvedValueOnce(list([row("1"), row("1")], "second"))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((r) => {
            release = r;
          }),
      )
      .mockResolvedValueOnce(list([row("1"), row("2")], "third"))
      .mockResolvedValueOnce(list([row("3")]));
    vi.stubGlobal("fetch", send);
    let state!: RegistryResults;
    const load = createRegistryFeed("test", new AbortController().signal, (s) => {
      state = s;
    });
    await load();
    const pending = load();
    await Promise.all([load(), load()]);
    expect(send).toHaveBeenCalledTimes(2);
    release(new Response(null, { status: 503 }));
    await pending;
    expect(state.entries.map((r) => r.id)).toEqual(["1"]);
    expect(state.error).toMatch(/unavailable/);
    await load();
    expect(send).toHaveBeenCalledTimes(2);
    await load(true);
    await load();
    await load();
    expect(state.entries.map((r) => r.id)).toEqual(["1", "2", "3"]);
    expect(state.hasMore).toBe(false);
    expect(send.mock.calls.map(([url]) => url.searchParams.get("cursor"))).toEqual([
      null,
      "second",
      "second",
      "third",
    ]);
  });

  it("ignores stale completions after a search reset and stops on a cursor cycle", async () => {
    const old = new AbortController();
    let release!: (response: Response) => void;
    const send = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((r) => {
            release = r;
          }),
      )
      .mockResolvedValueOnce(list([row("new")], "more"))
      .mockResolvedValueOnce(list([row("new")], "more"));
    vi.stubGlobal("fetch", send);
    const previous = vi.fn();
    const pending = createRegistryFeed("old", old.signal, previous)();
    old.abort();
    const publish = vi.fn();
    const load = createRegistryFeed("new", new AbortController().signal, publish);
    await load();
    await load();
    await load();
    release(list([row("old")]));
    await pending;
    expect(previous).toHaveBeenCalledTimes(1);
    expect(publish.mock.lastCall?.[0]).toMatchObject({ entries: [{ id: "new" }], hasMore: false });
    expect(send.mock.calls[1][0].searchParams.has("cursor")).toBe(false);
    expect(send).toHaveBeenCalledTimes(3);
  });
});
