"""Offline CD-01 contract tests. All artifact identities are synthetic."""
from copy import deepcopy
from pathlib import Path
from unittest.mock import patch
import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path("infrastructure").resolve()))
import candidate as c
import mobile_release as mobile
import release as r

SOURCE, TREE, MERGE = ("a"*40, "b"*40, "c"*40)


def history(*args):
    if args[1] == "rev-parse":
        return "false" if args[-1] == "--is-shallow-repository" else TREE
    if "--format=%P" in args:
        return "d"*40 + " " + SOURCE
    if args[1] == "show":
        return "1"
    if args[1] == "tag":
        return "android-v0.0.1"
    if args[1] == "cat-file":
        return "commit"
    raise AssertionError(args)


class VersionTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(directory.name)
        for path in ("VERSION", *c.MIRRORS):
            Path(path).parent.mkdir(exist_ok=True)
            Path(path).write_text("0.0.1\n")
        Path(c.CODE).write_text("1")
        git = patch("candidate.output", side_effect=history)
        git.start()
        self.addCleanup(git.stop)

    def test_semver(self):
        self.assertEqual([c.increment("1.9.11", part) for part in ("major", "minor", "patch")],
                         ["2.0.0", "1.10.0", "1.9.12"])
        for bad in ("01.2.3", "1.2", "v1.2.3", "1.2.3-rc.2", "1.2.3+meta", "1.2.٣", "", None):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                r.version(bad)
        with self.assertRaises(ValueError):
            c.prepare("auto")

    def test_explicit_increment(self):
        self.assertEqual(c.prepare("patch"), ("0.0.2", 2))
        self.assertEqual(c.versions(), ("0.0.2", 2))

    def test_mirror_drift(self):
        for path in c.MIRRORS:
            Path(path).write_text("0.0.2")
            with self.subTest(path=path), self.assertRaises(ValueError):
                c.versions()
            Path(path).write_text("0.0.1")

    def test_invalid_code(self):
        for code in ("0", "01", "-1", "2100000001", "1.0"):
            with self.assertRaises(ValueError):
                c.android_code(code)

    def test_tag_reservation_and_missing_history(self):
        with self.assertRaisesRegex(ValueError, "reserved"):
            c.available("0.0.1", 2)
        with self.assertRaisesRegex(ValueError, "increase"):
            c.available("0.0.2", 1)
        with patch("candidate.output", side_effect=["false", ""]), self.assertRaises(ValueError):
            c.available("0.0.2", 2)
        with patch("candidate.output", return_value="true"), self.assertRaises(ValueError):
            c.available("0.0.2", 2)

    def test_published_manifest(self):
        folder = Path("releases/0.0.2")
        folder.mkdir(parents=True)
        item = mobile.component("0.0.2", 9, SOURCE, "1"*64, mobile.EXPECTED_CERT)
        (folder / "manifest.yml").write_text(json.dumps(dict(release="0.0.2", status="verified", android=item)))
        for pair in (("0.0.2", 10), ("0.0.3", 9)):
            with self.assertRaises(ValueError):
                c.available(*pair)
        c.available("0.0.3", 10)

    def test_signing_tag_only_at_expected_commit(self):
        tags = "android-v0.0.1\nandroid-v0.0.2"
        with patch("candidate.output", side_effect=["false", tags, "1", MERGE]):
            c.available("0.0.2", 2, MERGE)
        with patch("candidate.output", side_effect=["false", tags, "1", SOURCE]), self.assertRaises(ValueError):
            c.available("0.0.2", 2, MERGE)

    def test_dirty_candidate(self):
        with patch("candidate.output", return_value="dirty"), self.assertRaises(ValueError):
            c.new_candidate("1", "none")

    def test_duplicate_keys(self):
        Path("record").write_text('{"release":"0.0.1","release":"0.0.2"}')
        with self.assertRaises(ValueError):
            c.load("record")


