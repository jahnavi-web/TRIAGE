import json
import os
from datetime import datetime
from html import escape
from urllib.parse import urlparse

import pandas as pd
import requests
import streamlit as st

from assessment_template import build_template_docx

st.set_page_config(page_title="Signify | Demand Triage", page_icon="💡", layout="wide")
API = os.environ.get("TRIAGE_API_URL", "http://127.0.0.1:3001").rstrip("/")
if urlparse(API).hostname not in ("127.0.0.1", "localhost", "::1"):
    st.error("This application is not configured correctly. Please contact the service desk.")
    st.stop()

st.markdown("""
<style>
.stApp { background: #f3f5f8; color: #172936; font-family: Inter, sans-serif; }
[data-testid="stSidebar"] { background: #102b2d; }
[data-testid="stSidebar"] * { color: #edf5f2; }
[data-testid="stSidebar"] [data-baseweb="select"] * { color: #172936; }
.block-container { padding-top: 2rem; max-width: 1500px; }
.brand { color: #93ce43; font-size: 2.4rem; font-weight: 800; letter-spacing: -2px; }
.eyebrow { color: #5b7876; text-transform: uppercase; font-size: .73rem; letter-spacing: 2px; font-weight: 700; }
.hero { background: linear-gradient(110deg,#133b3d,#215d53); color:white; border-radius:16px;
padding:30px 34px; margin:16px 0 24px; }
.hero h1 { color:white; font-size:2rem; margin:0 0 8px; }
.hero p { color:#d5e8e1; margin:0; max-width:850px; }
.pill { display:inline-block; padding:5px 12px; border-radius:20px; background:#e9f4d8;
color:#315b14; font-size:.8rem; font-weight:600; }
.badge { display:inline-block; padding:3px 12px; border-radius:20px; font-size:.8rem; font-weight:700; }
.meta { color:#5b7876; font-size:.9rem; }
[data-testid="stMetric"] { background:white; padding:18px 22px; border:1px solid #e1e7eb; border-radius:12px; }
.stButton>button[kind="primary"], .stFormSubmitButton>button[kind="primary"] {
background:#367f39; border:0; color:white; }
h2,h3 { letter-spacing:-.4px; }
[data-testid="stDataFrame"] { border-radius:12px; overflow:hidden; }
</style>
""", unsafe_allow_html=True)

STATUS = {
    "ASSESSING": ("In assessment", "#e3eefb", "#1d4f91"),
    "PENDING_COMMITTEE": ("Awaiting committee", "#fff4d6", "#7a5300"),
    "REWORK_REQUIRED": ("Rework needed", "#fde8e4", "#9b2c1b"),
    "APPROVED": ("Approved", "#e9f4d8", "#315b14"),
    "REJECTED": ("Rejected", "#eceff1", "#37474f"),
    "FAILED": ("Assessment incomplete", "#fde8e4", "#9b2c1b"),
}
AREA = {"BIA": "Business", "PIA": "Privacy", "TIA": "Technology"}
EVENTS = {
    "DEMAND_SUBMITTED": "Demand submitted",
    "COMMITTEE_GATE_PASSED": "Ready for committee review",
    "REWORK_REQUESTED": "Returned for rework",
    "ASSESSMENT_FAILED": "Assessment could not be completed",
    "ASSESSMENT_RETRIED": "Assessment restarted",
    "ASSESSMENT_INTERRUPTED": "Assessment interrupted",
    "COMMITTEE_APPROVED": "Approved by committee",
    "COMMITTEE_REJECTED": "Rejected by committee",
}


def api(method, path, body=None, files=None):
    headers = {"X-Demo-Role": st.session_state.get("role", "manager")}
    try:
        if files:
            response = requests.request(method, f"{API}/api/{path}", data={"demand": json.dumps(body)},
                                        files=files, headers=headers, timeout=120)
        else:
            response = requests.request(method, f"{API}/api/{path}", json=body, headers=headers, timeout=15)
        payload = response.json()
    except (requests.RequestException, ValueError):
        st.error("The demand service is currently unavailable. Please try again in a few minutes.")
        st.stop()
    if not response.ok:
        message = payload.get("error", "")
        if response.status_code == 413:
            st.error("One of the files is too large. Each document must be 10 MB or smaller.")
        elif response.status_code == 400 and message not in ("Invalid input", "Malformed JSON"):
            st.error(message)
        elif response.status_code == 400:
            st.error("Some information is missing or too long. Please review the form and try again.")
        elif response.status_code == 409:
            st.error("This demand has already been updated. Please refresh the page.")
        else:
            st.error("Something went wrong. Please try again, or contact the service desk if this continues.")
        st.stop()
    return payload


