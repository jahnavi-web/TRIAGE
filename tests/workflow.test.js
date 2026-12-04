import test from "node:test";
import assert from "node:assert/strict";
import { catalog, questionIds } from "../backend/catalog.js";
import { createWorkflow, validateExpert, azureExpert } from "../backend/workflow.js";
import { demandSchema } from "../backend/schema.js";

const answers = Object.fromEntries(questionIds.map((id) => [id, "Evidence: accountable owner, validated targets and dated review. ".repeat(5)]));
const demand = { title: "Test", manager: "Manager", department: "Digital", description: "Test demand", priority: "Medium", answers };
function assessment(kind, score = 8) {
  return {
    questions: catalog[kind].questions.map(([id]) => ({
      id, score, evidence: answers[id].slice(0, 20), rationale: "Evidence reviewed", recommendation: "Confirm with owner"
    })),
    summary: "Specialist assessment"
  };
}

test("real graph handshakes with each specialist with only its own ten answers", async () => {
  const calls = [];
  const run = createWorkflow({ mode: "live" }, async (kind, context, ownAnswers) => {
    calls.push(kind);
    assert.equal(context.title, demand.title);
    assert.equal(Object.keys(ownAnswers).length, 10);
    assert.ok(Object.keys(ownAnswers).every((id) => id.startsWith(kind.toLowerCase())));
    return assessment(kind);
  });
  const report = await run(demand);
  assert.deepEqual(calls.sort(), ["BIA", "PIA", "TIA"]);
  assert.equal(report.total, 240);
  assert.equal(report.overall, 80);
  assert.equal(report.eligible, true);
  assert.equal(Object.values(report.experts).flatMap((e) => e.questions).length, 30);
});

test("gate uses unrounded total: 239 fails, 240 and 241 pass", async () => {
  for (const [adjustment, expected] of [[-1, false], [0, true], [1, true]]) {
    const report = await createWorkflow({ mode: "live" }, async (kind) => {
      const result = assessment(kind);
      if (kind === "BIA") result.questions[0].score += adjustment;
      return result;
    })(demand);
    assert.equal(report.total, 240 + adjustment);
    assert.equal(report.eligible, expected);
    if (!expected) {
      assert.equal(report.gaps.length, 1);
      assert.equal(report.gaps[0].id, "bia-1");
      assert.equal(report.gaps[0].recommendation, "Confirm with owner");
    }
  }
});

test("overall average can qualify despite one specialist below 80", async () => {
  const report = await createWorkflow({ mode: "live" }, async (kind) => assessment(kind, kind === "BIA" ? 6 : 9))(demand);
  assert.equal(report.experts.BIA.score, 60);
  assert.equal(report.overall, 80);
  assert.equal(report.eligible, true);
});

test("invalid question shape, invented evidence, fractional and out-of-range scores are rejected", () => {
  for (const mutate of [
    (raw) => { raw.questions[1].id = raw.questions[0].id; },
    (raw) => { raw.questions[0].id = "pia-1"; },
    (raw) => { raw.questions.pop(); },
    (raw) => { raw.questions[0].evidence = "invented evidence"; },
    (raw) => { raw.questions[0].evidence = ""; },
    (raw) => { raw.questions[0].score = 8.5; },
    (raw) => { raw.questions[0].score = 11; }
  ]) {
    const raw = assessment("BIA");
    mutate(raw);
    assert.throws(() => validateExpert("BIA", raw, answers));
  }
});

test("missing answers cannot earn points; all blank intake produces actionable rework", async () => {
  assert.throws(() => validateExpert("BIA", assessment("BIA"), {}), /evidence|missing answers/);
  const report = await createWorkflow({ mode: "demo" })({ ...demand, answers: {} });
  assert.equal(report.total, 0);
  assert.equal(report.eligible, false);
  assert.equal(report.gaps.length, 30);
  assert.ok(report.gaps.every((q) => q.score === 0 && q.recommendation.length > 30));
});

