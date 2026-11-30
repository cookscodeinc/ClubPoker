# SPDX-FileCopyrightText: Copyright (c) 2026, Jared Cook
# SPDX-License-Identifier: GPL-3.0-or-later

"""Validate a reviewed Chrome archive and submit it for staged store review."""

import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path, PurePosixPath

REPOSITORY = "cookscodeinc/ClubPoker"
ITEM = "bnnhlonpnkdahlgdihflafccalglcgej"
PUBLISHER = "71661c36-0d90-4b95-a26f-b3161ce0101b"
NAME = f"publishers/{PUBLISHER}/items/{ITEM}"
API = "https://chromewebstore.googleapis.com"
PRIVACY = "https://cookscodeinc.github.io/ClubPoker/privacy/"
ARCHIVE_DIR = (
    Path(os.environ.get("RUNNER_TEMP", tempfile.gettempdir()))
    / "clubpoker-approved-chrome"
)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never forward an authorization header to a redirect."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def require(condition, message):
    if not condition:
        raise ValueError(message)


def inputs():
    version = os.environ["EXPECTED_VERSION"]
    run = os.environ["ARTIFACT_RUN"]
    checksum = os.environ["ARCHIVE_SHA256"]
    commit = os.environ["EXPECTED_COMMIT"]
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version), "Invalid version")
    require(re.fullmatch(r"[0-9]+", run), "Invalid artifact run ID")
    require(re.fullmatch(r"[0-9a-f]{64}", checksum), "Invalid archive checksum")
    require(re.fullmatch(r"[0-9a-f]{40}", commit), "Invalid commit")
    require(
        os.environ["CONFIRMATION"] == "STAGE FOR REVIEW",
        "Explicit staging approval required",
    )
    return version, run, checksum, commit


def gh_json(path):
    return json.loads(subprocess.check_output(["gh", "api", path], text=True))


def archive_path(version):
    return ARCHIVE_DIR / f"clubpoker-{version}-chrome.zip"


def verify_archive(path, version, checksum):
    data = path.read_bytes()
    require(hashlib.sha256(data).hexdigest() == checksum, "Archive checksum mismatch")
    with zipfile.ZipFile(path) as archive:
        require(archive.testzip() is None, "Corrupt archive")
        names = archive.namelist()
        require(len(names) == len(set(names)), "Duplicate archive paths")
        for name in names:
            parts = PurePosixPath(name).parts
            require(
                not name.startswith("/")
                and "\\" not in name
                and ".." not in parts
                and not any(
                    x in {".git", ".venv", "node_modules"} or x.startswith(".env")
                    for x in parts
                )
                and not name.lower().endswith((".pem", ".key", ".p12", ".pfx")),
                "Unexpected archive contents",
            )
        manifest = json.loads(archive.read("manifest.json"))
        require(
            manifest["version"] == version and manifest["manifest_version"] == 3,
            "Manifest mismatch",
        )
        key = base64.b64decode(manifest["key"], validate=True)
        identity = (
            hashlib.sha256(key)
            .hexdigest()[:32]
            .translate(str.maketrans("0123456789abcdef", "abcdefghijklmnop"))
        )
        require(identity == ITEM, "Extension identity mismatch")
        require("browser_specific_settings" not in manifest, "Not a Chrome archive")
    return data


