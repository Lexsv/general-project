# CD-02 · Single-owner approval and rehearsal

**Preparation only.** No ledger, dispatch, tag, publication or deployment is authorized by this guide. The [existing candidate procedure](cd-02.md#trusted-writer-sequence) still applies. Commands below use `python3 infrastructure/release.py` from a clean trusted checkout. Keep private evidence and decision files outside the checkout.

## Trust and initialization

- Both protected branches require PRs and current passing GitHub Actions checks with zero native approvals. Independent engineering evidence is mandatory for a release. Agent runs have no GitHub voting rights. The owner verifies original reports and their provenance, independence, scope, unresolved issues and limitations. The controller verifies the owner's attestation to their digests. It cannot establish agent independence from hashes alone.
- Before separate initialization approval, integrate the reviewed controller into trusted main through a tooling PR. Confirm the workflow and matching controller bytes on the proposed release source. Verify a full checkout, complete tag and release inventory, 90-day candidate retention where supported and a private archive of the original reports. Do not reuse product 0.0.1 or code 1.
- Target only `refs/heads/release-ledger`. First apply a history rule forbidding deletion and non-fast-forward updates with no bypass. Separately restrict creation and updates to existing owner ID 26341566 only. Verify actual actor support and the two effective rules on a disposable ref first. Stop if unsupported. Serialize writes on one trusted host. PRs, agents and signing runners receive no ledger write access. A protected flag alone cannot prove the actor configuration.
- After explicit approval, verify the owner's dedicated **public** Ed25519 verification key fingerprint out of band. Keep signing capability solely under human control, separate from Android signing and unavailable to the writer, CI and agents. The initial protected Git root is the trust anchor. Confirm and archive its hash independently. Do not rely on an untrusted clone, shallow history, or a writable replacement ref. GitHub account and repository administration remain trusted boundaries.
- For new history only, create one orphan commit containing only ledger.json. Use the following shape after replacing the markers and reconciling the historical inventory. Populate published and retired maps from verified evidence. Never reset an existing ledger. Confirm a protected read-back, correct root, key and tip before proceeding.

```json
{
  "sequence": 0, "workflow": "<trusted main commit>",
  "current": null, "publication": null, "result": null, "run": null,
  "failure": null, "pr": null, "published": {}, "retired": {},
  "approvalPolicy": {
    "mode": "owner-agent-evidence-v1",
    "repositoryId": 1497034530, "ownerId": 26341566,
    "verifier": "ssh-ed25519 <public key body without comment>"
  },
  "decisions": [], "revoked": false
}
```

The legacy schema requires the existing reviewer login and two native approvals from distinct non-authors. Do not combine schemas. There is no implicit migration, downgrade, key rotation or manual publication path in owner mode. A changed trust anchor requires a separately reviewed procedure.

## Enrollment and writer acceptance checklist

1. **Human owner** — approve the reviewed main merge SHA, repository and owner IDs, ledger inventory and public verifier together. Compare the SHA-256 fingerprint on the signing device with `ssh-keygen -lf owner.pub -E sha256` on the writer using only the dedicated public export. Verify possession with a fresh, non-decision challenge in a separate test namespace. Never give an agent or the writer the private key, a forwarded signing agent or signing access.
2. **Owner with repository administration access** — before enabling writes, inspect the effective rules for the exact target and the permitted actor list. Keep the owner exception confined to creation and updates. Check for overlapping grants, bypasses and any other clients able to act as the owner. GitHub identifies the account, not the host. Isolate the writer session from CI and agents. Require a separate owner decision for any settings change or remote test.
3. **Disposable verification** — on a separately approved test ref with equivalent rules, verify that an unauthorized actor cannot write and that even the writer cannot delete or rewrite history. From two isolated checkouts prepare different children of one tip. Only one ordinary push may succeed. Verify the winning ref by fresh fetch. Never probe by attempting destructive writes against the live branch. Missing actor support or inconclusive enforcement blocks initialization.
4. **Human owner** — separately authorize the one-time root creation only after these checks. Compare the protected remote tip with the expected root SHA, verifier and complete seed. Archive the approval, fingerprint, effective rules and root outside the repository. A pre-existing ref or uncertain response requires read-back and reconciliation, never another initialization.

## Audit and interrupted writes

From a clean, full trusted checkout, compare the protected GitHub branch SHA with a fresh fetch of `refs/heads/release-ledger`. Pin that observed commit as `TIP` for the audit. Disable replacement objects for the audit and reject grafted or shallow history.

```sh
git --no-replace-objects rev-list --max-parents=0 "$TIP"
git --no-replace-objects merge-base --is-ancestor "$LAST_VERIFIED_TIP" "$TIP"
git --no-replace-objects rev-list --reverse --parents "$LAST_VERIFIED_TIP..$TIP"
```

Start with the independently archived root as the last verified tip. Require exactly that root and one direct parent equal to the preceding SHA for every later commit. For each SHA inspect `git --no-replace-objects ls-tree "$SHA"` and `git --no-replace-objects show "$SHA:ledger.json"`. Require a single regular ledger file, unchanged policy, legal transitions and preserved history. Sequence advances once per reservation, not per commit. Reconcile the workflow pin, candidate, bound run, evidence, decisions, withdrawals, claim and published or retired identities against their originals. Archive the verified tip only after a final matching remote read.

After a lost response, stop other writers and audit from the last acknowledged tip. Accept a matching recorded operation once. If unchanged, confirm external state and revalidate all inputs before retrying. For uncertain dispatch, find the original run and confirm its identity before binding. Never redispatch to resolve ambiguity. Resume BUILT with the same run and original uploads. For a live publication claim use only the recovery procedure below. Any divergent or unverifiable state stops the writer pending human reconciliation.

## Decision protocol

1. Validate the candidate and open an owner-authored release PR to main from its exact release branch. Require one successful first-attempt PR workflow for this head and all three successful jobs, a current clean merge preview with the correct two parents and tree, and the separate authenticated candidate dispatch. A missing PR association before merge, a rerun or ambiguous evidence stops the operation. Capture the preview before merging. GitHub can clear PR associations after merge.
2. Obtain `approval-subject ID PR merge SECURITY_SHA256`. Supply the SHA-256 of the owner-reviewed security disposition for these exact candidate images, advisories, exceptions and artifacts. Preserve the entire returned JSON object as context. Check the PR number, base, head, preview, tree, candidate, validation tip, receipt, security gate and exact evidence. Recompute the disposition digest from the original record at submission and replay. Withdraw immediately if that external record changes. The gate passing does not mean every risk is resolved.
3. Prepare a UTF-8 JSON decision with exactly `context`, `id`, `issuedAt`, `expiresAt`, `verdict` and `reports`. Use an action-unique opaque ID, UTC whole seconds in YYYY-MM-DDTHH:MM:SSZ format and verdict APPROVE. Use a finite window sufficient for the authorized operations within the candidate lifetime. All prior decisions must remain valid during ordinary use.
4. For merge, reports contains exactly `developer` (the developer run ID), `standards`, `spec` and `qa`. Each reviewer object has exactly `run`, `reportSha256`, `limitationsSha256`, `subject`, `confirmedAt`, `verdict` and `blockers`. Require distinct run IDs and distinct original reports, PASS, integer zero blockers, SHA-256 of the original report and its limitations record, and the canonical digest of context.subject. Use opaque public-safe IDs of up to 96 characters. Each independent run must confirm the final subject after both CI results and before the owner decision. Earlier reviews need a fresh confirmation. For later actions set reports to null. The context commits to all previous decisions.
5. On the owner's separate trusted device, inspect the exact decision and verify its digest. The signed bytes are the 64 lowercase ASCII hexadecimal characters from `candidate.digest(decision)`, **without a newline**. This is SHA-256 of Python JSON serialized with sorted keys, compact separators, ASCII escaping and no NaN. Use an [OpenSSH detached signature](https://man.openbsd.org/ssh-keygen#Y) with namespace `general-project-cd02-v1`. The public envelope contains only `decision` and `signature` (armored SSH signature string). Never include credentials, private reports or signing material. The writer uses ssh-keygen verification and checks the authenticated GitHub owner ID, login and account type. An agent, GitHub session, label or ordinary merge cannot supply the owner's signature.
6. Submit `approve-pr ID PR ENVELOPE SECURITY_SHA256`. Repeat the same request immediately before merge to revalidate without appending twice. Check the live refs and gated checks once more. Any drift, missing evidence, rejection or withdrawal stops the process. Record withdrawal with `revoke-approval ID`. Revoke promptly on superseded evidence. Git history preserves earlier decisions. A revoked untagged attempt can be rejected. A live claim must remain locked. Never reset a claim to work around expiry or withdrawal.

## Unpublished rehearsal

The human owner must separately authorize the unused release identity, trusted dispatch and unmerged rehearsal PR. Record the initial protected tips, tag inventory, registry identities and null activation. Use a dedicated source with matching trusted tools and a fresh eligible version and code. Never alter the current baseline for this checklist. Follow reserve, dispatch, bind-run, record-build and validate-run. Read back the protected tip after each append. Verify each ledger child, candidate and job identity, all three authenticated archives, their expiry, exact OCI manifests, debug and unsigned APK checksums and provenance. Require fresh independent receipts. Exercise invalid decisions and interruption recovery in isolated fixtures only. On a live rehearsal, stop before merge authorization. Close the rehearsal PR unmerged and have the authorized writer record `terminate ID REJECTED rehearsal` after the run has finished. Confirm retained evidence, no active claim, unchanged main, tags, registries and null activation. Never sign, promote or deploy a rehearsal.

## Separate future privileged operations

Only with separate owner authority for each action, obtain a fresh context, decision and signature. Each append requires a direct child of the observed tip. A changed tip invalidates pending input. Use the actual main merge SHA and a clean checkout with full history. Verify both parents and the reviewed tree.

| Context | Writer operation | Required boundary |
|---|---|---|
| `approval-subject ID PR sign` | `authorize-signing MERGE ENVELOPE` | After merge, before protected tag creation. The protected environment approval and certificate checks remain mandatory. |
| `approval-subject ID PR publish SIGNING_RUN` | `finalize MERGE PR SIGNING_RUN ENVELOPE` | After a protected signed upload. Requires original archives, signed upload identity, API 36 acceptance and the exclusive claim. |
| `approval-subject ID PR recover` | `resume-publication CLAIM_TIP ENVELOPE` | Fence previous writer first. Inspect original proof and both destinations. Bind the exact claim, latest tip and original upload. Never rebuild, re-sign or overwrite different bytes. |

Repeat signing authorization only with the identical envelope and current inputs. Completed publication recovery returns the saved handoff for a recorded claim tip without republishing. On expired, ambiguous or revoked claims leave the lock in place and escalate for separately reviewed reconciliation. For an unclaimed tagged attempt, retirement after expiry requires historical evidence and proof of non-publication. If revoked, only an exact single withdrawal child of the signed state qualifies. The terminal child preserves that withdrawal. Publication remains separate from distribution and activation.