test("similar approved demand (>= 0.9) is passed to each expert as its own reference; dissimilar ones are not", async () => {
  const prior = { BIA: assessment("BIA", 9), PIA: assessment("PIA", 9), TIA: assessment("TIA", 9) };
  for (const kind of Object.keys(prior)) prior[kind].score = 90;
  const approved = { demandId: "old-1", title: "Earlier", approvedAt: "2026-01-01", description: demand.description,
    answers, documents: [], report: { experts: prior } };
  const unrelated = { ...approved, demandId: "old-2", description: "Completely different", answers: { "bia-1": "warehouse forklift rota" } };
  const references = {};
  const report = await createWorkflow({ mode: "live" }, async (kind, _context, _answers, reference) => {
    references[kind] = reference;
    return assessment(kind);
  }, undefined, () => [unrelated, approved])(demand);
  assert.equal(report.similarity.match.demandId, "old-1");
  assert.equal(report.similarity.compared, 2);
  assert.equal(report.total, 240);
  for (const kind of ["BIA", "PIA", "TIA"]) {
    assert.equal(references[kind].demandId, "old-1");
    assert.equal(references[kind].score, 90);
    assert.ok(references[kind].questions.every((q) => q.id.startsWith(kind.toLowerCase())));
  }
  const none = await createWorkflow({ mode: "live" }, async (kind, _c, _a, reference) => {
    assert.equal(reference, null);
    return assessment(kind);
  }, undefined, () => [unrelated])(demand);
  assert.equal(none.similarity.match, null);
});

test("an expert failure rejects the entire workflow instead of publishing a partial report", async () => {
  await assert.rejects(createWorkflow({ mode: "live" }, async (kind) => {
    if (kind === "PIA") throw new Error("Provider unavailable");
    return assessment(kind);
  })(demand), /Provider unavailable/);
});

test("demo review discloses its completeness basis and completes all 30 questions", async () => {
  const report = await createWorkflow({ mode: "demo" })(demand);
  assert.equal(report.total, 270);
  assert.equal(report.overall, 90);
  assert.ok(Object.values(report.experts).every((expert) => /complete/.test(expert.summary) &&
    expert.questions.length === 10 && expert.questions.every((q) => q.rationale === "A detailed response was provided.")));
});

test("intake rejects unknown questions, whitespace fields and oversized inputs", () => {
  assert.equal(demandSchema.parse({ ...demand, answers: {} }).title, "Test");
  assert.throws(() => demandSchema.parse({ ...demand, title: " " }));
  assert.throws(() => demandSchema.parse({ ...demand, answers: { unexpected: "test" } }));
  assert.throws(() => demandSchema.parse({ ...demand, description: "x".repeat(12001) }));
});

test("Azure adapter sends configured deployment, skill instructions and evidence, and surfaces provider failures", async (t) => {
  const config = { endpoint: "https://example.invalid/chat/completions", model: "test-deployment", apiKey: "test-not-a-secret" };
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async (url, options) => {
    assert.equal(url, config.endpoint);
    assert.equal(options.headers["api-key"], config.apiKey);
    const body = JSON.parse(options.body);
    assert.equal(body.model, config.model);
    assert.match(body.messages[0].content, /Business impact expert/);
    assert.match(body.messages[0].content, /Never approve a demand yourself/);
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.equal(JSON.parse(body.messages[1].content).questions.length, 10);
    return Response.json({ choices: [{ message: { content: JSON.stringify(assessment("BIA")) } }] });
  };
  assert.deepEqual(await azureExpert("BIA", {}, answers, config), assessment("BIA"));
  globalThis.fetch = async () => new Response("sensitive provider detail", { status: 429 });
  await assert.rejects(azureExpert("BIA", {}, answers, config), /HTTP 429/);
  globalThis.fetch = async () => Response.json({ choices: [{ message: { content: "not json" } }] });
  await assert.rejects(azureExpert("BIA", {}, answers, config), SyntaxError);
});
