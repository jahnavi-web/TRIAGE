import test from "node:test";
import assert from "node:assert/strict";
import { catalog } from "../backend/catalog.js";
import { DocumentError, parseDocuments } from "../backend/documents.js";
import { azureExtract, offlineExtract, validateRoutes } from "../backend/extraction.js";
import { createWorkflow } from "../backend/workflow.js";
import { makeDocx, makePdf } from "./fixtures.js";

const file = (originalname, content) => ({ originalname, buffer: Buffer.isBuffer(content) ? content : Buffer.from(content) });
const demand = { title: "Doc demand", manager: "Owner", department: "Ops", priority: "High", description: "Documented demand", answers: {} };

test("PDF, DOCX and Markdown text is extracted and each section routes to its own question", async () => {
  const documents = await parseDocuments([
    file("business.pdf", makePdf(["BIA-1 Business problem", "Ticket backlog is 420 cases; owner Priya Shah."])),
    file("privacy.docx", makeDocx(["PIA-2 Lawful basis", "Legitimate interest assessment LIA-7 approved by privacy office."])),
    file("tech.md", "## **TIA-3 Security controls**\nGuidance: Describe controls.\n\nSSO with MFA and Key Vault secrets.\n## TIA-11 Not a question\nstill security text\n\nCapacity and performance: 200 requests per second, p95 under 300 ms.")
  ]);
  const { routes } = offlineExtract(documents);
  const byId = Object.fromEntries(routes.map((route) => [route.id, route]));
  assert.deepEqual(Object.keys(byId).sort(), ["bia-1", "pia-2", "tia-3", "tia-4"]);
  assert.equal(byId["bia-1"].excerpt, "Ticket backlog is 420 cases; owner Priya Shah.");
  assert.equal(byId["bia-1"].document, "business.pdf");
  assert.match(byId["pia-2"].excerpt, /LIA-7 approved/);
  assert.doesNotMatch(byId["tia-3"].excerpt, /Guidance/);
  assert.match(byId["tia-3"].excerpt, /still security text/);
  assert.equal(byId["tia-4"].excerpt, "200 requests per second, p95 under 300 ms.");
  for (const route of routes) {
    assert.ok(documents.find((document) => document.name === route.document).text.includes(route.excerpt));
  }
});

test("unstructured prose without headings is routed sentence by sentence to matching experts", () => {
  const text = [
    "Global Expense Platform",
    "",
    "The organization proposes implementing a cloud-based expense platform for 8,000 employees.",
    "Data processed includes employee name, employee ID, business email, bank reference and IP address.",
    "Access will use MFA, role-based access control, just-in-time privileged access and session logging.",
    "Expense information will only be retained according to the approved retention schedule.",
    "During normal operations, the RTO is 8 hours and RPO is 1 hour; availability is 99.9 percent.",
    "Major dependencies include Microsoft Entra ID, SAP S/4HANA and the external SaaS provider.",
    "International transfers will be governed through contractual transfer mechanisms and processor agreements."
  ].join("\n");
  const { routes, methods } = offlineExtract([{ name: "prose.docx", text }]);
  const ids = (needle) => routes.filter((route) => route.excerpt.includes(needle)).map((route) => route.id);
  assert.deepEqual(methods, ["keywords"]);
  assert.ok(ids("employee name").includes("pia-1"));
  assert.ok(ids("MFA").includes("pia-6") && ids("MFA").includes("tia-3"));
  assert.ok(ids("retained").includes("pia-5"));
  assert.ok(ids("RTO is 8 hours").includes("tia-5"));
  assert.ok(ids("Entra ID").includes("tia-2"));
  assert.ok(ids("International transfers").includes("pia-7"));
  assert.ok(ids("proposes").includes("bia-1"));
  assert.ok(!routes.some((route) => route.excerpt === "Global Expense Platform"));
  assert.ok(!ids("RTO is 8 hours").some((id) => id.startsWith("pia-")));
  assert.equal(ids("99.9 percent").length, ids("RTO is 8 hours").length);
  assert.ok(routes.every((route) => text.includes(route.excerpt)));
});

