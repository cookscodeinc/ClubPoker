# SPDX-FileCopyrightText: Copyright (c) 2026, Jared Cook
# SPDX-License-Identifier: GPL-3.0-or-later

"""Offline release safety regression tests. No Google or GitHub calls."""

import hashlib
import importlib.util
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    "chrome_store_release",
    Path(__file__).resolve().parents[1] / "scripts" / "chrome_store_release.py",
)
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)


class ReleaseTests(unittest.TestCase):
    def test_older_or_equal_versions(self):
        self.assertEqual(release.version_tuple("1.0"), release.version_tuple("1.0.0"))
        self.assertGreater(release.version_tuple("1.0.1"), release.version_tuple("1.0"))
        with self.assertRaises(ValueError):
            release.version_tuple("1.0-beta")

    def test_wrong_checksum(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "extension.zip"
            p.write_bytes(b"not a zip")
            with self.assertRaisesRegex(ValueError, "checksum"):
                release.verify_archive(p, "1.0.1", "0" * 64)

    def test_archive_rejects_secret_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "extension.zip"
            with zipfile.ZipFile(p, "w") as z:
                z.writestr(".env", "example")
            digest = hashlib.sha256(p.read_bytes()).hexdigest()
            with self.assertRaisesRegex(ValueError, "contents"):
                release.verify_archive(p, "1.0.1", digest)

    def test_confirmation_required(self):
        env = {
            "EXPECTED_VERSION": "1.0.1",
            "ARTIFACT_RUN": "123",
            "ARCHIVE_SHA256": "a" * 64,
            "EXPECTED_COMMIT": "b" * 40,
            "CONFIRMATION": "publish",
        }
        with (
            patch.dict(release.os.environ, env),
            self.assertRaisesRegex(ValueError, "approval"),
        ):
            release.inputs()

    def test_prepare_rejects_wrong_artifact_provenance_before_download(self):
        expected = ("1.0.1", "123", "a" * 64, "b" * 40)
        metadata = {
            "head_sha": "b" * 40,
            "head_branch": "main",
            "event": "workflow_dispatch",
            "conclusion": "success",
            "path": ".github/workflows/release-artifacts.yml",
            "head_repository": {"full_name": release.REPOSITORY},
        }
        for field, value in (
            ("head_sha", "c" * 40),
            ("head_branch", "develop"),
            ("event", "pull_request"),
            ("conclusion", "failure"),
            ("path", ".github/workflows/other.yml"),
            ("head_repository", {"full_name": "other/repo"}),
        ):
            with (
                self.subTest(field=field),
                patch.object(release, "inputs", return_value=expected),
                patch.object(
                    release, "gh_json", return_value={**metadata, field: value}
                ),
                patch.object(release.subprocess, "run") as download,
            ):
                with self.assertRaisesRegex(ValueError, "exact main commit"):
                    release.prepare()
                download.assert_not_called()

    def exercise_stage(self, status, upload=None, result=None):
        responses = [status]
        if upload is not None:
            responses.append(upload)
        if result is not None:
            responses.append(result)
        with (
            patch.object(
                release, "inputs", return_value=("1.0.1", "123", "a" * 64, "b" * 40)
            ),
            patch.object(release, "verify_archive", return_value=b"archive"),
            patch.dict(release.os.environ, {"STORE_TOKEN": "test-only"}),
            patch.object(release, "store_request", side_effect=responses) as request,
        ):
            try:
                release.stage()
                error = None
            except ValueError as exc:
                error = str(exc)
            return request.call_args_list, error

    def status(self):
        return {
            "publishedItemRevisionStatus": {
                "state": "PUBLISHED",
                "distributionChannels": [
                    {"crxVersion": "1.0", "deployPercentage": 100}
                ],
            }
        }

    def test_pending_submission_blocks_upload(self):
        status = self.status()
        status["submittedItemRevisionStatus"] = {"state": "PENDING_REVIEW"}
        calls, error = self.exercise_stage(status)
        self.assertEqual(len(calls), 1)
        self.assertIn("Existing submission", error)

    def test_warning_blocks_upload(self):
        status = self.status()
        status["warned"] = True
        calls, error = self.exercise_stage(status)
        self.assertEqual(len(calls), 1)
        self.assertIn("warning", error)

    def test_equal_version_blocks_upload(self):
        status = self.status()
        status["publishedItemRevisionStatus"]["distributionChannels"][0][
            "crxVersion"
        ] = "1.0.1"
        calls, error = self.exercise_stage(status)
        self.assertEqual(len(calls), 1)
        self.assertIn("newer", error)

    def test_async_or_wrong_version_never_submits(self):
        for upload in (
            {"uploadState": "IN_PROGRESS"},
            {"uploadState": "FAILED"},
            {"uploadState": "SUCCEEDED", "crxVersion": "1.0.2"},
        ):
            with self.subTest(upload=upload):
                calls, error = self.exercise_stage(self.status(), upload)
                self.assertEqual(len(calls), 2)
                self.assertIn("not confirmed", error)

    def test_stages_without_activating_or_skipping_review(self):
        calls, error = self.exercise_stage(
            self.status(),
            {"uploadState": "SUCCEEDED", "crxVersion": "1.0.1"},
            {"state": "PENDING_REVIEW"},
        )
        self.assertIsNone(error)
        self.assertEqual(len(calls), 3)
        self.assertEqual(calls[1].kwargs, {"media": True})
        self.assertEqual(calls[2].args[:2], ("POST", "publish"))
        self.assertEqual(
            json.loads(calls[2].args[3]),
            {
                "publishType": "STAGED_PUBLISH",
                "skipReview": False,
                "blockOnWarnings": True,
            },
        )

    def test_unexpected_publish_state_requires_inspection(self):
        calls, error = self.exercise_stage(
            self.status(),
            {"uploadState": "SUCCEEDED", "crxVersion": "1.0.1"},
            {"state": "PUBLISHED"},
        )
        self.assertEqual(len(calls), 3)
        self.assertIn("Unexpected submission", error)


if __name__ == "__main__":
    unittest.main()
