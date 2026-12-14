import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CredentialIndicator, credentialStatusFromText } from "./credential-indicator";
import type { SavedCredentialStatus } from "./saved-credentials";
describe("OpenAI provider verification status", () => {
  it.each<[SavedCredentialStatus["verification"], string]>([
    ["unchecked", "Not verified"],
    ["checking", "Checking…"],
    ["verified", "Verified"],
    ["retryable", "Not verified"],
  ])("renders %s accessibly", (state, label) => {
    const html = renderToStaticMarkup(<CredentialIndicator provider="OpenAI" status={{ saved: state !== "unchecked", verification: state }} />);
    expect(html).toContain(`aria-label="OpenAI: ${label}"`);
    expect(html).toContain('role="status"');
    expect(html).not.toContain("Online");
    expect(html).not.toContain("Gemini");
  });
});


it("renders a matching Console status without confusing model verification with connectivity", () => {
  const html = renderToStaticMarkup(<CredentialIndicator provider="OpenCode Console" status={{ saved:true, verification:"verified" }} />);
  expect(html).toContain("OpenCode Console · Verified");
  expect(html).toContain("MuiChip-colorSuccess");
  expect(html).not.toContain("Online");
  expect(renderToStaticMarkup(<CredentialIndicator provider="OpenCode Console" status={{ saved:false, verification:"unchecked" }} />)).toContain("OpenCode Console · Not verified");
});

it("shows explicit rejection in red and inconclusive checks as Not verified with retry tooltips", () => {
  const rejected = renderToStaticMarkup(<CredentialIndicator provider="OpenAI" status={{ saved: true, verification: 'not-authorized' }} />);
  expect(rejected).toContain('Not authorized');
  expect(rejected).toContain('MuiChip-colorError');
  const transient = renderToStaticMarkup(<CredentialIndicator provider="OpenAI" status={{ saved: true, verification: 'retryable', reason: 'rate-limit' }} />);
  expect(transient).toContain('Rate limited — Retry');
  expect(transient).toContain('The provider rate limit was reached. Retry Verify in Providers.');
  expect(transient).not.toContain('MuiChip-colorWarning');
  expect(transient).not.toContain('MuiChip-colorError');
});

it.each([
  [{ saved: false, verification: 'unchecked' } as const, 'No key is saved. Add a key in Providers and select Verify.', 'Not verified'],
  [{ saved: true, verification: 'retryable', reason: 'timeout' } as const, 'The check timed out. Retry Verify in Providers.', 'Check timed out — Retry'],
  [{ saved: true, verification: 'retryable', reason: 'network-or-store' } as const, 'The check could not be completed. Retry Verify in Providers.', 'Check unavailable — Retry'],
])('makes canned explanations keyboard focusable: %s', (status, explanation, label) => {
  const html = renderToStaticMarkup(<CredentialIndicator provider="OpenAI" status={status} />);
  expect(html).toContain('tabindex="0"');
  expect(html).toContain(`title="${explanation}"`);
  expect(html).toContain(label);
});

it('shows a compact labelled spinner while checking without a verbose chip', () => {
  const html = renderToStaticMarkup(<CredentialIndicator provider="OpenAI" status={{ saved: true, verification: 'checking' }} />);
  expect(html).toContain('role="progressbar"');
  expect(html).toContain('aria-label="Checking OpenAI credentials"');
  expect(html).toContain('width:16px');
  expect(html).not.toContain('MuiChip-root');
});

it("requires both authentication and model confirmation before showing Verified", () => {
  const render = (message: string) => renderToStaticMarkup(
    <CredentialIndicator provider="OpenCode Console" status={credentialStatusFromText(message, true)} />
  );
  expect(render("Authentication verified for this operation. Model result inconclusive: kimi-k3.")).not.toContain(" · Verified");
  expect(render("Authentication verified for this operation. Model verified: kimi-k3.")).toContain(" · Verified");
});