def build(record):
    inputs = dict(web="sha256:"+"1"*64, backend="sha256:"+"2"*64, unsignedSha256="3"*64)
    copy = deepcopy(record)
    for name in r.COMPONENTS:
        copy[name]["digest"] = inputs[name]
    copy["android"]["unsignedSha256"] = inputs["unsignedSha256"]
    meta = dict(source=SOURCE, sourceTree=TREE, candidateId=record["candidateId"],
                run="fixture-1", provenanceSha256="4"*64, subject=c.build_subject(copy))
    return c.advance(record, "BUILT", build=meta, **inputs)


class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.draft = c.draft(SOURCE, TREE, "0.0.2", 2, 1, "none")
        self.building = c.advance(self.draft, "BUILDING")
        self.built = build(self.building)
        self.validating = c.advance(self.built, "VALIDATING")
        self.valid = c.advance(self.validating, "VALIDATED", subject=c.identity(self.built),
                               receiptSha256="5"*64)
        self.approved = c.advance(self.valid, "APPROVED", subject=c.digest(self.valid["validation"]),
                                  reviewSha256="6"*64, ownerSha256="7"*64)
        self.signed = mobile.component("0.0.2", 2, SOURCE, "8"*64, mobile.EXPECTED_CERT)
        signed = dict(self.approved["android"], sha256="8"*64, certificateSha256=mobile.EXPECTED_CERT)
        self.final = dict(merge=MERGE, signed=self.signed, payloadReceiptSha256="9"*64,
                          subject=c.digest([self.approved["approval"], MERGE, signed, "9"*64]))

    def test_documentation_and_controller_contract(self):
        guide = Path("docs/cd-01.md").read_text()
        example = json.loads(guide.split("```json\n", 1)[1].split("```", 1)[0])
        self.assertEqual(c.check(example), self.draft)
        for state in (*c.STAGES, "FAILED", "REJECTED"):
            self.assertIn(state, guide)
        for item in ("check-version", "prepare-version", "check-candidate", "CD-02", "CD-03", "CD-04"):
            self.assertIn(item, guide)
        self.assertIn("cd-01.md", Path("docs/releases.md").read_text())
        self.assertIn("cd-01.md", Path("README.md").read_text())
        server = {key: self.built[key] for key in
                  ("source", "platform", "release", "configVersion", *r.COMPONENTS)}
        server["status"] = "verified"
        self.assertEqual(r.validate(server), server)
        server["backend"]["version"] = "0.0.3"
        with self.assertRaises(ValueError):
            r.validate(server)

    def test_wrong_source_version_or_tree(self):
        with patch("candidate.output", side_effect=["commit", "0"*40]), self.assertRaises(ValueError):
            c.source_check(self.built)
        with patch("candidate.output", side_effect=history), patch("candidate.versions", return_value=("0.0.3", 2)), \
                self.assertRaises(ValueError):
            c.source_check(self.built)

    def test_approval_bound_to_validation(self):
        with self.assertRaises(ValueError):
            c.advance(self.valid, "APPROVED", subject=c.digest(self.valid["validation"]),
                      reviewSha256="a"*64, ownerSha256="a"*64)
        with self.assertRaises(ValueError):
            c.advance(self.valid, "APPROVED", subject="1"*64,
                      reviewSha256="a"*64, ownerSha256="b"*64)

    def test_schema(self):
        for key in self.approved:
            bad = deepcopy(self.approved)
            del bad[key]
            with self.subTest(key=key), self.assertRaises(ValueError):
                c.check(bad)
        for delta in (dict(extra=1), dict(schemaVersion=True), dict(attempt=0), dict(configVersion=2),
                      dict(source="main"), dict(sourceTree="x"*40), dict(migration="destructive"),
                      dict(platform="linux/arm64"), dict(status="verified")):
            with self.subTest(delta=delta), self.assertRaises(ValueError):
                c.check(dict(self.approved, **delta))

    def test_changed_evidence(self):
        for key, field, value in [
            ("web", "digest", "sha256:"+"a"*64), ("backend", "version", "0.0.1"),
            ("backend", "image", "other"), ("android", "unsignedSha256", "0"*64),
            ("android", "version", "0.0.1"), ("android", "versionCode", True),
            ("android", "package", "different"), ("android", "sha256", "b"*64),
            ("build", "source", MERGE), ("build", "run", "other-run"),
            ("validation", "receiptSha256", "a"*64), ("approval", "ownerSha256", None),
        ]:
            bad = deepcopy(self.approved)
            bad[key][field] = value
            with self.subTest(key=key, field=field), self.assertRaises(ValueError):
                c.check(bad)

    def test_attempt_cannot_inherit_evidence(self):
        second = c.draft(SOURCE, TREE, "0.0.2", 2, 2, "none")
        self.assertNotEqual(second["candidateId"], self.draft["candidateId"])
        validating = c.advance(build(c.advance(second, "BUILDING")), "VALIDATING")
        with self.assertRaisesRegex(ValueError, "Stale validation"):
            c.advance(validating, "VALIDATED", **self.valid["validation"])

    def test_no_shortcuts(self):
        with self.assertRaises(ValueError):
            c.advance(self.built, "APPROVED")
        with self.assertRaises(ValueError):
            c.advance(self.validating, "VALIDATED")
        for state in ("FAILED", "REJECTED"):
            result = c.advance(self.valid, state, reason="fixture")
            with self.assertRaises(ValueError):
                c.advance(result, "APPROVED")
        with self.assertRaises(ValueError):
            c.server_projection(self.approved)
        with self.assertRaises(ValueError):
            r.validate(self.approved)

    @patch("candidate.versions", return_value=("0.0.2", 2))
    @patch("candidate.run")
    @patch("candidate.output", side_effect=history)
    def test_merge_and_controller(self, git, run, versions):
        completed = c.advance(self.approved, "PROMOTED", **self.final)
        self.assertIsNone(self.approved["android"]["sha256"])
        self.assertNotEqual(completed["android"]["sha256"], completed["android"]["unsignedSha256"])
        self.assertEqual(c.server_projection(completed), dict(status="verified", release="0.0.2",
                         platform=r.PLATFORM, configVersion=1, source=SOURCE,
                         web=self.built["web"], backend=self.built["backend"]))
        run.assert_called_with("git", "merge-base", "--is-ancestor", SOURCE, MERGE)
        with self.assertRaises(ValueError):
            c.advance(completed, "FAILED", reason="late")

    @patch("candidate.versions", return_value=("0.0.2", 2))
    @patch("candidate.run")
    @patch("candidate.output", side_effect=history)
    def test_signature_or_payload_mismatch(self, git, run, versions):
        for key, value in (("certificateSha256", "b"*64), ("sha256", "3"*64),
                           ("source", TREE), ("versionCode", 4), ("sha256", "f"*64)):
            bad = deepcopy(self.final)
            bad["signed"][key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                c.advance(self.approved, "PROMOTED", **bad)

    def test_changed_git_tree_or_unrelated_merge(self):
        with patch("candidate.versions", return_value=("0.0.2", 2)), patch("candidate.run") as run, \
                patch("candidate.output", side_effect=["commit", TREE, "commit", "e"*40]):
            with self.assertRaisesRegex(ValueError, "Merge changed"):
                c.advance(self.approved, "PROMOTED", **self.final)
        with patch("candidate.versions", return_value=("0.0.2", 2)), patch("candidate.output", side_effect=history), \
                patch("candidate.run", side_effect=subprocess.CalledProcessError(1, "git")):
            with self.assertRaises(subprocess.CalledProcessError):
                c.source_check(self.approved, MERGE)

    def test_repository_versions_and_build_configuration(self):
        version, code = c.versions()
        self.assertEqual(Path("mobile/VERSION").read_text().strip(), version)
        gradle = Path("mobile/android/app/build.gradle.kts").read_text()
        self.assertIn("versionName = productVersion", gradle)
        self.assertIn('rootProject.file("../../VERSION")', gradle)
        self.assertIn(mobile.PACKAGE, gradle)
        self.assertIn("!VERSION", Path(".dockerignore").read_text())
        self.assertEqual(Path(".github/workflows/android-release.yml").read_text().count("release.py check-tag"), 2)


if __name__ == "__main__":
    unittest.main()
