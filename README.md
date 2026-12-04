# Demand Triage

A runnable local application with a Signify-inspired, ServiceNow-style Streamlit
portal, a Node.js **LangGraph** agent workflow and SQLite persistence.

## Requirements and quick start (Windows PowerShell)

- Node.js >= 22.13 (uses built-in `node:sqlite`), Python 3.11+.
- Run these commands from the project directory:

```powershell
npm install
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\start.ps1
```

Open http://localhost:8501. The API binds to http://127.0.0.1:3001.
Stop with Ctrl+C; the launcher stops only the API process it started.
If script execution is restricted, use two terminals instead:

```powershell
# Terminal 1
npm start
# Terminal 2
.\.venv\Scripts\python.exe -m streamlit run frontend\app.py --server.address 127.0.0.1
```

The default is **offline demo** mode: no API key or external AI calls. The UI no
longer labels this mode; administrators can confirm it via `GET /api/health`.
Sample content is fictional. Demo scores measure answer length/completeness only,
not meaning, privacy compliance or genuine readiness; each expert summary says the
review is based on completeness.
Blank answers score 0; 1-79 characters score 3; 80-179 score 6; 180+ score 9.
Use live mode for LLM assessments, and always have qualified humans verify results.

## User interface

The portal uses business language for Demand Managers and executives: demand
references (`DMD-XXXXXXXX`), plain status names (In assessment, Awaiting committee,
Rework needed, Approved, Rejected, Assessment incomplete), Business/Privacy/
Technology readiness, a prioritised action table and a printable HTML assessment
summary. Technical details (engines, file hashes, raw errors, internal IDs) are
not shown; Streamlit's developer toolbar is hidden (`.streamlit/config.toml`).
The **View as** selector switches between Demand Manager and Committee Approver
for this local demo; it is not authentication.

## Live Azure AI Foundry agents