def prepare():
    version, run, checksum, commit = inputs()
    require(
        json.loads(Path("package.json").read_text())["version"] == version,
        "Package version mismatch",
    )
    metadata = gh_json(f"repos/{REPOSITORY}/actions/runs/{run}")
    require(
        metadata["head_sha"] == commit
        and metadata["head_branch"] == "main"
        and metadata["event"] == "workflow_dispatch"
        and metadata["conclusion"] == "success"
        and metadata["path"] == ".github/workflows/release-artifacts.yml"
        and metadata["head_repository"]["full_name"] == REPOSITORY,
        "Artifact run is not the successful release build of this exact main commit",
    )
    artifacts = gh_json(f"repos/{REPOSITORY}/actions/runs/{run}/artifacts")["artifacts"]
    name = f"clubpoker-{version}-{commit}-release-candidates"
    matches = [x for x in artifacts if x["name"] == name and not x["expired"]]
    require(len(matches) == 1, "Missing or ambiguous release artifact")
    ARCHIVE_DIR.mkdir(mode=0o700, exist_ok=False)
    subprocess.run(
        [
            "gh",
            "run",
            "download",
            run,
            "--repo",
            REPOSITORY,
            "--name",
            name,
            "--dir",
            str(ARCHIVE_DIR),
        ],
        check=True,
    )
    verify_archive(archive_path(version), version, checksum)
    # A published policy page is necessary but does not establish dashboard certification.
    with urllib.request.build_opener(NoRedirect).open(PRIVACY, timeout=30) as response:
        require(
            response.status == 200 and b"ClubPoker Privacy Policy" in response.read(),
            "Privacy page unavailable",
        )
    print("Approved archive and public privacy page verified.")


def store_request(method, action, token, data=None, media=False):
    prefix = "/upload/v2/" if media else "/v2/"
    headers = {"Authorization": "Bearer " + token}
    if data is not None:
        headers["Content-Type"] = "application/zip" if media else "application/json"
    request = urllib.request.Request(
        f"{API}{prefix}{NAME}:{action}", data=data, headers=headers, method=method
    )
    with urllib.request.build_opener(NoRedirect).open(request, timeout=60) as response:
        result = json.load(response)
    require(
        result.get("name") == NAME and result.get("itemId") == ITEM,
        "Store item identity mismatch",
    )
    return result


def version_tuple(version):
    require(re.fullmatch(r"[0-9]+(?:\.[0-9]+){0,3}", version), "Invalid store version")
    values = tuple(map(int, version.split(".")))
    return values + (0,) * (4 - len(values))


def stage():
    version, _, checksum, _ = inputs()
    data = verify_archive(archive_path(version), version, checksum)
    token = os.environ["STORE_TOKEN"]
    status = store_request("GET", "fetchStatus", token)
    require(
        not status.get("warned") and not status.get("takenDown"), "Store policy warning"
    )
    require(
        not status.get("submittedItemRevisionStatus"),
        "Existing submission; inspect dashboard",
    )
    require(
        status.get("lastAsyncUploadState") != "IN_PROGRESS",
        "An upload is already in progress",
    )
    published = status.get("publishedItemRevisionStatus", {})
    require(published.get("state") == "PUBLISHED", "Existing published item required")
    channels = published.get("distributionChannels", [])
    require(
        channels
        and all(
            version_tuple(version) > version_tuple(c["crxVersion"]) for c in channels
        ),
        "Candidate must be newer than all published channels",
    )
    upload = store_request("POST", "upload", token, data, media=True)
    # An async upload has no confirmed version in its initial response. Stop
    # without submitting rather than guess which draft would be reviewed.
    require(
        upload.get("uploadState") == "SUCCEEDED"
        and upload.get("crxVersion") == version,
        "Upload not confirmed for exact version; inspect store draft before submission",
    )
    result = store_request(
        "POST",
        "publish",
        token,
        json.dumps(
            {
                "publishType": "STAGED_PUBLISH",
                "skipReview": False,
                "blockOnWarnings": True,
            }
        ).encode(),
    )
    require(
        result.get("state") in {"PENDING_REVIEW", "STAGED"}
        and not result.get("warningInfo"),
        "Unexpected submission result; inspect dashboard before any retry",
    )
    print(
        f"Version {version} submitted for staged review: {result['state']}. No activation requested."
    )


if __name__ == "__main__":
    require(
        len(sys.argv) == 2 and sys.argv[1] in {"prepare", "stage"}, "Invalid operation"
    )
    {"prepare": prepare, "stage": stage}[sys.argv[1]]()
