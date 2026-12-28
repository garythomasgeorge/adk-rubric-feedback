"""Parity, manifest security, and safety tests for the Milestone 3 Sheets/Apps Script layer."""

from __future__ import annotations

import csv
import json
import shutil
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SHEETS_DIR = REPO_ROOT / "sheets"
APPS_SCRIPT_DIR = SHEETS_DIR / "apps_script"


def test_apps_script_spec_is_in_sync() -> None:
    res = subprocess.run(
        ["python3", str(SHEETS_DIR / "sync_spec.py"), "--check"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0, res.stderr or res.stdout


def test_appsscript_manifest_uses_least_privilege_scopes() -> None:
    manifest = json.loads((APPS_SCRIPT_DIR / "appsscript.json").read_text(encoding="utf-8"))
    assert manifest["runtimeVersion"] == "V8"
    scopes = set(manifest["oauthScopes"])
    assert "https://www.googleapis.com/auth/spreadsheets.currentonly" in scopes
    assert "https://www.googleapis.com/auth/spreadsheets" not in scopes
    assert "https://www.googleapis.com/auth/drive" not in scopes
    services = {
        s["serviceId"]: s["version"] for s in manifest["dependencies"]["enabledAdvancedServices"]
    }
    assert services == {"classroom": "v1", "drive": "v3"}


def test_classroom_service_safety_invariants() -> None:
    src = (APPS_SCRIPT_DIR / "ClassroomService.gs").read_text(encoding="utf-8")
    assert 'updateMask: "draftGrade"' in src
    assert "assignedGrade" not in src
    assert ".return(" not in src


def test_sample_forms_export_csv_integrity() -> None:
    csv_path = SHEETS_DIR / "sample_forms_export.csv"
    with csv_path.open("r", encoding="utf-8", newline="") as fh:
        rows = list(csv.DictReader(fh))
    assert len(rows) == 5
    for row in rows:
        assert row["Student_Label"].strip()
        assert row["Answer"].strip()


def test_additional_sample_csv_fixtures_integrity() -> None:
    expected = {
        "history_industrial_rev.csv": 5,
        "ela_water_cer.csv": 5,
        "photosynthesis_esl_and_safety.csv": 4,
    }
    samples_dir = SHEETS_DIR / "samples"
    assert sorted(p.name for p in samples_dir.glob("*.csv")) == sorted(expected.keys())
    for filename, expected_count in expected.items():
        with (samples_dir / filename).open("r", encoding="utf-8", newline="") as fh:
            reader = csv.DictReader(fh)
            assert reader.fieldnames == ["Timestamp", "Student_Label", "Answer"]
            rows = list(reader)
        assert len(rows) == expected_count
        for row in rows:
            assert row["Timestamp"].strip()
            assert row["Student_Label"].strip()
            assert row["Answer"].strip()


def test_apps_script_node_unit_tests_pass() -> None:
    node_bin = shutil.which("node")
    assert node_bin is not None, "node is required to run Apps Script JS parity tests."
    res = subprocess.run(
        [node_bin, "--test", str(SHEETS_DIR / "tests" / "verifier.test.mjs")],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0, f"{res.stdout}\n{res.stderr}"