def navigate(page):
    st.session_state["next_page"] = page
    st.rerun()


def ref(demand_id):
    return f"DMD-{demand_id[:8].upper()}"


def pct(value):
    return "—" if value is None else f"{value:.0f}%" if float(value).is_integer() else f"{value:.1f}%"


def when(value, with_time=True):
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone()
        return moment.strftime("%d %b %Y, %H:%M" if with_time else "%d %b %Y")
    except (AttributeError, ValueError):
        return value


def badge(status):
    label, background, color = STATUS.get(status, (status, "#eceff1", "#37474f"))
    return f'<span class="badge" style="background:{background};color:{color}">{escape(label)}</span>'


def event_label(event):
    if event.startswith("DOCUMENTS_UPLOADED"):
        count = "".join(ch for ch in event if ch.isdigit()) or "Supporting"
        return f"{count} document(s) attached"
    return EVENTS.get(event, event.replace("_", " ").capitalize())


catalog = api("GET", "catalog")
QUESTION = {qid: title for expert in catalog.values() for qid, title, _ in expert["questions"]}
if "next_page" in st.session_state:
    st.session_state["nav"] = st.session_state.pop("next_page")
with st.sidebar:
    st.markdown('<div class="brand">signify</div>', unsafe_allow_html=True)
    st.caption("DEMAND MANAGEMENT")
    st.divider()
    page = st.radio("Menu", ["Home", "New demand", "Demand register", "Committee queue", "Approved portfolio"], key="nav")
    st.divider()
    label = st.selectbox("View as", ["Demand Manager", "Committee Approver"])
    st.session_state["role"] = "committee" if label == "Committee Approver" else "manager"

demands = api("GET", "demands")
st.markdown('<div class="eyebrow">Enterprise services / Demand management</div>', unsafe_allow_html=True)


def sample_answers():
    for expert in catalog.values():
        for qid, title, criteria in expert["questions"]:
            st.session_state[qid] = (
                f"Sample response for {title}: {criteria} "
                "Accountable owner: Alex Morgan, Platform Services. Review date: 2026-12-01. "
                "Target: complete validation by 2027-01-31 with monthly control reviews. "
                "Supporting evidence: REVIEW-001, reviewed by the responsible specialist. "
                "This is fictional sample content."
            )
    st.session_state["title"] = "Connected workplace service improvement"
    st.session_state["manager"] = "Alex Morgan"
    st.session_state["department"] = "Digital operations"
    st.session_state["description"] = "Sample demand: improve service intake and measure delivery outcomes through an owned, reviewed workflow."


def report_html(demand):
    report = demand["report"]
    rows = "".join(f"<tr><td>{AREA[k]} ({k})</td><td>{report['experts'][k]['score']}%</td></tr>" for k in catalog)
    actions = "".join(
        f"<li><b>{AREA[g['expert']]} – {escape(QUESTION[g['id']])}</b> ({g['score']}/10): {escape(g['recommendation'])}</li>"
        for g in report["gaps"]) or "<li>No improvement actions identified.</li>"
    verdict = ("Ready for committee review (meets the 80% readiness threshold)." if report["eligible"]
               else "Rework needed (below the 80% readiness threshold).")
    decision = demand.get("decision")
    decided = (f"<h2>Committee decision</h2><p><b>{escape(decision['decision'].capitalize())}</b> by "
               f"{escape(decision['approver'])} on {escape(when(decision['decided_at']))}</p><p>{escape(decision['comments'])}</p>"
               if decision else "")
    return f"""<!doctype html><html><head><meta charset="utf-8"><title>{escape(demand['title'])}</title>
<style>body{{font-family:Segoe UI,Arial,sans-serif;max-width:860px;margin:40px auto;color:#172936}}
h1{{color:#215d53}}table{{border-collapse:collapse}}td{{border:1px solid #dde3e7;padding:6px 14px}}</style></head><body>
<p>Signify · Demand assessment summary</p><h1>{escape(demand['title'])}</h1>
<p>Reference {ref(demand['id'])} · {escape(demand['manager'])} · {escape(demand['department'])} ·
{escape(demand['priority'])} priority · Submitted {escape(when(demand['created_at'], False))}</p>
<h2>Readiness: {pct(report['overall'])}</h2><p>{verdict}</p><table>{rows}</table>
<h2>Recommended actions</h2><ul>{actions}</ul>{decided}
<p style="color:#5b7876;font-size:12px">Scores are advisory and support, but do not replace, committee judgement.</p>
</body></html>"""


