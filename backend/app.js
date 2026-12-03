import express from "express";
import multer from "multer";
import { ZodError } from "zod";
import { catalog } from "./catalog.js";
import { demandSchema, decisionSchema } from "./schema.js";
import { ConflictError, NotFoundError } from "./store.js";
import { DocumentError, MAX_DOCUMENT_BYTES, MAX_DOCUMENTS, parseDocuments } from "./documents.js";

export function createApp({ store, workflow, config }) {
  const app = express();
  app.use(express.json({ limit: "256kb" }));
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { files: MAX_DOCUMENTS, fileSize: MAX_DOCUMENT_BYTES, fields: 2, fieldSize: 256 * 1024, parts: MAX_DOCUMENTS + 2 }
  });
  const jobs = new Set();
  // Bound provider concurrency to one demand (three parallel experts) per process.
  let queue = Promise.resolve();
  function schedule(demand) {
    const job = queue.then(async () => {
      try { store.complete(demand.id, await workflow({ ...demand.payload, documents: store.documentText(demand.id) })); }
      catch (error) {
        console.error(`Assessment failed for ${demand.id}: ${error.name}`);
        const message = error instanceof ZodError
          ? "Expert returned an invalid assessment schema. Check the model and retry."
          : error.name === "TimeoutError" ? "Provider timed out. Retry assessment."
            : error instanceof SyntaxError ? "Provider returned invalid JSON. Retry assessment."
              : error.message;
        store.fail(demand.id, message);
      }
    });
    queue = job.catch((error) => { console.error("Could not persist assessment failure:", error.name); });
    jobs.add(job);
    job.then(() => jobs.delete(job), () => jobs.delete(job));
  }
  app.get("/api/health", (_req, res) => res.json({ status: "ok", mode: config.mode, provider: config.mode === "live" ? "Azure AI Foundry" : "Offline simulation" }));
  app.get("/api/catalog", (_req, res) => res.json(catalog));
  app.get("/api/demands", (_req, res) => res.json(store.list()));
  app.post("/api/demands", upload.array("documents", MAX_DOCUMENTS), async (req, res) => {
    let body = req.body;
    if (req.is("multipart/form-data")) {
      try { body = JSON.parse(req.body.demand || ""); }
      catch { return res.status(400).json({ error: "Multipart field 'demand' must contain demand JSON" }); }
    }
    const payload = demandSchema.parse(body);
    const documents = await parseDocuments(req.files || []);
    const demand = store.create(payload, config.mode, documents);
    schedule(demand);
    res.status(202).json(demand);
  });
  app.get("/api/approved", (_req, res) => res.json(store.approved()));
  app.get("/api/demands/:id", (req, res) => res.json(store.get(req.params.id)));
  app.post("/api/demands/:id/retry", (req, res) => {
    const existing = store.get(req.params.id);
    if (existing.mode !== config.mode) throw new ConflictError("Restart with the demand's original mode to retry");
    const demand = store.retry(existing.id);
    schedule(demand);
    res.status(202).json(demand);
  });
  app.post("/api/demands/:id/decision", (req, res) => {
    if (req.get("X-Demo-Role") !== "committee") return res.status(403).json({ error: "Switch to the committee demo role to decide" });
    res.json(store.decide(req.params.id, decisionSchema.parse(req.body)));
  });
  app.use((_req, res) => res.status(404).json({ error: "API route not found" }));
  app.use((error, _req, res, _next) => {
    if (error instanceof ZodError) return res.status(400).json({ error: "Invalid input", details: error.issues });
    if (error instanceof NotFoundError) return res.status(404).json({ error: error.message });
    if (error instanceof ConflictError) return res.status(409).json({ error: error.message });
    if (error instanceof DocumentError) return res.status(400).json({ error: error.message });
    if (error instanceof multer.MulterError) {
      return res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
        error: error.code === "LIMIT_FILE_SIZE" ? "Each document must be 10 MB or smaller"
          : error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE" ? `Upload at most ${MAX_DOCUMENTS} documents in the 'documents' field`
            : "Invalid document upload"
      });
    }
    if (error.type === "entity.parse.failed") return res.status(400).json({ error: "Malformed JSON" });
    if (error.type === "entity.too.large") return res.status(413).json({ error: "Demand exceeds 256 KB" });
    console.error("API error:", error.name);
    res.status(500).json({ error: "Internal server error; see API logs" });
  });
  return { app, drain: () => Promise.allSettled([...jobs]) };
}
