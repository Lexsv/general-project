import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { resolveRuntimeConfig } from "./runtime-config.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const token = () => randomBytes(32).toString("base64url");
const lifetime = 7 * 24 * 3600;

// Only the local operator can issue a grant. Changing an agent invalidates its approval.
export function candidates(db) {
  const row = db
    .prepare("SELECT workspace FROM experiments WHERE id='week1-default'")
    .get();
  if (!row) return [];
  const { experts, inactiveIds, excludedExpertIds } = JSON.parse(row.workspace);
  return experts
    .filter(
      (e) => !inactiveIds.includes(e.id) && !excludedExpertIds.includes(e.id),
    )
    .map((agent) => ({ agent, approval: hash(JSON.stringify(agent)) }));
}

export function accessStore(db, secure) {
  db.exec(`CREATE TABLE IF NOT EXISTS client_access (
    digest TEXT PRIMARY KEY, purpose TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('ADMIN','MOBILE')),
    approvals TEXT NOT NULL, expires INTEGER NOT NULL
  )`);
  const name = secure ? "__Host-gp" : "gp_stage";
  const insert = db.prepare("INSERT INTO client_access VALUES (?,?,?,?,?)");
  function issue(role, approvals = []) {
    db.prepare("DELETE FROM client_access WHERE expires<=?").run(Date.now());
    const code = token();
    insert.run(
      hash(code),
      "pair",
      role,
      JSON.stringify(approvals),
      Date.now() + 300000,
    );
    return code;
  }
  function exchange(code, role) {
    if (typeof code !== "string" || !/^[\w-]{43}$/.test(code)) return;
    const ticket = db
      .prepare(
        "DELETE FROM client_access WHERE digest=? AND purpose='pair' AND role=? AND expires>? RETURNING approvals",
      )
      .get(hash(code), role, Date.now());
    if (!ticket) return;
    const value = token();
    insert.run(
      hash(value),
      "session",
      role,
      ticket.approvals,
      Date.now() + lifetime * 1000,
    );
    return (
      name +
      "=" +
      value +
      // Desktop OAuth returns by top-level GET. Mobile never needs cross-site cookies.
      "; Path=/; HttpOnly; SameSite=" +
      (role === "ADMIN" ? "Lax" : "Strict") +
      "; Max-Age=" +
      lifetime +
      (secure ? "; Secure" : "")
    );
  }
  function current(req) {
    const entries = (req.headers.cookie ?? "")
      .split(/;\s*/)
      .filter((item) => item.startsWith(name + "="));
    if (entries.length !== 1) return;
    const digest = hash(entries[0].slice(name.length + 1));
    const row = db
      .prepare(
        "SELECT role, approvals FROM client_access WHERE purpose='session' AND digest=? AND expires>?",
      )
      .get(digest, Date.now());
    if (row)
      return { role: row.role, approvals: JSON.parse(row.approvals), digest };
  }
  return { issue, exchange, current };
}

export async function input(req) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    throw Error();
  const parts = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 64000) throw Error();
    parts.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(parts).toString());
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error();
  return data;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [role, ...selections] = process.argv.slice(2);
  if (
    !process.stdout.isTTY ||
    !["list", "ADMIN", "MOBILE", "revoke"].includes(role)
  )
    throw Error(
      "Use a private interactive terminal: node backend/access.mjs list | ADMIN | MOBILE [approval IDs] | revoke",
    );
  const db = new DatabaseSync(resolveRuntimeConfig().databasePath);
  try {
    const store = accessStore(db, process.env.APP_ENV === "PROD");
    if (role === "revoke") db.exec("DELETE FROM client_access");
    else {
      const choices = candidates(db);
      if (role === "list")
        choices.forEach(({ agent, approval }) =>
          console.log(approval, JSON.stringify(agent.name)),
        );
      else {
        const approvals = selections.map((id) => {
          if (
            role !== "MOBILE" ||
            !choices.some((choice) => choice.approval === id)
          )
            throw Error("Unknown or changed agent approval ID");
          return id;
        });
        console.log(
          "Private single-use pairing code (5 minutes):",
          store.issue(role, approvals),
        );
      }
    }
  } finally {
    db.close();
  }
}
