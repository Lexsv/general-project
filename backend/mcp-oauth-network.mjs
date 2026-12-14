import { lookup } from "node:dns";
import { BlockList, isIP } from "node:net";
import { Agent } from "undici";
import { McpProblem } from "./mcp-configuration.mjs";
import { connectionTlsPool } from "./mcp-tls.mjs";

// The owner selects the MCP origin. URLs advertised by that origin do not
// inherit access to other local services. Check DNS in the socket lookup.
const reserved = new BlockList();
for (const [ip, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
])
  reserved.addSubnet(ip, bits);
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
reserved.addSubnet("2001::", 32, "ipv6");
reserved.addSubnet("2001:db8::", 32, "ipv6");
reserved.addSubnet("2002::", 16, "ipv6");
function publicAddress(ip) {
  return isIP(ip) === 4
    ? !reserved.check(ip)
    : globalV6.check(ip, "ipv6") && !reserved.check(ip, "ipv6");
}
const publicAgent = new Agent({
  connect: {
    lookup(host, options, callback) {
      lookup(host, { ...options, all: true }, (error, addresses) => {
        if (
          error ||
          !addresses.length ||
          addresses.some((a) => !publicAddress(a.address))
        )
          return callback(new Error("Untrusted OAuth destination"));
        if (options.all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      });
    },
  },
});
export function checkedOAuthUrl(value, endpoint) {
  if (!value || String(value).length > 4096 || /[\s\\]/.test(String(value)))
    throw new McpProblem("oauth_metadata");
  const url = new URL(value);
  const selected = url.origin === new URL(endpoint).origin;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const ip = url.hostname.replace(/^\[|\]$/g, "");
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== "https:" &&
      !(selected && local && url.protocol === "http:")) ||
    (!selected && (local || (isIP(ip) && !publicAddress(ip))))
  )
    throw new McpProblem("oauth_metadata");
  return url;
}
export function oauthNetwork(row, options) {
  const endpoint = row.endpoint,
    fetcher = options.fetcher ?? fetch;
  return async (input, { challengeOnly, ...init } = {}) => {
    const url = checkedOAuthUrl(input, endpoint);
    const pool =
      url.origin === new URL(endpoint).origin
        ? connectionTlsPool(
            { endpoint, connectionId: row.id },
            options.tlsDirectory,
          )
        : undefined;
    try {
      const response = await fetcher(url, {
        ...init,
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.any([
          AbortSignal.timeout(10000),
          ...(init.signal ? [init.signal] : []),
        ]),
        ...(pool
          ? { dispatcher: pool }
          : url.origin !== new URL(endpoint).origin
            ? { dispatcher: publicAgent }
            : {}),
      });
      // Discovery's initial GET can return an SSE stream. Only its challenge matters.
      if (challengeOnly) {
        await response.body?.cancel();
        return new Response(null, {
          status: response.status,
          headers: response.headers,
        });
      }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of response.body ?? []) {
        if ((bytes += chunk.length) > 131072)
          throw new McpProblem("oauth_metadata");
        chunks.push(chunk);
      }
      return new Response(chunks.length ? Buffer.concat(chunks) : null, {
        status: response.status,
        headers: response.headers,
      });
    } finally {
      await pool?.destroy();
    }
  };
}