def register(rows, key):
    if not rows:
        st.info("There are no demands to show here yet.")
        return
    frame = pd.DataFrame([{
        "Reference": ref(row["id"]), "Demand": row["title"], "Manager": row["manager"],
        "Department": row["department"], "Priority": row["priority"],
        "Status": STATUS.get(row["status"], (row["status"],))[0],
        "Readiness": pct(row["overall"]), "Submitted": when(row["created_at"], False),
    } for row in rows])
    st.dataframe(frame, hide_index=True, width="stretch")
    titles = {row["id"]: f"{ref(row['id'])} · {row['title']}" for row in rows}
    selected = st.selectbox("View demand details", list(titles), format_func=titles.get, key=key)
    detail(selected)


def evidence_view(demand, extraction):
    documents = demand.get("documents") or []
    if not documents:
        st.info("No documents were attached. The assessment is based on the answers entered in the form.")
        return
    st.markdown("**Attached documents:** " + ", ".join(doc["name"] for doc in documents))
    if not extraction:
        return
    if extraction.get("truncated"):
        st.warning("Part of a very large document was not reviewed. Consider splitting it into smaller files.")
    routes = extraction["routes"]
    if not routes:
        st.warning("We couldn't find business, privacy or technology information in the attached documents. "
                   "Try the assessment template, or answer the questions directly in the form.")
        return
    columns = st.columns(3)
    for column, kind in zip(columns, catalog):
        covered = len({route["id"] for route in routes if route["expert"] == kind})
        column.metric(f"{AREA[kind]} questions covered", f"{covered} of 10")
    for kind in catalog:
        found = [route for route in routes if route["expert"] == kind]
        with st.expander(f"{AREA[kind]} information found ({len(found)})"):
            for route in found:
                st.markdown(f"**{QUESTION[route['id']]}** · _{route['document']}_")
                st.write(route["excerpt"][:1500])


def history(demand):
    st.dataframe(pd.DataFrame([{
        "When": when(item["created_at"]), "Activity": event_label(item["event"]),
        "By": "Assessment service" if item["actor"] == "Triage orchestrator" else item["actor"],
    } for item in demand["audit"]]), hide_index=True, width="stretch")


