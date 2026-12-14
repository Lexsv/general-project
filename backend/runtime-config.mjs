import { existsSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const defaultDataDirectory = fileURLToPath(new URL('../data', import.meta.url));

export class RuntimeConfigError extends Error {
  code = 'D21_RUNTIME_CONFIG';
}

function absolutePath(value, name) {
  if (typeof value !== 'string' || !value || value.includes('\0') || !isAbsolute(value))
    throw new RuntimeConfigError(`${name} must be an absolute filesystem path.`);
  return resolve(value);
}

export function qdrantUrl(value = 'http://127.0.0.1:6333') {
  let url;
  try { url = new URL(value); } catch { throw new RuntimeConfigError('Invalid local Qdrant endpoint.'); }
  if (!['127.0.0.1', 'localhost', 'qdrant', 'challenge-qdrant', 'host.docker.internal'].includes(url.hostname) ||
      url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new RuntimeConfigError('Use an approved local Qdrant endpoint.');
  return url.origin;
}

// Called only at the vector-store boundary. Never include this object in diagnostics.
export function qdrantConnection(env = process.env) {
  const url = qdrantUrl(env.QDRANT_URL);
  if (!env.QDRANT_API_KEY) throw new RuntimeConfigError('Qdrant local environment is unavailable.');
  return { url, apiKey: env.QDRANT_API_KEY };
}

/** Resolving configuration never creates files or reads an environment file. */
export function resolveRuntimeConfig(env = process.env, options = {}) {
  const explicitDatabase = options.databasePath ?? env.D21_DATABASE_PATH;
  const memory = explicitDatabase === ':memory:' && options.databasePath === ':memory:';
  const databasePath = memory ? ':memory:' : explicitDatabase === undefined ? undefined : absolutePath(explicitDatabase, 'D21_DATABASE_PATH');
  const dataDir = absolutePath(options.dataDir ?? env.D21_DATA_DIR ??
    (options.databasePath && !memory ? dirname(databasePath) : defaultDataDirectory), 'D21_DATA_DIR');
  return Object.freeze({
    dataDir,
    databasePath: databasePath ?? join(dataDir, 'sessions.sqlite'),
    originalsDir: join(dataDir, 'knowledge-base', 'originals'),
    logsDir: join(dataDir, 'logs'),
    backupsDir: join(dataDir, 'backups'),
    tlsDir: join(dataDir, 'mcp-tls'),
    qdrantUrl: qdrantUrl(env.QDRANT_URL),
    safeStartup: options.safeStartup === true,
    // The existing factory API may initialize an explicit temporary DB for tests.
    // Environment overrides, unlike that legacy API, must name an existing file.
    requireExistingDatabase: options.safeStartup === true || options.databasePath === undefined && env.D21_DATABASE_PATH !== undefined,
    requireExistingDataDir: options.safeStartup === true || options.dataDir !== undefined || env.D21_DATA_DIR !== undefined,
  });
}

function requireKind(path, kind, label, required) {
  let info;
  try {
    if (!existsSync(path)) { if (!required) return; throw Error(); }
    info = statSync(path);
  } catch { throw new RuntimeConfigError(`${label} must exist and be accessible; no initialization was performed.`); }
  if (!(kind === 'directory' ? info.isDirectory() : info.isFile()))
    throw new RuntimeConfigError(`${label} must be a ${kind}.`);
}

export function validateRuntimePaths(config) {
  requireKind(config.dataDir, 'directory', 'Application data directory', config.requireExistingDataDir);
  if (config.databasePath === ':memory:') {
    if (config.safeStartup) throw new RuntimeConfigError('Safe startup requires an existing SQLite file.');
    return;
  }
  requireKind(dirname(config.databasePath), 'directory', 'SQLite parent directory', config.requireExistingDatabase);
  requireKind(config.databasePath, 'file', 'SQLite database', config.requireExistingDatabase);
}

// Explicit allowlist: credentials and unrelated environment variables never reach health/logging.
export function runtimeDiagnostics(config) {
  return {
    dataDir: config.dataDir, databasePath: config.databasePath,
    originalsDir: config.originalsDir, logsDir: config.logsDir, backupsDir: config.backupsDir,
    qdrant: { url: config.qdrantUrl, connectivity: 'not-checked' },
  };
}