GitHub Models was requested originally, but [GitHub documents its retirement on
July 30, 2026](https://docs.github.com/en/github-models). This application uses the
agreed Azure AI Foundry replacement with an OpenAI-compatible chat completions
endpoint, API-key authentication and JSON-object output. Use a deployment that
supports JSON mode. No provider SDK or Copilot subscription is required.

Set environment variables in the terminal launching the app:

```powershell
$env:TRIAGE_MODE = "live"
$env:AZURE_AI_ENDPOINT = "https://YOUR-RESOURCE.openai.azure.com/openai/v1/chat/completions"
$env:AZURE_AI_MODEL = "YOUR-DEPLOYMENT-NAME"
# Set AZURE_AI_API_KEY securely in your environment; never commit it.
.\start.ps1
```

The API also loads an optional local `.env` file; see `.env.example`.
The Streamlit process uses `TRIAGE_API_URL` from its environment, not `.env`.
For custom ports, set `PORT` and `TRIAGE_API_URL` in the launching environment.
`AZURE_AI_ENDPOINT` must be the full HTTPS chat completions URL for your resource.
Provider calls send the demand context and specialist answers to that configured
Azure service. Do not submit secrets or unnecessary personal data.

Live mode never falls back to demo scoring. Missing configuration fails startup.
Timeouts, invalid JSON, missing/duplicate questions or unsupported evidence
produce a persisted FAILED assessment, visible in the UI with a retry action.
Per-demand concurrency is three expert calls; demands queue serially to limit
provider pressure. A queued demand displays ASSESSING. Provider quota failures
are surfaced rather than silently retried.

## Workflow

1. Demand manager submits intake and evidence for **30 questions**: 10 BIA
   (business), 10 PIA (privacy), 10 TIA (technology). Evidence can be uploaded
   as documents, entered manually, or both.
2. The orchestrator extracts shared context and document evidence, then routes
   each question's evidence only to its matching expert. LangGraph fans out to the
   three specialist nodes, then joins only after all experts finish. Runtime-loaded
   instructions live in `agents/*/SKILL.md`.
   Before fan-out, `orchestrator_similarity` compares the demand's title,
   description, manual answers and document text with every **committee-approved**
   demand in SQLite (offline word-frequency cosine similarity). If the best match
   is **at least 0.9**, each expert also receives its own prior scores, evidence
   and rationale from that demand as a reference. Experts still score all ten
   current answers, concentrating on what changed, and may override the reference;
   evidence must still quote the current answers. The match is shown in the report
   and logged as a `SIMILAR_APPROVED_DEMAND_REFERENCED` audit event. Demo mode
   records the match but its completeness scoring does not use the reference.
3. Each expert returns exactly ten integer scores (0-10), verbatim evidence,
   rationale and recommendations. Nonzero scores without a matching quote from
   that question's answer are rejected. Quotes ensure attribution, not truth.
4. Each specialist percentage is its sum out of 100. Overall percentage is
   **total points / 300 * 100**. The gate uses the unrounded total:
   **240/300 or more** goes to `PENDING_COMMITTEE`, otherwise `REWORK_REQUIRED`.
   A high overall can offset one specialist below 80%, by design.
5. Rework reports identify questions below 8/10 and concrete next inputs. Managers
   may create a revised demand; the original record and audit remain intact.
6. Only a human using the Committee Approver view can approve/reject an eligible
   demand. Name, rationale and explicit UI confirmation are required.
7. Approved records are atomically copied to `approved_demands` with scores,
   report, owner, department, approver, comments and decision timestamp.
   Rejected and rework records never enter that table. Decisions are final.

## Document upload and evidence routing

On **New demand**, upload up to 5 PDF, DOCX, TXT or MD files (10 MB each). PDFs
must contain selectable text; scanned image-only PDFs need OCR first. Password
protected, corrupt, mismatched or non-UTF-8 text files are rejected before a
demand is created. Up to 200,000 extracted characters per document are stored
in `demand_documents` with name, size and SHA-256. Original binaries are not kept.

Routing flow: `orchestrator_intake -> orchestrator_extract -> orchestrator_similarity -> BIA | PIA | TIA -> orchestrator_report`.

- **Demo mode:** an offline router. Documents with recognised headings are split
  by heading. Use **Download assessment template (Word)** in the UI, or headings
  such as `BIA-1 Business problem`, `PIA-6: ...`, `TIA Q5 ...`, or an exact question
  title such as `Privacy risks: ...`. Text up to the next recognised heading is
  routed. Lines beginning `Guidance:` directly below template headings are ignored.
  Free-form documents without headings are routed sentence by sentence using a
  BIA/PIA/TIA keyword vocabulary; one sentence can serve several questions (for
  example, MFA evidence goes to PIA-6 and TIA-3). Keyword routing is heuristic.
- **Live mode:** the Azure orchestrator semantically maps unstructured passages
  to question IDs (first 120,000 characters across uploads). Any excerpt that is
  not a verbatim quote from the named document is discarded and counted.

Manual answers and every verified document excerpt for the same question are
combined. Each expert receives only its own ten questions. The **Document
evidence** report tab shows the files, questions covered per area and exact excerpts.
Retries reuse the stored text. Revised demands copy manual answers; re-upload
corrected documents.

## Local database and API

`data/triage.sqlite` is created automatically. Override with `TRIAGE_DB_PATH`.
Tables: `demands`, `demand_documents`, `decisions`, `approved_demands`, `audit_events`.
All demands, reports, decisions and audit events survive process restarts.
Interrupted work is marked FAILED at startup and can be retried in its original
mode. Run **one API process per database**; startup recovery assumes this.
Back up the database safely with SQLite backup tooling (including WAL state).
Do not delete the database unless you intend to remove the records.

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/health`, `/api/catalog` | Mode and assessment rubric |
| GET/POST | `/api/demands` | Register / submit JSON, or multipart `demand` JSON + `documents` files (202, asynchronous) |
| GET | `/api/demands/:id` | Full report, decision and audit |
| POST | `/api/demands/:id/retry` | Retry failed assessment |
| POST | `/api/demands/:id/decision` | Human decision; `X-Demo-Role: committee` |
| GET | `/api/approved` | Approved portfolio |

## Validation

```powershell
npm test
npm run check
.\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py"
```

Tests cover the real graph, 30-score shape, exact gate boundaries, evidence
validation, real PDF/DOCX/Markdown extraction, per-expert document routing,
rejection of unverifiable LLM excerpts, multipart upload limits, no partial-result fallback, database restart recovery, HTTP workflow,
human approval/rejection guards and atomic persistence. Streamlit AppTest uses a
local temporary API and database to exercise submission and committee approval.

## Scope and production readiness

This is a **local demo**, not a production security boundary. The role switcher
and role header are intentionally not authentication. Both services bind to
loopback; do not expose them on a network. Before production add organizational
SSO/RBAC, identity-bound audit, authorization on all routes, CSRF/session controls,
TLS, encryption at rest, data retention and privacy review, durable job workers,
rate limits, malware scanning and parser sandboxing for uploads, and a deployment-specific threat/compliance review.
The design is inspired by the requested visual style, not an official product
or an exact reproduction of proprietary UI assets. No external fonts or images
are required for operation.
