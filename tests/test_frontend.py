import io
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import zipfile
from unittest.mock import patch
from xml.sax.saxutils import escape

import requests
from streamlit.testing.v1 import AppTest

ROOT = Path(__file__).resolve().parents[1]


class PortalTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="triage-ui-test-")
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        cls.url = f"http://127.0.0.1:{port}"
        env = {**os.environ, "PORT": str(port), "TRIAGE_MODE": "demo",
               "TRIAGE_DB_PATH": str(Path(cls.temp.name) / "ui.sqlite")}
        cls.log = open(Path(cls.temp.name) / "server.log", "w", encoding="utf-8")
        cls.process = subprocess.Popen(["node", str(ROOT / "backend" / "server.js")],
                                       cwd=ROOT, env=env, stdout=cls.log, stderr=cls.log)
        try:
            for _ in range(100):
                if cls.process.poll() is not None:
                    raise RuntimeError("Test API exited before readiness")
                try:
                    if requests.get(f"{cls.url}/api/health", timeout=1).ok:
                        return
                except requests.ConnectionError:
                    pass
                time.sleep(0.1)
            raise RuntimeError("Test API did not become ready")
        except Exception:
            cls.process.terminate()
            cls.process.wait(timeout=10)
            cls.log.close()
            cls.temp.cleanup()
            raise

    @classmethod
    def tearDownClass(cls):
        cls.process.terminate()
        cls.process.wait(timeout=10)
        cls.log.close()
        cls.temp.cleanup()

    def button(self, app, label):
        return next(button for button in app.button if button.label == label)

    def visible_text(self, app):
        parts = []
        for kind in ("markdown", "caption", "info", "success", "warning", "error", "subheader", "title"):
            parts += [element.value for element in getattr(app, kind)]
        parts += [str(list(frame.value.columns)) + frame.value.to_string() for frame in app.dataframe]
        return "\n".join(parts)

    def assert_business_friendly(self, app, demand_id):
        text = self.visible_text(app)
        for term in ("LangGraph", "orchestrator", "Orchestrator", "SHA-256", "JSON", "HTTP", "SQLite",
                     "DEMO", "Offline simulation", "verbatim", "Engine", "PENDING_COMMITTEE", "REWORK_REQUIRED", demand_id):
            self.assertNotIn(term, text)

    def test_submit_report_committee_approval_and_portfolio(self):
        with patch.dict(os.environ, {"TRIAGE_API_URL": self.url}):
            app = AppTest.from_file(str(ROOT / "frontend" / "app.py"), default_timeout=20).run()
            self.assertFalse(app.exception)
            self.button(app, "+ New demand").click().run()
            self.assertFalse(app.exception)
            self.assertEqual(len([area for area in app.text_area if area.key and "-" in area.key]), 30)
            self.assertEqual(len(app.get("file_uploader")), 1)
            self.assertTrue(any(button.label == "Download assessment template (Word)" for button in app.get("download_button")))
            self.button(app, "Fill with sample content").click().run()
            self.assertFalse(app.exception)
            next(box for box in app.checkbox if box.label.startswith("I confirm")).check()
            self.button(app, "Submit demand").click().run()
            self.assertFalse(app.exception)
            for _ in range(30):
                rows = requests.get(f"{self.url}/api/demands", timeout=5).json()
                if rows and rows[0]["status"] == "PENDING_COMMITTEE":
                    break
                time.sleep(0.1)
            self.assertEqual(rows[0]["status"], "PENDING_COMMITTEE")
            app.run()
            self.assertFalse(app.exception)
            self.assertTrue(any(metric.value == "90%" for metric in app.metric))
            self.assertTrue(any("Ready for committee review" in item.value for item in app.success))
            self.assertIn(f"DMD-{rows[0]['id'][:8].upper()}", self.visible_text(app))
            self.assert_business_friendly(app, rows[0]["id"])
            next(box for box in app.selectbox if box.label == "View as").select("Committee Approver").run()
            next(field for field in app.text_input if field.label == "Your name").set_value("Human reviewer")
            next(area for area in app.text_area if area.label == "Comments").set_value("Reviewed all submitted evidence.")
            next(box for box in app.checkbox if box.label.startswith("I have reviewed")).check()
            self.button(app, "Submit decision").click().run()
            self.assertFalse(app.exception)
            approved = requests.get(f"{self.url}/api/approved", timeout=5).json()
            self.assertEqual(approved[0]["approver"], "Human reviewer")
            self.assertEqual(approved[0]["overall"], 90)
            next(radio for radio in app.radio if radio.label == "Menu").set_value("Approved portfolio").run()
            self.assertFalse(app.exception)
            portfolio = app.dataframe[0].value
            self.assertEqual(list(portfolio.columns), ["Reference", "Demand", "Manager", "Department", "Readiness",
                                                       "Approved by", "Approved on", "Comments"])
            self.assertEqual(portfolio.iloc[0]["Approved by"], "Human reviewer")
            self.assert_business_friendly(app, rows[0]["id"])

    def test_downloaded_word_template_routes_answers_to_matching_experts(self):
        catalog = requests.get(f"{self.url}/api/catalog", timeout=5).json()
        sys.path.insert(0, str(ROOT / "frontend"))
        try:
            from assessment_template import build_template_docx
        finally:
            sys.path.pop(0)
        answers = {
            "bia-1": "Service desk backlog is 420 tickets, baseline measured in September 2026.",
            "pia-5": "Records are retained for 7 years under the finance retention schedule, then deleted.",
            "tia-5": "RTO 4 hours, RPO 15 minutes, recovery tested quarterly.",
        }
        source = zipfile.ZipFile(io.BytesIO(build_template_docx(catalog)))
        xml = source.read("word/document.xml").decode()
        criteria = {qid: text for expert in catalog.values() for qid, _, text in expert["questions"]}
        for qid, answer in answers.items():
            guidance = escape(f"Guidance: {criteria[qid]}")
            self.assertIn(guidance, xml)
            xml = xml.replace(guidance, escape(answer))
        filled = io.BytesIO()
        with zipfile.ZipFile(filled, "w") as archive:
            for name in source.namelist():
                archive.writestr(name, xml if name == "word/document.xml" else source.read(name))
        response = requests.post(f"{self.url}/api/demands", data={"demand": json.dumps({
            "title": "Template demand", "manager": "Owner", "department": "Finance",
            "priority": "Medium", "description": "Uses the Word template.", "answers": {}
        })}, files=[("documents", ("filled-template.docx", filled.getvalue()))], timeout=10)
        self.assertEqual(response.status_code, 202, response.text)
        demand_id = response.json()["id"]
        for _ in range(30):
            demand = requests.get(f"{self.url}/api/demands/{demand_id}", timeout=5).json()
            if demand["report"]:
                break
            time.sleep(0.1)
        routes = {route["id"]: route for route in demand["report"]["extraction"]["routes"]}
        self.assertEqual(set(routes), set(answers))
        for qid, answer in answers.items():
            self.assertEqual(routes[qid]["excerpt"], answer)
            self.assertEqual(routes[qid]["expert"], qid.split("-")[0].upper())

    def test_rework_report_and_revision_navigation(self):
        response = requests.post(f"{self.url}/api/demands", json={
            "title": "Incomplete demand", "manager": "Demand owner", "department": "Services",
            "priority": "Low", "description": "Needs more evidence.", "answers": {}
        }, timeout=5)
        demand_id = response.json()["id"]
        for _ in range(30):
            demand = requests.get(f"{self.url}/api/demands/{demand_id}", timeout=5).json()
            if demand["status"] == "REWORK_REQUIRED":
                break
            time.sleep(0.1)
        with patch.dict(os.environ, {"TRIAGE_API_URL": self.url}):
            app = AppTest.from_file(str(ROOT / "frontend" / "app.py"), default_timeout=20).run()
            self.assertFalse(app.exception)
            self.assertTrue(any("Rework needed" in error.value and "below the 80% threshold" in error.value for error in app.error))
            self.assertEqual(len(demand["report"]["gaps"]), 30)
            self.assert_business_friendly(app, demand_id)
            self.button(app, "Create revised demand").click().run()
            self.assertFalse(app.exception)
            self.assertEqual(next(field for field in app.text_input if field.label == "Demand title").value, "Incomplete demand")
            self.assertIn(f"DMD-{demand_id[:8].upper()}", next(area for area in app.text_area if area.label == "Demand description").value)


if __name__ == "__main__":
    unittest.main()
