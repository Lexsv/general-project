import { readFileSync, existsSync, cpSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

if (readFileSync("VERSION", "utf8").trim() !== readFileSync("backend/VERSION", "utf8").trim())
  throw new Error("Backend version differs from VERSION");

// Node runs ESM and strips the shared TypeScript types directly.
mkdirSync("dist", { recursive: true });
const staging = mkdtempSync("dist/api-");
try {
  for (const folder of ["backend", "shared"]) {
    cpSync(folder, resolve(staging, folder), {
      recursive: true,
      // Runtime sources are flat. Never package local directories, links or arbitrary data files.
      filter: path => {
        const name = relative(folder, path);
        if (lstatSync(path).isSymbolicLink()) return false;
        if (!name) return true;
        if (!lstatSync(path).isFile() || /(\.node-test|-integration)\.mjs$/.test(name)) return false;
        return /^[a-zA-Z0-9_-]+\.(mjs|ts)$/.test(name)
          || (folder === "backend" ? ["VERSION", "keychain.swift"].includes(name) : name === "active-providers.json");
      },
    });
  }
  await import(pathToFileURL(resolve(staging, "backend/sessions.mjs")));
  if (existsSync("dist/api/data")) throw new Error("Move runtime data outside the build directory before rebuilding.");
  rmSync("dist/api", { recursive: true, force: true });
  renameSync(staging, "dist/api");
} finally {
  rmSync(staging, { recursive: true, force: true });
}
