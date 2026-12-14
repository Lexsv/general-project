// Owner-operated backend entry point. Never accept credentials in argv or echo stdin.
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { MacKeychainStore } from "./credentials.mjs";
import { FileCredentialStore } from "./file-credential-store.mjs";
import { createOAuthClients } from "./mcp-oauth-clients.mjs";

let db;
try {
  const [id, backend, ...extra] = process.argv.slice(2);
  if (
    !/^[0-9a-f-]{36}$/.test(id) ||
    extra.length ||
    !["keychain", "volume"].includes(backend) ||
    process.stdin.isTTY
  )
    throw Error();
  const chunks = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    if ((bytes += chunk.length) > 32768) throw Error();
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  db = new DatabaseSync(
    fileURLToPath(new URL("../data/sessions.sqlite", import.meta.url)),
  );
  const r = db
    .prepare(
      "SELECT id, endpoint, credential_ref FROM mcp_connections WHERE id=? AND deletion_pending=0 AND json_extract(auth,'$.type')='oauth2'",
    )
    .get(id);
  if (!r?.credential_ref) throw Error();
  const store =
    backend === "keychain"
      ? new MacKeychainStore()
      : new FileCredentialStore(
          fileURLToPath(new URL("../data/credentials/", import.meta.url)),
        );
  await createOAuthClients(db, store).provision(r, input);
  console.log("OAuth client registration saved.");
} catch {
  console.error(
    "Provisioning failed. Check the connection, registration fields and backend credential store.",
  );
  process.exitCode = 1;
} finally {
  db?.close();
}
