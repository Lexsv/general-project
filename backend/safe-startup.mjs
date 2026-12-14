import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { validateRuntimePaths, runtimeDiagnostics, RuntimeConfigError } from './runtime-config.mjs';
import { validateRuntimeSchema } from './runtime-schema.mjs';

// Verification startup deliberately does not construct ANY application services.
// Their constructors migrate, recover, start timers, or enqueue external work.
export function createSafeStartupServer(config) {
  validateRuntimePaths(config);
  let db;
  try {
    // Use ordinary read-only WAL semantics so committed, uncheckpointed records
    // are visible. immutable=1 would incorrectly ignore the WAL. SQLite may use
    // coordination sidecars, but this connection cannot write application data.
    db = new DatabaseSync(config.databasePath, { readOnly: true });
    validateRuntimeSchema(db);
  } catch (error) {
    if (error.code === 'D21_SCHEMA_INCOMPATIBLE') throw error;
    throw new RuntimeConfigError('Safe startup could not validate the existing SQLite database; no initialization or migration was performed.');
  } finally { db?.close(); }

  const health = {
    status: 'ready', mode: 'safe-verification', applicationReady: false,
    schema: 'compatible', writesEnabled: false, backgroundActivityEnabled: false,
    ...runtimeDiagnostics(config),
  };
  const server = createServer((req, res) => {
    const reply = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(value));
    };
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '') ||
        !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
        req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) {
      reply(403, { error: 'Local same-origin access required.' }); return;
    }
    if (req.url === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) {
      reply(200, health); return;
    }
    reply(503, { error: 'Application operations are disabled during safe verification startup.' });
  });
  server.runtime = config;
  server.stopExecutions = async () => {};
  return server;
}
