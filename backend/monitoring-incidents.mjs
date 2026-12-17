import { randomUUID } from "node:crypto";
import { modelName } from "./monitoring.mjs";

// Only a validated, server-rendered report is stored. Claim the event in one
// statement so overlapping requests cannot dispatch the same paid analysis.
// A renewable lease lets a new process retry an interrupted attempt.
const leaseMs = 120000;
export function incidentStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS monitoring_incidents (
    event_id TEXT PRIMARY KEY, event_time INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('analyzing','completed','failed')),
    updated INTEGER NOT NULL, owner TEXT, provider TEXT, model TEXT,
    coverage TEXT, report TEXT
  )`);
  const status = db.prepare(
    "SELECT status, updated FROM monitoring_incidents WHERE event_id=? AND event_time=?",
  );
  const saved = db.prepare(
    "SELECT * FROM monitoring_incidents WHERE event_id=? AND event_time=? AND status='completed'",
  );
  const claim =
    db.prepare(`INSERT INTO monitoring_incidents(event_id,event_time,status,updated,owner)
    VALUES(?,?,'analyzing',?,?)
    ON CONFLICT(event_id) DO UPDATE SET status='analyzing',updated=excluded.updated,owner=excluded.owner
    WHERE event_time=excluded.event_time AND (status='failed' OR (status='analyzing' AND updated < ?))`);
  const renew = db.prepare(
    "UPDATE monitoring_incidents SET updated=? WHERE event_id=? AND owner=?",
  );
  const complete =
    db.prepare(`UPDATE monitoring_incidents SET status='completed',updated=?,provider=?,model=?,
    coverage=?,report=?,owner=NULL WHERE event_id=? AND owner=?`);
  const fail = db.prepare(
    "UPDATE monitoring_incidents SET status='failed',updated=?,owner=NULL WHERE event_id=? AND owner=?",
  );
  function read(event, legacy) {
    const row =
      saved.get(event.eventId, event.timestamp) ??
      (legacy?.eventId && saved.get(legacy.eventId, legacy.timestamp));
    if (!row) return null;
    return {
      ...JSON.parse(row.report),
      eventId: event.eventId,
      status: row.status,
      analyzedAt: row.updated,
      provider: row.provider,
      model: row.model,
      coverage: row.coverage,
    };
  }
  return {
    read,
    status(event, legacy) {
      if (
        legacy?.eventId &&
        status.get(legacy.eventId, legacy.timestamp)?.status === "completed"
      )
        return "completed";
      const row = status.get(event.eventId, event.timestamp);
      if (row?.status === "analyzing" && row.updated < Date.now() - leaseMs)
        return "failed";
      return row?.status ?? null;
    },
    async run(event, config, analyze) {
      const id = event.eventId,
        owner = randomUUID(),
        now = Date.now();
      if (!claim.run(id, event.timestamp, now, owner, now - leaseMs).changes)
        return read(event);
      let owned = true;
      const timer = setInterval(() => {
        try {
          owned = !!renew.run(Date.now(), id, owner).changes;
        } catch {
          owned = false;
        }
      }, leaseMs / 3);
      timer.unref();
      try {
        const report = await analyze(() => owned);
        if (
          !owned ||
          !complete.run(
            Date.now(),
            config.providerId,
            modelName(config.modelId),
            report.partial ? "partial" : "complete",
            JSON.stringify(report),
            id,
            owner,
          ).changes
        )
          throw Error("Incident ownership lost");
        return read(event);
      } catch (error) {
        fail.run(Date.now(), id, owner);
        throw error;
      } finally {
        clearInterval(timer);
      }
    },
  };
}