def detail(demand_id):
    demand = api("GET", f"demands/{demand_id}")
    st.subheader(demand["title"])
    st.markdown(
        f'{badge(demand["status"])} <span class="meta">&nbsp; {ref(demand["id"])} · {escape(demand["manager"])} · '
        f'{escape(demand["department"])} · {escape(demand["priority"])} priority · '
        f'Submitted {escape(when(demand["created_at"], False))}</span>', unsafe_allow_html=True)
    st.write(demand["payload"]["description"])
    if demand["status"] == "ASSESSING":
        st.info("Your demand is being reviewed by the Business, Privacy and Technology experts. This usually takes less than a minute.")
        st.button("Check progress", key=f"refresh-{demand_id}")
    if demand["status"] == "FAILED":
        st.warning("The assessment couldn't be completed. Please try again. If this continues, contact the service desk.")
        if st.button("Try again", key=f"retry-{demand_id}"):
            api("POST", f"demands/{demand_id}/retry")
            st.rerun()
    report = demand.get("report")
    if report:
        columns = st.columns(4)
        columns[0].metric("Overall readiness", pct(report["overall"]))
        for column, kind in zip(columns[1:], catalog):
            column.metric(f"{AREA[kind]} ({kind})", f"{report['experts'][kind]['score']}%")
        if report["eligible"]:
            st.success("Ready for committee review: the readiness score meets the 80% threshold. The committee makes the final decision.")
        else:
            st.error(f"Rework needed: the readiness score is {pct(report['overall'])}, below the 80% threshold. "
                     "Address the recommended actions below and resubmit.")
        match = (report.get("similarity") or {}).get("match")
        if match:
            st.info(f"This demand is {match['similarity']:.0%} similar to the approved demand "
                    f"\"{match['title']}\". The experts used that assessment as a reference and "
                    "scored this demand's current evidence.")
        tabs = st.tabs(["Summary & actions", "Document evidence", "Business (BIA)", "Privacy (PIA)", "Technology (TIA)", "History"])
        with tabs[0]:
            if not report["gaps"]:
                st.success("No improvement actions identified.")
            else:
                columns = st.columns(3)
                for column, kind in zip(columns, catalog):
                    open_items = sum(gap["expert"] == kind for gap in report["gaps"])
                    column.metric(f"{AREA[kind]} topics needing attention", f"{open_items} of 10")
                st.dataframe(pd.DataFrame([{
                    "Area": AREA[gap["expert"]], "Topic": QUESTION[gap["id"]], "Score": f"{gap['score']}/10",
                    "Recommended action": gap["recommendation"],
                } for gap in sorted(report["gaps"], key=lambda gap: gap["score"])]),
                    hide_index=True, width="stretch",
                    column_config={"Recommended action": st.column_config.TextColumn(width="large")})
        with tabs[1]:
            evidence_view(demand, report.get("extraction"))
        for tab, kind in zip(tabs[2:5], catalog):
            with tab:
                st.write(report["experts"][kind]["summary"])
                for question in report["experts"][kind]["questions"]:
                    with st.expander(f"{QUESTION[question['id']]} — {question['score']}/10"):
                        st.markdown("**Information provided**")
                        st.write(question["evidence"] or "No information provided.")
                        st.markdown("**Expert view**")
                        st.write(question["rationale"])
                        st.markdown("**What to add or improve**")
                        st.write(question["recommendation"])
        with tabs[5]:
            history(demand)
        st.download_button("Download assessment summary", report_html(demand),
                           file_name=f"{ref(demand_id)}-assessment.html", mime="text/html")
    else:
        if demand.get("documents"):
            with st.expander("Attached documents"):
                evidence_view(demand, None)
        with st.expander("History"):
            history(demand)
    if demand["decision"]:
        decision = demand["decision"]
        st.info(f"{decision['decision'].capitalize()}d by {decision['approver']} on {when(decision['decided_at'])}")
        st.write(decision["comments"])
    if demand["status"] == "PENDING_COMMITTEE":
        if st.session_state["role"] != "committee":
            st.info("This demand is awaiting a committee decision.")
        else:
            with st.form(f"decision-{demand_id}"):
                st.subheader("Committee decision")
                approver = st.text_input("Your name", max_chars=120)
                decision = st.radio("Decision", ["Approve", "Reject"], horizontal=True)
                comments = st.text_area("Comments", max_chars=4000)
                confirmed = st.checkbox("I have reviewed this demand and understand that this decision is final.")
                if st.form_submit_button("Submit decision", type="primary"):
                    if not approver.strip() or not comments.strip() or not confirmed:
                        st.error("Please enter your name and comments, and confirm your review.")
                    else:
                        api("POST", f"demands/{demand_id}/decision", {
                            "approver": approver, "decision": decision.lower(), "comments": comments
                        })
                        st.rerun()
    if demand["status"] in ("REWORK_REQUIRED", "REJECTED") and st.session_state["role"] == "manager":
        if demand.get("documents"):
            st.caption("Your typed answers will be copied. Please attach any updated documents again.")
        if st.button("Create revised demand", key=f"revise-{demand_id}"):
            for field in ("title", "manager", "department", "description", "priority"):
                st.session_state[field] = demand["payload"][field]
            st.session_state.update(demand["payload"]["answers"])
            st.session_state["description"] += f"\n\nRevision of demand {ref(demand_id)}."
            navigate("New demand")


if page == "Home":
    st.markdown("""<div class="hero"><span class="pill">DEMAND INTELLIGENCE</span>
    <h1>Better decisions. Brighter outcomes.</h1>
    <p>One workspace to capture ideas, assess business, privacy and technology readiness,
    and bring the right demands to your committee.</p></div>""", unsafe_allow_html=True)
    assessed = [d["overall"] for d in demands if d["overall"] is not None]
    columns = st.columns(5)
    columns[0].metric("Total demands", len(demands))
    columns[1].metric("Awaiting committee", sum(d["status"] == "PENDING_COMMITTEE" for d in demands))
    columns[2].metric("Rework needed", sum(d["status"] == "REWORK_REQUIRED" for d in demands))
    columns[3].metric("Approved", sum(d["status"] == "APPROVED" for d in demands))
    columns[4].metric("Average readiness", pct(sum(assessed) / len(assessed)) if assessed else "—")
    st.write("")
    left, right = st.columns([3, 2])
    with left:
        st.subheader("Turn your next idea into impact")
        st.write("Submit a demand with supporting documents. Business, privacy and technology experts review it against 10 questions each.")
        if st.button("+ New demand", type="primary"):
            navigate("New demand")
    with right:
        st.subheader("Your path to approval")
        st.write("1 Submit  ·  2 Expert review  ·  3 Readiness check (80%)  ·  4 Committee decision")
    st.divider()
    st.subheader("Demand register")
    register(demands, "home-demand")
