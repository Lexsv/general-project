import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  rename,
  rmdir,
  stat,
  rm,
} from "node:fs/promises";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createSessionServer } from "../tests/admin-server.mjs";
import { createKnowledgeDocuments } from "./knowledge-documents.mjs";
import {
  extractDocument,
  normalizeDocument,
  preflight,
} from "./knowledge-extraction.mjs";
import {
  ingestionConfig,
  uploadIssue,
  characterCount,
} from "../shared/knowledge-ingestion.ts";
const dataset = new URL("../examples/knowledge-base/", import.meta.url);
const fixture = (name) => readFile(new URL(name, dataset));
async function eventually(fn) {
  for (let i = 0; i < 500; i++) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail("Timed out waiting for the document state");
}
test("bounded filenames, formats and byte limits", () => {
  for (const name of [
    "README",
    "a.md",
    "p.txt",
    "A.pdf",
    "Store.java",
    "a.js",
    "a.ts",
    "s.py",
    "View.kt",
  ])
    assert.equal(uploadIssue(name, 1), "");
  for (const name of [
    "",
    "../desk.md",
    "sub/file.txt",
    "a\\b.js",
    "..",
    "a\u0000.txt",
    "archive.zip",
  ])
    assert.ok(uploadIssue(name, 20));
  assert.ok(uploadIssue("p.txt", 0));
  assert.ok(uploadIssue("p.txt", ingestionConfig.maxBytes + 1));
});
test("decodes strict UTF encodings and normalizes by format without rewriting source or Markdown", async () => {
  const utf16 = Buffer.concat([
    Buffer.from([255, 254]),
    Buffer.from("é🌲\r\n", "utf16le"),
  ]);
  const raw = await extractDocument(utf16, "Text");
  assert.equal(raw.encoding, "utf-16le");
  assert.equal(raw.text[0], "\uFEFF");
  assert.equal(normalizeDocument(raw.text, "Text").text, "é🌲\n");
  assert.equal(characterCount("é🌲\n"), 3);
  assert.deepEqual(normalizeDocument(raw.text,"Text").structure.transformations,["Removed byte order mark","Normalized line endings"]);
  const source = "def pick():\r\n\treturn  2  \r\n\r\n\r\n\r\n";
  assert.equal(
    normalizeDocument(source, "Source code").text,
    source.replaceAll("\r\n", "\n"),
  );
  const markdown = "# Title\n\n```\n# Not a heading\n```\n\n| A |  B |\n";
  assert.deepEqual(normalizeDocument(markdown, "Markdown"), {
    text: markdown,
    warnings: [],
    structure: { pages: [], sections: [{ line: 1, level: 1, title: "Title" }], transformations:[] },
  });
  assert.equal(normalizeDocument("a\n\n\n\nb\u0007", "Text").text, "a\n\n\nb");
  assert.throws(() => preflight("Text", " ", "", []), /readable/);
  await assert.rejects(
    extractDocument(Buffer.from([0xc3, 0x28]), "Text"),
    /encoding/,
  );
  await assert.rejects(
    extractDocument(Buffer.from("%PDF-test"), "Text"),
    /binary/,
  );
});
test("real API ingests mixed files, rejects duplicates, persists across restart, and removes originals and previews", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "day21-ingestion-")),
    dbPath = join(dir, "sessions.sqlite");
  let app, base;
  async function start() {
    app = createSessionServer(dbPath);
    app.listen(0, "127.0.0.1");
    await once(app, "listening");
    base = "http://127.0.0.1:" + app.address().port + ingestionConfig.route;
  }
  async function stop() {
    if (app?.listening) {
      const closed = once(app, "close");
      app.close();
      await closed;
    }
  }
  t.after(async () => {
    await stop();
    await rm(dir, { recursive: true, force: true });
  });
  await start();
  const headers = { "X-Day18-UI": "knowledge" };
  const request = (suffix = "", opts = {}) =>
    fetch(base + suffix, { ...opts, headers: { ...headers, ...opts.headers } });
  const upload = (name, bytes) =>
    request("", {
      method: "POST",
      headers: {
        "content-type": "application/octet-stream",
        "x-document-name": encodeURIComponent(name),
      },
      body: bytes,
    });
  const detail = async (id) => (await request("/" + id)).json();
  assert.equal((await fetch(base)).status, 403);
  assert.deepEqual(await (await request()).json(), []);
  const names = [
    "store-directory.md",
    "service.ts",
    "Store.kt",
    "Branch.java",
    "stock.js",
    "returns.py",
    "handover.txt",
    "northline-field-manual.pdf",
    "README",
  ];
  const originals = await Promise.all(
    names.map((n) => fixture("positive/" + n)),
  );
  const responses = await Promise.all(
    names.map((n, i) => upload(n, originals[i])),
  );
  const ids = [];
  for (const r of responses) {
    assert.equal(r.status, 202);
    const item = await r.json();
    assert.equal(item.processing_status, "Uploaded");
    ids.push(item.document_id);
  }
  for (const [i, id] of ids.entries()) {
    const d = await eventually(async () => {
      const row = await detail(id);
      return row.processed_at && row;
    });
    assert.equal(d.processing_status, "Ready", d.error);
    assert.ok(["Passed", "Passed with warnings"].includes(d.validation));
    assert.equal(
      d.content_hash,
      createHash("sha256").update(originals[i]).digest("hex"),
    );
    assert.equal(d.file_size, originals[i].length);
    assert.equal(
      d.normalized_character_count,
      characterCount(d.normalized_text),
    );
    assert.deepEqual(
      await readFile(
        join(dir, "knowledge-base", "originals", id + ".original"),
      ),
      originals[i],
    );
    if (names[i] === "handover.txt") {
      assert.notEqual(d.extracted_text, d.normalized_text);
      assert.match(d.normalized_text, /東京/);
      assert.equal(d.validation, "Passed with warnings");
    }
    if (d.file_type === "Source code")
      assert.equal(
        d.normalized_text,
        originals[i].toString().replaceAll("\r\n", "\n"),
      );
    if (d.file_type === "PDF") {
      assert.equal(d.page_count, 30);
      assert.equal(d.structure.pages.length, 30);
      const chars = Array.from(d.normalized_text);
      const last = d.structure.pages.at(-1);
      assert.match(
        chars.slice(last.start, last.end).join(""),
        /Month-end review/,
      );
    }
  }
  const duplicate = await Promise.all([
    upload("same.md", originals[0]),
    upload("renamed.txt", originals[0]),
  ]);
  assert.deepEqual(
    duplicate.map((r) => r.status),
    [409, 409],
  );
  for (const [name, bytes, code] of [
    ["zero.txt", Buffer.alloc(0), 400],
    ["a.zip", Buffer.from("bad"), 400],
    ["../bad.txt", Buffer.from("bad"), 400],
    ["big.txt", Buffer.alloc(ingestionConfig.maxBytes + 1), 413],
  ])
    assert.equal((await upload(name, bytes)).status, code);
  const streamed = await request("", {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "x-document-name": "stream.txt",
    },
    duplex: "half",
    body: (async function* () {
      yield Buffer.alloc(ingestionConfig.maxBytes);
      yield Buffer.from("x");
    })(),
  });
  assert.equal(streamed.status, 413);
  for (const [name, bytes, error] of [
    [
      "corrupt.pdf",
      await fixture("negative/corrupt.pdf"),
      /PDF extraction failed/,
    ],
    ["scan.pdf", await fixture("negative/image-only.pdf"), /OCR/],
    ["invalid.txt", await fixture("negative/invalid.txt"), /encoding/],
    [
      "over.txt",
      Buffer.from("x".repeat(ingestionConfig.maxCharacters + 1)),
      /character input limit/,
    ],
  ]) {
    const response = await upload(name, bytes);
    assert.equal(response.status, 202);
    const id = (await response.json()).document_id;
    const failed = await eventually(async () => {
      const d = await detail(id);
      return d.processing_status === "Failed" && d;
    });
    assert.equal(failed.validation, "Failed");
    assert.match(failed.error, error);
    if (name === "over.txt")
      assert.equal(
        failed.normalized_text.length,
        ingestionConfig.maxCharacters + 1,
      );
  }
  const before = await detail(ids[0]);
  await stop();
  await start();
  assert.deepEqual(await detail(ids[0]), before);
  assert.equal(
    (await request("/" + ids[0] + "/retry", { method: "POST" })).status,
    409,
  );
  assert.equal((await request("/" + ids[0], { method: "PATCH" })).status, 404);
  assert.equal((await request("/" + ids[0], { method: "DELETE" })).status, 200);
  assert.equal((await request("/" + ids[0])).status, 404);
  await assert.rejects(
    stat(join(dir, "knowledge-base", "originals", ids[0] + ".original")),
    { code: "ENOENT" },
  );
  assert.equal((await upload("replacement.md", originals[0])).status, 202);
});
test("claims once, retries interrupted work, gates future reads and recovers deletion intent", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "day21-kb-state-"));
  const db = new DatabaseSync(":memory:");
  let calls = 0;
  let store = createKnowledgeDocuments(db, dir, async (...args) => {
    if (++calls === 1) throw Error("fixture unavailable");
    return extractDocument(...args);
  });
  t.after(async () => {
    await store.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  db.exec(
    "CREATE TABLE phases(p TEXT); CREATE TRIGGER kb_status AFTER UPDATE OF processing_status ON knowledge_documents BEGIN INSERT INTO phases VALUES(new.processing_status); END;",
  );
  const id = store.add("sample.txt", Buffer.from("Opening time")).document_id;
  assert.throws(() => store.readyForChunking(id), /not ready/);
  await eventually(() => store.metadata(id).processing_status === "Failed");
  store.retry(id);
  assert.throws(() => store.retry(id), /Only failed/);
  await eventually(() => store.metadata(id).processing_status === "Ready");
  assert.equal(calls, 2);
  assert.equal(store.readyForChunking(id).normalized_text, "Opening time");
  assert.deepEqual(
    db
      .prepare("SELECT p FROM phases")
      .all()
      .map((x) => x.p),
    [
      "Uploaded",
      "Extracting",
      "Failed",
      "Uploaded",
      "Extracting",
      "Normalizing",
      "Validating",
      "Ready",
    ],
  );
  await store.close();
  db.prepare(
    "UPDATE knowledge_documents SET processing_status='Normalizing',owner_pid=NULL WHERE document_id=?",
  ).run(id);
  store = createKnowledgeDocuments(db, dir);
  assert.match(store.metadata(id).error, /interrupted/);
  store.retry(id);
  await eventually(() => store.metadata(id).processing_status === "Ready");
  const path = join(dir, id + ".original");
  await rename(path, path + ".bak");
  await mkdir(path);
  assert.throws(() => store.remove(id), /incomplete/);
  assert.equal(store.metadata(id).processing_status, "Deleting");
  assert.throws(() => store.readyForChunking(id), /not ready/);
  await rmdir(path);
  await rename(path + ".bak", path);
  await store.close();
  store = createKnowledgeDocuments(db, dir);
  assert.equal(store.details(id), null);
  await assert.rejects(stat(path), { code: "ENOENT" });
});
