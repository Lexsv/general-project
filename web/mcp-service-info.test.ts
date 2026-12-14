import { describe, expect, it } from "vitest";
import { endpointWebsiteOrigin } from "../shared/mcp-service-info";

describe("MCP endpoint website fallback", () => {
  it.each([
    ["https://mcp.example.test", "https://example.test"],
    ["HTTPS://MCP.Example.Test:443/tools/mcp?tenant=example#fragment", "https://example.test"],
    ["https://user:pass@mcp.example.test:8443/mcp?token=sample#part", "https://example.test:8443"],
    ["https://mcp.team.example.co.uk/mcp", "https://team.example.co.uk"],
    ["https://mcp.mcp.example.test", "https://mcp.example.test"],
    ["https://api.mcp.example.test/mcp", "https://api.mcp.example.test"],
    ["https://mcp-tools.example.test", "https://mcp-tools.example.test"],
    ["http://mcp.localhost:9000/mcp", "http://localhost:9000"],
    ["http://localhost:3000/events", "http://localhost:3000"],
    ["http://127.0.0.1/mcp", "http://127.0.0.1"],
    ["http://[::1]:4000/mcp", "http://[::1]:4000"],
  ])("extracts only the HTTP(S) origin from %s", (endpoint, origin) => {
    expect(endpointWebsiteOrigin(endpoint)).toBe(origin);
  });

  it.each(["", "/mcp", "//example.test/mcp", "javascript:void(0)",
    "file:///tmp/mcp", "https:///mcp", "https://?q", "https://host:99999/",
    "https://example.test\\@other.test", "http://[::1", "https://bad\nhost",
    "https://%7Btenant%7D.example.test/mcp", "https://mcp./mcp", "https://mcp..example.test",
  ])("leaves an unusable endpoint unavailable (%j)", endpoint => {
    expect(endpointWebsiteOrigin(endpoint)).toBeUndefined();
  });
});
