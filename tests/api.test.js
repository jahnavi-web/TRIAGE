import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStore, ConflictError } from "../backend/store.js";
import { createApp } from "../backend/app.js";
import { createWorkflow } from "../backend/workflow.js";
import { questionIds } from "../backend/catalog.js";

const payload = (rich = true) => ({
  title: "Demand test", manager: "Manager", department: "Digital", priority: "High",
  description: "Test the complete persisted workflow",
  answers: Object.fromEntries(questionIds.map((id) => [id, rich ? "Fictional evidence for testing completeness, with owner, date and documented review. ".repeat(4) : ""]))
});
const approval = { decision: "approve", approver: "Committee human", comments: "Evidence verified by committee" };

async function fixture(t, workflow = createWorkflow({ mode: "demo" })) {
  const store = createStore(":memory:");
  const { app, drain } = createApp({ store, workflow, config: { mode: "demo" } });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => { await drain(); await new Promise((resolve) => server.close(resolve)); store.close(); });
  return {
    store, drain,
    async upload(demand, files) {
      const form = new FormData();
      form.append("demand", typeof demand === "string" ? demand : JSON.stringify(demand));
      for (const [name, content] of files) form.append("documents", new Blob([content]), name);
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/demands`, { method: "POST", body: form });
      return { status: response.status, body: await response.json() };
    },
    async request(path, method = "GET", data, role = "manager") {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
        method, headers: { "Content-Type": "application/json", "X-Demo-Role": role },
        body: data === undefined ? undefined : JSON.stringify(data)
      });
      return { status: response.status, body: await response.json() };
    }
  };
}

test("HTTP intake, human gate and atomic approved portfolio retain all relevant information", async (t) => {
  const { request, drain, store } = await fixture(t);
  const submitted = await request("demands", "POST", payload());
  assert.equal(submitted.status, 202);
  assert.equal(submitted.body.status, "ASSESSING");
  await drain();
  const id = submitted.body.id;
  const assessed = await request(`demands/${id}`);
  assert.equal(assessed.body.status, "PENDING_COMMITTEE");
  assert.equal(assessed.body.report.overall, 90);
  assert.equal((await request("approved")).body.length, 0);
  assert.equal((await request(`demands/${id}/decision`, "POST", approval)).status, 403);
  assert.equal((await request(`demands/${id}/decision`, "POST", { ...approval, comments: " " }, "committee")).status, 400);
  assert.equal((await request(`demands/${id}/decision`, "POST", approval, "committee")).body.status, "APPROVED");
  const approved = (await request("approved")).body;
  assert.equal(approved.length, 1);
  assert.equal(approved[0].demand_id, id);
  assert.equal(approved[0].manager, "Manager");
  assert.equal(approved[0].overall, 90);
  assert.equal(approved[0].approver, approval.approver);
  assert.equal(JSON.parse(approved[0].report).total, 270);
  assert.equal((await request(`demands/${id}/decision`, "POST", approval, "committee")).status, 409);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM decisions").get().n, 1);
  const final = (await request(`demands/${id}`)).body;
  assert.deepEqual(final.audit.map((event) => event.event), ["DEMAND_SUBMITTED", "COMMITTEE_GATE_PASSED", "COMMITTEE_APPROVED"]);
});

test("below-threshold and rejected demands cannot enter approved portfolio", async (t) => {
  const { request, drain } = await fixture(t);
  const low = (await request("demands", "POST", payload(false))).body.id;
  await drain();
  const report = (await request(`demands/${low}`)).body;
  assert.equal(report.status, "REWORK_REQUIRED");
  assert.equal(report.report.gaps.length, 30);
  assert.equal((await request(`demands/${low}/decision`, "POST", approval, "committee")).status, 409);
  const high = (await request("demands", "POST", payload())).body.id;
  await drain();
  assert.equal((await request(`demands/${high}/decision`, "POST", { ...approval, decision: "reject" }, "committee")).body.status, "REJECTED");
  assert.equal((await request("approved")).body.length, 0);
});

test("failure is persisted with no fabricated report and can be retried", async (t) => {
  let fails = true;
  const graph = createWorkflow({ mode: "demo" });
  const { request, drain } = await fixture(t, async (input) => {
    if (fails) throw new Error("Provider unavailable");
    return graph(input);
  });
  const id = (await request("demands", "POST", payload())).body.id;
  await drain();
  const failed = (await request(`demands/${id}`)).body;
  assert.equal(failed.status, "FAILED");
  assert.equal(failed.report, null);
  assert.match(failed.error, /Provider unavailable/);
  fails = false;
  assert.equal((await request(`demands/${id}/retry`, "POST")).status, 202);
  await drain();
  assert.equal((await request(`demands/${id}`)).body.status, "PENDING_COMMITTEE");
  assert.equal((await request(`demands/${id}/retry`, "POST")).status, 409);
});

test("pending assessment cannot be approved, unknown IDs and invalid requests return explicit errors", async (t) => {
  let release;
  const barrier = new Promise((resolve) => { release = resolve; });
  const { request, drain } = await fixture(t, async (input) => {
    await barrier;
    return createWorkflow({ mode: "demo" })(input);
  });
  t.after(() => release());
  const id = (await request("demands", "POST", payload())).body.id;
  assert.equal((await request(`demands/${id}/decision`, "POST", approval, "committee")).status, 409);
  assert.equal((await request("demands/missing")).status, 404);
  assert.equal((await request("demands", "POST", { title: "Incomplete" })).status, 400);
  release();
  await drain();
});

test("multipart upload stores document text, routes excerpts and is reused on retry", async (t) => {
  let fails = true;
  const graph = createWorkflow({ mode: "demo" });
  const { request, drain, store, upload } = await fixture(t, async (input) => {
    if (fails) throw new Error("Provider unavailable");
    return graph(input);
  });
  const docText = "BIA-1 Business problem\nBacklog of 420 cases measured in Q3.\nTIA-8 Operations and monitoring\nAzure Monitor alerts route to the service desk.";
  const response = await upload({ ...payload(false), answers: { "bia-1": "Manual note." } }, [["evidence.txt", docText]]);
  assert.equal(response.status, 202);
  assert.equal(response.body.documents[0].name, "evidence.txt");
  assert.equal(response.body.documents[0].characters, docText.length);
  const id = response.body.id;
  assert.equal(store.documentText(id)[0].text, docText);
  await drain();
  assert.equal((await request(`demands/${id}`)).body.status, "FAILED");
  fails = false;
  await request(`demands/${id}/retry`, "POST");
  await drain();
  const { extraction, experts } = (await request(`demands/${id}`)).body.report;
  assert.deepEqual(extraction.routes.map((route) => [route.id, route.expert]), [["bia-1", "BIA"], ["tia-8", "TIA"]]);
  assert.match(experts.BIA.questions[0].evidence, /^Manual note\./);
  assert.ok(experts.BIA.questions[0].score > 0);
  assert.equal(experts.PIA.score, 0);
});

test("multipart upload rejects bad demand JSON, unsupported files and too many files without creating demands", async (t) => {
  const { request, upload } = await fixture(t);
  assert.equal((await upload("{bad", [["a.txt", "x"]])).status, 400);
  const unsupported = await upload(payload(), [["macro.docm", "x"]]);
  assert.equal(unsupported.status, 400);
  assert.match(unsupported.body.error, /supported types/);
  const many = await upload(payload(), Array.from({ length: 6 }, (_, i) => [`${i}.txt`, "text"]));
  assert.equal(many.status, 400);
  assert.match(many.body.error, /at most 5/);
  assert.equal((await request("demands")).body.length, 0);
});

test("SQLite restart preserves approved records and explicitly marks interrupted jobs failed", async () => {
  const directory = mkdtempSync(join(tmpdir(), "triage-test-"));
  const path = join(directory, "test.sqlite");
  let store;
  try {
    store = createStore(path);
    const approvedId = store.create(payload(), "demo").id;
    store.complete(approvedId, await createWorkflow({ mode: "demo" })(payload()));
    store.decide(approvedId, approval);
    const interruptedId = store.create(payload(), "demo").id;
    store.close();
    store = createStore(path);
    assert.equal(store.get(approvedId).status, "APPROVED");
    assert.equal(store.approved()[0].approver, approval.approver);
    assert.equal(store.get(interruptedId).status, "FAILED");
    assert.match(store.get(interruptedId).error, /interrupted/);
    assert.throws(() => store.decide(interruptedId, approval), ConflictError);
    assert.equal(store.get(interruptedId).audit.at(-1).event, "ASSESSMENT_INTERRUPTED");
  } finally {
    store?.close();
    rmSync(directory, { recursive: true });
  }
});

test("orchestrator reads approved demands from SQLite and audits a similar-demand reference", async () => {
  const store = createStore(":memory:");
  try {
    const graph = createWorkflow({ mode: "demo" }, undefined, undefined, () => store.approvedHistory());
    const firstId = store.create(payload(), "demo").id;
    const first = await graph(payload());
    assert.equal(first.similarity.match, null);
    store.complete(firstId, first);
    store.decide(firstId, approval);
    const secondId = store.create(payload(), "demo").id;
    const second = await graph(payload());
    assert.equal(second.similarity.match.demandId, firstId);
    assert.equal(second.similarity.match.similarity, 1);
    store.complete(secondId, second);
    assert.ok(store.get(secondId).audit.some((e) => e.event === `SIMILAR_APPROVED_DEMAND_REFERENCED (${firstId})`));
  } finally { store.close(); }
});

test("decision transaction rolls back every table when portfolio persistence fails", async () => {
  const store = createStore(":memory:");
  try {
    const id = store.create(payload(), "demo").id;
    store.complete(id, await createWorkflow({ mode: "demo" })(payload()));
    store.db.exec("CREATE TRIGGER reject_insert BEFORE INSERT ON approved_demands BEGIN SELECT RAISE(ABORT, 'simulated disk failure'); END");
    assert.throws(() => store.decide(id, approval), /simulated disk failure/);
    assert.equal(store.get(id).status, "PENDING_COMMITTEE");
    assert.equal(store.get(id).decision, null);
    assert.equal(store.approved().length, 0);
    assert.deepEqual(store.get(id).audit.map((event) => event.event), ["DEMAND_SUBMITTED", "COMMITTEE_GATE_PASSED"]);
  } finally { store.close(); }
});