elif page == "New demand":
    st.title("New demand")
    st.write("Describe your demand and attach supporting documents. You can also answer the assessment questions directly.")
    if st.session_state["role"] != "manager":
        st.info("Only Demand Managers can submit new demands. Switch your view in the menu.")
        st.stop()
    left, right = st.columns(2)
    if left.button("Fill with sample content"):
        sample_answers()
        st.rerun()
    right.download_button("Download assessment template (Word)", build_template_docx(catalog),
                          file_name="demand-assessment-template.docx",
                          mime="application/vnd.openxmlformats-officedocument.wordprocessingml.document")
    st.session_state.setdefault("priority", "Medium")
    with st.form("new-demand"):
        left, right = st.columns(2)
        title = left.text_input("Demand title", key="title", max_chars=160)
        manager = right.text_input("Demand manager", key="manager", max_chars=120)
        department = left.text_input("Department", key="department", max_chars=100)
        priority = right.selectbox("Priority", ["Low", "Medium", "High", "Critical"], key="priority")
        description = st.text_area("Demand description", key="description", max_chars=12000)
        st.subheader("Supporting documents")
        uploads = st.file_uploader(
            "Attach documents with business, privacy and technology information",
            type=["pdf", "docx", "txt", "md"], accept_multiple_files=True,
            help="Up to 5 files (PDF, Word or text), 10 MB each.")
        st.caption("Tip: the assessment template gives the most accurate results. Scanned documents must contain selectable text.")
        answers = {}
        st.subheader("Assessment questions (optional when documents are attached)")
        st.caption("Anything you type here is combined with information from your documents.")
        tabs = st.tabs([f"{AREA[kind]} ({kind})" for kind in catalog])
        for tab, (kind, expert) in zip(tabs, catalog.items()):
            with tab:
                st.markdown(f"**{expert['name']}**")
                for number, (qid, label, criteria) in enumerate(expert["questions"], start=1):
                    answers[qid] = st.text_area(f"{number}. {label}", help=criteria, key=qid, max_chars=6000)
        consent = st.checkbox("I confirm this information can be used for the assessment and contains no passwords or unnecessary personal data.")
        submitted = st.form_submit_button("Submit demand", type="primary")
    if submitted:
        if not all(value.strip() for value in [title, manager, department, description]) or not consent:
            st.error("Please complete the title, manager, department and description, and tick the confirmation box.")
        elif len(uploads or []) > 5:
            st.error("Please attach no more than 5 documents.")
        else:
            files = [("documents", (upload.name, upload.getvalue(), upload.type or "application/octet-stream"))
                     for upload in uploads or []]
            with st.spinner("Submitting your demand..."):
                result = api("POST", "demands", {"title": title, "manager": manager, "department": department,
                             "priority": priority, "description": description, "answers": answers}, files=files)
            st.session_state["last_submitted"] = result["id"]
            navigate("Demand register")
elif page == "Demand register":
    st.title("Demand register")
    labels = {"All": "All"} | {key: value[0] for key, value in STATUS.items()}
    status = st.selectbox("Status", list(labels), format_func=labels.get)
    search = st.text_input("Search by title, manager or department")
    rows = [d for d in demands if (status == "All" or d["status"] == status)
            and search.lower() in f"{d['title']} {d['manager']} {d['department']}".lower()]
    register(rows, "register-demand")
elif page == "Committee queue":
    st.title("Committee queue")
    st.write("Demands that meet the 80% readiness threshold and are awaiting a committee decision.")
    register([d for d in demands if d["status"] == "PENDING_COMMITTEE"], "committee-demand")
elif page == "Approved portfolio":
    st.title("Approved portfolio")
    st.caption("Demands approved by the committee.")
    approved = api("GET", "approved")
    if approved:
        frame = pd.DataFrame([{
            "Reference": ref(row["demand_id"]), "Demand": row["title"], "Manager": row["manager"],
            "Department": row["department"], "Readiness": pct(row["overall"]), "Approved by": row["approver"],
            "Approved on": when(row["approved_at"], False), "Comments": row["comments"],
        } for row in approved])
        st.dataframe(frame, hide_index=True, width="stretch")
        st.download_button("Export to Excel (CSV)", frame.to_csv(index=False),
                           file_name="approved-portfolio.csv", mime="text/csv")
        register([d for d in demands if d["status"] == "APPROVED"], "approved-demand")
    else:
        st.info("No demands have been approved yet.")

st.divider()
st.caption("Concept prototype. Readiness scores are advisory and support, but do not replace, committee judgement.")