test("unsupported, spoofed, empty, non-UTF-8 and excess documents are rejected; duplicate names are disambiguated", async () => {
  for (const [name, content, message] of [
    ["payload.exe", "x", /supported types/],
    ["fake.pdf", "BIA-1 not a pdf", /valid PDF/],
    ["fake.docx", "plain text", /valid DOCX/],
    ["blank.txt", " \n\t", /no extractable text/],
    ["binary.txt", Buffer.from([0xff, 0xfe, 0xfd]), /UTF-8/],
    ["empty.md", Buffer.alloc(0), /empty/]
  ]) {
    await assert.rejects(parseDocuments([file(name, content)]), (error) => error instanceof DocumentError && message.test(error.message));
  }
  await assert.rejects(parseDocuments(Array.from({ length: 6 }, (_, i) => file(`${i}.txt`, "text"))), /at most 5/);
  const documents = await parseDocuments([file("../evidence.txt", "one"), file("evidence.txt", "two")]);
  assert.deepEqual(documents.map((document) => document.name), ["evidence.txt", "evidence.txt (2)"]);
});

test("LLM routes are kept only when the excerpt is verifiable in the named document", () => {
  const documents = [{ name: "a.txt", text: "Retention is 24 months\nwith automated deletion." }];
  const result = validateRoutes({ routes: [
    { id: "pia-5", document: "a.txt", excerpt: "Retention is 24 months with automated deletion." },
    { id: "pia-5", document: "a.txt", excerpt: "Retention is   24 months with automated deletion." },
    { id: "pia-5", document: "a.txt", excerpt: "Retention is 12 months" },
    { id: "pia-99", document: "a.txt", excerpt: "Retention" },
    { id: "pia-5", document: "missing.txt", excerpt: "Retention" }
  ] }, documents);
  assert.equal(result.routes.length, 1);
  assert.equal(result.rejected, 4);
});

test("orchestrator merges manual answers and routes document evidence only to the matching expert", async () => {
  const received = {};
  const documents = [{ name: "combined.txt", text: "BIA-4 Expected benefits\nSaves EUR 250k per year.\nPIA-1 Personal data inventory\nEmployee email addresses only." }];
  const workflow = createWorkflow({ mode: "live" }, async (kind, _context, answers) => {
    received[kind] = answers;
    return {
      questions: catalog[kind].questions.map(([id]) => ({
        id, score: answers[id] ? 8 : 0, evidence: answers[id] ? answers[id].slice(0, 12) : "",
        rationale: "Reviewed", recommendation: "Confirm"
      })),
      summary: "Done"
    };
  }, async (docs) => offlineExtract(docs));
  const report = await workflow({ ...demand, answers: { "bia-4": "Manual benefit note." }, documents });
  assert.equal(received.BIA["bia-4"], "Manual benefit note.\n\n[Document: combined.txt]\nSaves EUR 250k per year.");
  assert.equal(received.PIA["pia-1"], "[Document: combined.txt]\nEmployee email addresses only.");
  assert.ok(!JSON.stringify(received.BIA).includes("Employee email"));
  assert.ok(!JSON.stringify(received.TIA).includes("EUR 250k"));
  assert.deepEqual(report.extraction.documents[0].routed, { BIA: 1, PIA: 1, TIA: 0 });
  assert.deepEqual(report.extraction.routes.map((route) => route.expert), ["BIA", "PIA"]);
});

test("Azure orchestrator extraction sends documents and catalog, and discards invented excerpts", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const documents = [{ name: "notes.txt", text: "Architecture uses three services behind a gateway.", truncated: false }];
  globalThis.fetch = async (_url, options) => {
    const body = JSON.parse(options.body);
    const input = JSON.parse(body.messages[1].content);
    assert.equal(input.questions.length, 30);
    assert.equal(input.documents[0].name, "notes.txt");
    assert.match(body.messages[0].content, /exact contiguous quotes/);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ routes: [
      { id: "tia-1", document: "notes.txt", excerpt: "Architecture uses three services behind a gateway." },
      { id: "tia-5", document: "notes.txt", excerpt: "RTO is four hours." }
    ] }) } }] });
  };
  const result = await azureExtract(documents, { endpoint: "https://example.invalid", model: "m", apiKey: "k" }, "skill");
  assert.deepEqual(result.routes.map((route) => route.id), ["tia-1"]);
  assert.equal(result.rejected, 1);
});
