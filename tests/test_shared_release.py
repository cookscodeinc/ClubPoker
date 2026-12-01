# SPDX-FileCopyrightText: Copyright (c) 2026, Jared W. Cook
# SPDX-License-Identifier: GPL-3.0-or-later
"""Offline shared package validation; never contact a store or registry."""

import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import release_plan as planner
import release_publish as publisher

VERSION = "1.0.1"
ADAPTER = {
    "kind": "wxt",
    "package": "clubpoker",
    "targets": ["chrome", "firefox", "sources"],
}


class SharedReleaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / "repo"
        self.root.mkdir()
        self.git("init", "-b", "main")
        self.git("config", "user.name", "Synthetic Test")
        self.git("config", "user.email", "test@example.invalid")
        self.write("release-policy.json", {"candidate_adapter": ADAPTER})
        self.write("package.json", {"name": "ClubPoker", "version": VERSION})
        self.write(
            "package-lock.json",
            {
                "name": "ClubPoker",
                "version": VERSION,
                "packages": {"": {"name": "ClubPoker", "version": VERSION}},
            },
        )
        self.write("manifest.json", {"version": VERSION})
        (self.root / "Makefile").write_text("check:\n\ttrue\n")
        self.commit()
        self.out = Path(self.temp.name) / "candidate"
        self.out.mkdir()
        for target in ADAPTER["targets"]:
            path = self.out / f"clubpoker-{VERSION}-{target}.zip"
            with zipfile.ZipFile(path, "w") as archive:
                if target == "sources":
                    archive.writestr("package.json", json.dumps({"version": VERSION}))
                else:
                    archive.writestr(
                        "manifest.json",
                        json.dumps(
                            {
                                "version": VERSION,
                                "manifest_version": 3,
                                "browser_specific_settings": {
                                    "gecko": {"id": "fixture@test.invalid"}
                                },
                            }
                        ),
                    )

    def git(self, *args):
        return subprocess.check_output(
            ["git", "-C", str(self.root), *args], text=True
        ).strip()

    def write(self, name, data):
        (self.root / name).write_text(json.dumps(data) + "\n")

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-m", "test: synthetic browser metadata")
        self.head = self.git("rev-parse", "HEAD")

    def test_exact_package_set(self):
        manifest = planner.seal_built_packages(self.root, self.head, VERSION, self.out)
        self.assertEqual(manifest["commit"], self.head)
        self.assertEqual(manifest["adapter"], ADAPTER)
        digest = publisher.sha256(self.out / "release.json")
        files = publisher.verify_candidate(
            self.out, self.head, VERSION, digest, ADAPTER
        )
        self.assertEqual(len(files), 5)
        self.assertFalse(self.git("status", "--porcelain"))
        self.assertFalse(self.git("tag", "--list"))

    def test_source_manifest_must_match(self):
        self.write("manifest.json", {"version": "1.0"})
        self.commit()
        with self.assertRaisesRegex(ValueError, "manifest.json:version"):
            planner.seal_built_packages(self.root, self.head, VERSION, self.out)

    def test_dirty_tracked_source_rejected(self):
        self.write("manifest.json", {"version": "1.0"})
        with self.assertRaisesRegex(ValueError, "Tracked files changed"):
            planner.seal_built_packages(self.root, self.head, VERSION, self.out)

    def test_extra_archive_rejected(self):
        (self.out / "unexpected.zip").write_bytes(b"unexpected")
        with self.assertRaisesRegex(ValueError, "Unexpected candidate"):
            planner.seal_built_packages(self.root, self.head, VERSION, self.out)

    def test_package_checksum_cannot_be_changed_after_approval(self):
        planner.seal_built_packages(self.root, self.head, VERSION, self.out)
        digest = publisher.sha256(self.out / "release.json")
        with zipfile.ZipFile(
            self.out / f"clubpoker-{VERSION}-sources.zip", "w"
        ) as archive:
            archive.writestr("package.json", json.dumps({"version": VERSION}))
            archive.writestr("other.txt", "changed")
        with self.assertRaisesRegex(ValueError, "manifest differs"):
            publisher.verify_candidate(self.out, self.head, VERSION, digest, ADAPTER)


if __name__ == "__main__":
    unittest.main()
