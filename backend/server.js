import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { createStore } from "./store.js";
import { createWorkflow } from "./workflow.js";
import { createApp } from "./app.js";

const root = fileURLToPath(new URL("../", import.meta.url));
if (existsSync(resolve(root, ".env"))) process.loadEnvFile(resolve(root, ".env"));
const mode = process.env.TRIAGE_MODE || "demo";
if (!["demo", "live"].includes(mode)) throw new Error("TRIAGE_MODE must be demo or live");
const config = {
  mode,
  endpoint: process.env.AZURE_AI_ENDPOINT,
  model: process.env.AZURE_AI_MODEL,
  apiKey: process.env.AZURE_AI_API_KEY
};
if (mode === "live") {
  if (!config.endpoint || !config.model || !config.apiKey) {
    throw new Error("Live mode requires AZURE_AI_ENDPOINT, AZURE_AI_MODEL and AZURE_AI_API_KEY");
  }
  if (new URL(config.endpoint).protocol !== "https:") throw new Error("Live provider endpoint must use HTTPS");
}
const port = Number(process.env.PORT || 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
const store = createStore(resolve(root, process.env.TRIAGE_DB_PATH || "data/triage.sqlite"));
const { app, drain } = createApp({ store, workflow: createWorkflow(config, undefined, undefined, () => store.approvedHistory()), config });
const server = app.listen(port, "127.0.0.1", () => {
  console.log(`Triage API: http://127.0.0.1:${port} | ${mode.toUpperCase()} | local demo access only`);
});
server.on("error", (error) => { console.error(error.message); store.close(); process.exitCode = 1; });
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close(async () => { await drain(); store.close(); });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
