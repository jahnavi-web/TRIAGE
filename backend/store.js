import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

export class ConflictError extends Error {}
export class NotFoundError extends Error {}

export function createStore(path) {
  if (path !== ":memory:") mkdirSync(dirname(resolve(path)), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS demands (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, manager TEXT NOT NULL,
      department TEXT NOT NULL, priority TEXT NOT NULL,
      payload TEXT NOT NULL, status TEXT NOT NULL, mode TEXT NOT NULL,
      report TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS decisions (
      id INTEGER PRIMARY KEY, demand_id TEXT NOT NULL UNIQUE REFERENCES demands(id),
      decision TEXT NOT NULL, approver TEXT NOT NULL, comments TEXT NOT NULL, decided_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS approved_demands (
      demand_id TEXT PRIMARY KEY REFERENCES demands(id), title TEXT NOT NULL,
      manager TEXT NOT NULL, department TEXT NOT NULL, overall REAL NOT NULL,
      report TEXT NOT NULL, approver TEXT NOT NULL, comments TEXT NOT NULL, approved_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY, demand_id TEXT NOT NULL REFERENCES demands(id),
      event TEXT NOT NULL, actor TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS demand_documents (
      id INTEGER PRIMARY KEY, demand_id TEXT NOT NULL REFERENCES demands(id),
      name TEXT NOT NULL, type TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL,
      text TEXT NOT NULL, truncated INTEGER NOT NULL, created_at TEXT NOT NULL
    );
  `);
  const now = () => new Date().toISOString();
  const event = (id, name, actor = "Triage orchestrator") =>
    db.prepare("INSERT INTO audit_events(demand_id,event,actor,created_at) VALUES(?,?,?,?)").run(id, name, actor, now());
  const transaction = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try { const result = fn(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  };
  const decode = (row) => row ? ({
    ...row, payload: JSON.parse(row.payload), report: row.report ? JSON.parse(row.report) : null
  }) : null;
  const get = (id) => {
    const row = decode(db.prepare("SELECT * FROM demands WHERE id=?").get(id));
    if (!row) throw new NotFoundError("Demand not found");
    return {
      ...row,
      decision: db.prepare("SELECT * FROM decisions WHERE demand_id=?").get(id) || null,
      documents: db.prepare(`SELECT id,name,type,size,sha256,length(text) AS characters,truncated,created_at
        FROM demand_documents WHERE demand_id=? ORDER BY id`).all(id).map((doc) => ({ ...doc, truncated: Boolean(doc.truncated) })),
      audit: db.prepare("SELECT * FROM audit_events WHERE demand_id=? ORDER BY id").all(id)
    };
  };
  // This application runs one API process; interrupted work is explicitly retryable.
  transaction(() => {
    const interrupted = db.prepare("SELECT id FROM demands WHERE status='ASSESSING'").all();
    for (const { id } of interrupted) {
      db.prepare("UPDATE demands SET status='FAILED',error=?,updated_at=? WHERE id=?")
        .run("Assessment interrupted by server restart. Retry assessment.", now(), id);
      event(id, "ASSESSMENT_INTERRUPTED");
    }
  });
  return {
    db, get,
    list() {
      return db.prepare(`SELECT id,title,manager,department,priority,status,mode,created_at,updated_at,
        json_extract(report,'$.overall') AS overall FROM demands ORDER BY created_at DESC`).all();
    },
    create(payload, mode, documents = []) {
      return transaction(() => {
        const id = randomUUID();
        const time = now();
        db.prepare(`INSERT INTO demands(id,title,manager,department,priority,payload,status,mode,created_at,updated_at)
          VALUES(?,?,?,?,?,?,'ASSESSING',?,?,?)`)
          .run(id, payload.title, payload.manager, payload.department, payload.priority, JSON.stringify(payload), mode, time, time);
        event(id, "DEMAND_SUBMITTED", payload.manager);
        for (const document of documents) {
          db.prepare(`INSERT INTO demand_documents(demand_id,name,type,size,sha256,text,truncated,created_at)
            VALUES(?,?,?,?,?,?,?,?)`).run(id, document.name, document.type, document.size, document.sha256,
            document.text, document.truncated ? 1 : 0, time);
        }
        if (documents.length) event(id, `DOCUMENTS_UPLOADED (${documents.length})`, payload.manager);
        return get(id);
      });
    },
    documentText(id) {
      return db.prepare("SELECT name,text,truncated FROM demand_documents WHERE demand_id=? ORDER BY id").all(id)
        .map((document) => ({ ...document, truncated: Boolean(document.truncated) }));
    },
    complete(id, report) {
      transaction(() => {
        const changed = db.prepare("UPDATE demands SET status=?,report=?,error=NULL,updated_at=? WHERE id=? AND status='ASSESSING'")
          .run(report.eligible ? "PENDING_COMMITTEE" : "REWORK_REQUIRED", JSON.stringify(report), now(), id);
        if (changed.changes !== 1) throw new ConflictError("Demand is not being assessed");
        if (report.similarity?.match) event(id, `SIMILAR_APPROVED_DEMAND_REFERENCED (${report.similarity.match.demandId})`);
        event(id, report.eligible ? "COMMITTEE_GATE_PASSED" : "REWORK_REQUESTED");
      });
    },
    fail(id, message) {
      transaction(() => {
        const changed = db.prepare("UPDATE demands SET status='FAILED',error=?,updated_at=? WHERE id=? AND status='ASSESSING'")
          .run(message, now(), id);
        if (changed.changes !== 1) throw new ConflictError("Demand is not being assessed");
        event(id, "ASSESSMENT_FAILED");
      });
    },
    retry(id) {
      return transaction(() => {
        get(id);
        const changed = db.prepare("UPDATE demands SET status='ASSESSING',error=NULL,updated_at=? WHERE id=? AND status='FAILED'").run(now(), id);
        if (changed.changes !== 1) throw new ConflictError("Only failed assessments may be retried");
        event(id, "ASSESSMENT_RETRIED");
        return get(id);
      });
    },
    decide(id, input) {
      return transaction(() => {
        const demand = get(id);
        if (demand.status !== "PENDING_COMMITTEE" || !demand.report?.eligible || demand.report.total < 240) {
          throw new ConflictError("Only eligible demands awaiting committee may be decided");
        }
        const time = now();
        db.prepare("INSERT INTO decisions(demand_id,decision,approver,comments,decided_at) VALUES(?,?,?,?,?)")
          .run(id, input.decision, input.approver, input.comments, time);
        const approved = input.decision === "approve";
        db.prepare("UPDATE demands SET status=?,updated_at=? WHERE id=?")
          .run(approved ? "APPROVED" : "REJECTED", time, id);
        if (approved) {
          db.prepare(`INSERT INTO approved_demands(demand_id,title,manager,department,overall,report,approver,comments,approved_at)
            VALUES(?,?,?,?,?,?,?,?,?)`).run(id, demand.title, demand.manager, demand.department,
            demand.report.overall, JSON.stringify(demand.report), input.approver, input.comments, time);
        }
        event(id, approved ? "COMMITTEE_APPROVED" : "COMMITTEE_REJECTED", input.approver);
        return get(id);
      });
    },
    approved() { return db.prepare("SELECT * FROM approved_demands ORDER BY approved_at DESC").all(); },
    approvedHistory() {
      return db.prepare(`SELECT a.demand_id, a.title, a.approved_at, a.report, d.payload FROM approved_demands a
        JOIN demands d ON d.id=a.demand_id ORDER BY a.approved_at DESC`).all().map((row) => {
        const payload = JSON.parse(row.payload);
        return {
          demandId: row.demand_id, title: row.title, approvedAt: row.approved_at,
          description: payload.description, answers: payload.answers || {},
          documents: db.prepare("SELECT text FROM demand_documents WHERE demand_id=? ORDER BY id").all(row.demand_id),
          report: JSON.parse(row.report)
        };
      });
    },
    close() { db.close(); }
  };
}
