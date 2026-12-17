import hashlib
import contextlib
import json
import os
import tempfile
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path("infrastructure").resolve()))
import release
import scan
import mobile_release as mobile


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.m = json.loads(Path("releases/0.0.1/manifest.yml").read_text())
        self.m.update(status="verified", source="a" * 40)
        for component in release.COMPONENTS:
            self.m[component].update(image=release.repo(component), digest="sha256:" + "a" * 64)

    def test_pilot_requires_matching_host_authorization(self):
        m = dict(self.m, status="pilot")
        with tempfile.TemporaryDirectory() as tmp, contextlib.chdir(tmp), patch("release.run") as run:
            with self.assertRaises(ValueError):
                release.deploy(m)
            Path("pilot.sha").write_text("f"*40)
            for wrong in (m, self.m):
                with self.assertRaises(ValueError):
                    release.deploy(wrong)
            Path("pilot.sha").write_text(m["source"])
            with patch("release.output", return_value="[]"), self.assertRaises(ValueError):
                release.deploy(m)
            run.assert_not_called()

    def test_pilot_preserves_project_and_volumes(self):
        m = dict(self.m, status="pilot")
        def inspect(*args):
            if args[1] == "inspect":
                if ".Mounts" in args[3]:
                    backend = "backend" in args[-1]
                    name, dest = ("application-data", "/app/data") if backend else ("vectors", "/qdrant/storage")
                    return json.dumps([dict(Name="general-project-pilot_" + name, Destination=dest)])
                name = "web" if args[-1] == "frontend" else "backend"
                return m[name]["image"] + "@" + m[name]["digest"]
            return "127.0.0.1:8085" if "port" in args else args[-1]

        with tempfile.TemporaryDirectory() as tmp, contextlib.chdir(tmp), patch.dict(os.environ), \
                patch("release.run") as run, patch("release.inspect_image"), \
                patch("release.output", side_effect=inspect), patch("release.health") as health:
            Path("pilot.sha").write_text(m["source"])
            release.deploy(m)
            up, = [call.args for call in run.call_args_list if "up" in call.args]
            self.assertIn("general-project-pilot", up)
            self.assertEqual([a for a in up if a.endswith(".env")],
                             ["/opt/general-project-pilot/" + f + ".env" for f in ("pilot", "vectors", "images")])
            self.assertEqual(up[-5:], ("--no-deps", "--pull", "never", "backend", "frontend"))
            self.assertEqual(json.loads(Path("pilot-active.json").read_text()), m)
            self.assertFalse(Path("active.json").exists())
            health.assert_called_once()

    def test_scan_binding_on_both_docker_stores(self):
        config, manifest, unrelated = ("sha256:" + c * 64 for c in "abc")
        build = {"containerimage.digest": manifest, "containerimage.config.digest": config}
        for local in (config, manifest):
            self.assertEqual(release.verified_config(local, build, config), config)
            with self.assertRaises(ValueError):
                release.verified_config(local, build, unrelated)
        with self.assertRaises(ValueError):
            release.verified_config(unrelated, build, config)

    def test_exact_manifest(self):
        self.assertEqual(release.validate(self.m), self.m)

    def test_invalid(self):
        for key, value in [("source", "main"), ("release", "../1"), ("platform", "linux/arm64"),
                           ("configVersion", 2), ("status", "draft"), ("extra", "shell")]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                release.validate(dict(self.m, **{key: value}))
        for key, value in [("digest", "latest"), ("version", "01.0.0"), ("image", "elsewhere")]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                release.validate(dict(self.m, web=dict(self.m["web"], **{key: value})))
        del self.m["backend"]
        with self.assertRaises(ValueError):
            release.validate(self.m)

    @patch("release.run", side_effect=subprocess.CalledProcessError(1, "pull"))
    def test_deployment_failure_propagates(self, run):
        with self.assertRaises(subprocess.CalledProcessError):
            release.deploy(self.m)
        self.assertEqual(run.call_count, 1)

    @patch("release.run")
    def test_draft_never_pulls(self, run):
        with self.assertRaises(ValueError):
            release.deploy(dict(self.m, status="draft"))
        run.assert_not_called()



class InventoryTests(unittest.TestCase):
    def setUp(self):
        self.config = "sha256:" + "a" * 64
        self.layers = ["sha256:" + "b" * 64]
        self.os = dict(Class="os-pkgs", Type="alpine", Packages=[dict(Name="base", Version="1")])
        self.node = dict(Class="lang-pkgs", Type="node-pkg", Packages=[dict(Name="lib", Version="2")])
        self.report = dict(SchemaVersion=2, ArtifactType="container_image",
                           Metadata=dict(ImageID=self.config, DiffIDs=self.layers, OS=dict(Family="alpine")),
                           Results=[self.os, self.node])

    def check(self, component="backend"):
        scan.check_report(component, self.report, self.config, self.layers)

    def test_zero_findings_with_inventories(self):
        self.check()
        self.report["Results"] = [self.os]
        self.check("web")

    def test_empty_results(self):
        for value in ([], None, {}, [None]):
            self.report["Results"] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.check()

    def test_missing_os_inventory(self):
        self.report["Results"] = [self.node]
        for name in release.COMPONENTS:
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.check(name)

    def test_missing_node_inventory(self):
        self.report["Results"] = [self.os]
        with self.assertRaises(ValueError):
            self.check()

    def test_malformed_inventories(self):
        for result in (self.node, self.os):
            for value in (None, [], {}, "unexpected", [None], [{}], [{"Name": "a", "Version": " "}]):
                with self.subTest(kind=result["Type"], value=value), patch.dict(result, Packages=value):
                    with self.assertRaises(ValueError):
                        self.check()
            with patch.dict(result):
                del result["Packages"]
                with self.assertRaises(ValueError):
                    self.check()

    def test_wrong_classifier(self):
        for result in (self.node, self.os):
            with patch.dict(result, Class="other"), self.assertRaises(ValueError):
                self.check()

    def test_failed_or_incomplete_scan(self):
        for part in (self.report, self.node):
            with patch.dict(part, Errors=["failed"]), self.assertRaises(ValueError):
                self.check()

    def test_wrong_image_or_layers(self):
        for key in ("DiffIDs", "ImageID"):
            with patch.dict(self.report["Metadata"], {key: "wrong"}), self.assertRaises(ValueError):
                self.check()

    def test_critical_and_secret_findings(self):
        for finding in (dict(Vulnerabilities=[dict(Severity="CRITICAL")]), dict(Secrets=[{}]),
                        dict(Secrets=None), dict(Vulnerabilities={})):
            with patch.dict(self.node, finding), self.assertRaises(ValueError):
                self.check()


class RegistryTests(unittest.TestCase):
    def setUp(self):
        self.layers = ["sha256:" + c * 64 for c in "ab"]
        self.config = "sha256:" + "c" * 64
        self.receipt = dict(source="a" * 40, checks="passed", layers={}, configs={})
        for name in release.COMPONENTS:
            self.receipt[name] = self.config
            self.receipt["configs"][name] = self.config
            self.receipt["layers"][name] = self.layers
        self.manifest = dict(schemaVersion=2, mediaType="application/vnd.oci.image.manifest.v1+json",
                             config=dict(mediaType="application/vnd.oci.image.config.v1+json",
                                         digest=self.config, size=256),
                             layers=[dict(mediaType="application/vnd.oci.image.layer.v1.tar+gzip",
                                          digest="sha256:" + c * 64, size=123) for c in "de"])

    def check(self):
        return release.check_manifest(json.dumps(self.manifest).encode(), self.config, 2)

    def test_manifest_structure(self):
        for key, value in (("schemaVersion", 1), ("mediaType", "index"), ("layers", []),
                           ("layers", [self.manifest["layers"][0]]), ("config", None)):
            with self.subTest(key=key), patch.dict(self.manifest, {key: value}), self.assertRaises(ValueError):
                self.check()

    def test_bad_config(self):
        with patch.dict(self.manifest["config"], digest=self.layers[0]), self.assertRaises(ValueError):
            self.check()

    def test_bad_layer_descriptor(self):
        for key, value in (("mediaType", "text/html"), ("digest", "sha256:123"), ("size", -1),
                           ("size", True), ("urls", ["https://example.invalid"])):
            with patch.dict(self.manifest["layers"][0], {key: value}), self.assertRaises(ValueError):
                self.check()

    def verify(self, identity, layers, mutated=False):
        raw = json.dumps(self.manifest).encode()
        with patch("release.subprocess.check_output", side_effect=[raw, raw + b" " if mutated else raw]), \
                patch("release.run") as run, patch("release.inspect_image", return_value=(identity, layers)):
            digest = release.verify_registry("fixture", "web", "0.0.1", self.receipt)
            run.assert_called_once_with("docker", "pull", "--platform", "linux/amd64",
                                        release.repo("web") + "@" + digest)
            return digest

    def test_compressed_layers_with_matching_diff_ids(self):
        self.assertEqual(self.verify(self.config, self.layers), self.check())
        self.assertEqual(self.verify(self.check(), self.layers), self.check())

    def test_changed_pinned_manifest(self):
        with self.assertRaises(ValueError):
            self.verify(self.config, self.layers, True)

    def test_wrong_pulled_identity(self):
        with self.assertRaises(ValueError):
            self.verify(self.layers[0], self.layers)

    def test_wrong_layer_order(self):
        with self.assertRaises(ValueError):
            self.verify(self.config, self.layers[::-1])

    def publish_failure(self, stale=False, push=False, changed=None, reserved=False):
        with tempfile.TemporaryDirectory() as folder, contextlib.ExitStack() as stack:
            previous = Path.cwd()
            os.chdir(folder)
            stack.callback(os.chdir, previous)
            for name in (*release.COMPONENTS, "mobile"):
                Path(name).mkdir()
                Path(name, "VERSION").write_text("0.0.2")
            release.RECEIPT.parent.mkdir()
            Path("VERSION").write_text("0.0.2")
            Path("mobile/VERSION_CODE").write_text("2")
            unsigned = Path(folder, "fixture.bin")
            unsigned.write_bytes(b"")
            stack.enter_context(patch.object(mobile, "UNSIGNED", unsigned))
            checksum = hashlib.sha256(unsigned.read_bytes()).hexdigest()
            self.receipt.update(android=dict(unsignedSha256=checksum), release="0.0.2",
                                sourceTree="c"*40, unsignedSha256=checksum)
            if changed == "unsigned":
                unsigned.write_bytes(b"changed")
            elif changed:
                self.receipt[changed] = "d"*40
            stack.enter_context(patch("mobile_release.checked", return_value=dict(version="0.0.2", versionCode=2)))
            release.RECEIPT.write_text(json.dumps(self.receipt))
            revision = "b" * 40 if stale else self.receipt["source"]
            stack.enter_context(patch("release.output", side_effect=["", revision, "c"*40]))
            stack.enter_context(patch("release.inspect_image", return_value=(self.config, self.layers)))
            claim = stack.enter_context(patch("reservation.claim_manual", return_value=("tip", {})))
            if reserved:
                claim.side_effect = ValueError("Active reservation")
            existing = stack.enter_context(patch("release.existing_image", return_value=False))
            run = stack.enter_context(patch("release.run"))
            if push:
                run.side_effect = [None, subprocess.CalledProcessError(1, "push")]
            stack.enter_context(patch("release.verify_registry", side_effect=[self.config, ValueError("mismatch")]))
            with self.assertRaises(subprocess.CalledProcessError if push else ValueError):
                release.publish("0.0.2")
            if reserved:
                claim.assert_called_once_with(revision, self.receipt)
            if stale or changed or reserved:
                existing.assert_not_called()
                run.assert_not_called()
            else:
                self.assertEqual(existing.call_count, 2)
                self.assertEqual(run.call_count, 2 if push else 4)
            self.assertFalse(Path("releases").exists())

    def test_changed_release_evidence_blocks_registry_access(self):
        for field in ("unsigned", "sourceTree", "release"):
            with self.subTest(field=field):
                self.publish_failure(changed=field)

    def test_reserved_release_stops_manual_writer_before_registry(self):
        self.publish_failure(reserved=True)

    def test_failed_push_creates_no_manifest(self):
        self.publish_failure(push=True)

    def test_second_artifact_failure_creates_no_manifest(self):
        self.publish_failure()

    def test_stale_receipt(self):
        self.publish_failure(stale=True)


class OperationalTests(unittest.TestCase):
    def early_failure(self, git):
        with tempfile.TemporaryDirectory() as folder:
            script = Path(folder, "infrastructure/verify.sh")
            script.parent.mkdir()
            script.write_text(Path("infrastructure/verify.sh").read_text())
            receipt = Path(folder, release.RECEIPT)
            receipt.parent.mkdir()
            receipt.write_text("previous")
            result = subprocess.run(["bash", "-c", 'git() { ' + git + '; }; source "$0"', str(script)],
                                    capture_output=True, timeout=5)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(receipt.exists())
            return result

    def test_git_failure(self):
        self.assertEqual(self.early_failure("return 19").returncode, 19)

    def test_dirty_source(self):
        result = self.early_failure('if [[ $1 == status ]]; then echo dirty; else echo main; fi')
        self.assertIn(b"Commit the exact source", result.stderr)

    def test_status_failure(self):
        self.assertEqual(self.early_failure('if [[ $1 == status ]]; then return 22; else echo main; fi').returncode, 22)

    def test_deployment_privacy(self):
        workflow = Path(".github/workflows/deploy.yml").read_text()
        self.assertIn("log-mode: quiet", workflow)
        self.assertNotIn("tailscale ping", workflow)
        for name in ("DEPLOY_HOST", "DEPLOY_USER"):
            self.assertIn("secrets." + name, workflow)
            self.assertNotIn("vars." + name, workflow)
        step = workflow.split("- name: Send manifest")[1].split("run: |")[1].split("- name: Report failure")[0]
        self.assertIn("StrictHostKeyChecking=yes", step)
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "manifest.json").write_text("{}")
            env = dict(RUNNER_TEMP=folder, GITHUB_STEP_SUMMARY=folder + "/summary",
                       TARGET_HOST="private-host.invalid", TARGET_USER="synthetic_owner",
                       KNOWN_HOSTS="synthetic", DEPLOY_KEY="dummy")
            for code in (0, 255):
                stub = 'ssh() { echo "$@"; echo "192.0.2.111" >&2; return %s; }\n' % code
                result = subprocess.run(["bash", "-c", stub + step], env=env, capture_output=True)
                self.assertEqual(result.returncode, code)
                self.assertEqual(result.stdout, b"")
                self.assertEqual(result.stderr, b"Restricted deployment failed.\n" if code else b"")


class MobileTests(unittest.TestCase):
    def setUp(self):
        self.item = mobile.component("0.0.1", 1, "a"*40, "b"*64, "c"*64)
        self.evidence = dict(artifact=self.item, checks=mobile.CHECKS, signing="owner")

    def test_manifest_fields(self):
        self.assertEqual(mobile.validate(self.item), self.item)
        for key in self.item:
            with self.subTest(key=key), self.assertRaises((ValueError, KeyError)):
                mobile.validate({k:v for k,v in self.item.items() if k != key})

    def test_device_and_distribution(self):
        for key, value in dict(versionCode=True, testedApi=35, minApi=28, package="other",
                               distribution="https://example.invalid/", sha256="missing").items():
            with self.subTest(key=key), self.assertRaises(ValueError):
                mobile.validate(dict(self.item, **{key:value}))

    def test_mobile_receipt(self):
        with patch.dict(os.environ, ANDROID_RELEASE_CERT_SHA256="c"*64), patch.object(
                mobile, "inspect", return_value=self.item) as inspect:
            self.assertEqual(mobile.checked(self.evidence, "a"*40), self.item)
            for delta in (dict(checks=[]), dict(signing="temporary"),
                          dict(artifact=dict(self.item, certificateSha256="f"*64))):
                with self.assertRaises(ValueError):
                    mobile.checked(dict(self.evidence, **delta), "a"*40)
            with self.assertRaises(ValueError):
                mobile.checked(self.evidence, "d"*40)
            for key, value in (("sha256", "d"*64), ("version", "0.0.2"), ("versionCode", 2)):
                inspect.return_value = dict(self.item, **{key:value})
                with self.assertRaises(ValueError):
                    mobile.checked(self.evidence, "a"*40)
            for exc in (FileNotFoundError(), subprocess.CalledProcessError(1, "apksigner")):
                inspect.side_effect = exc
                with self.assertRaises(type(exc)):
                    mobile.checked(self.evidence, "a"*40)

    def test_server_projection(self):
        server = json.loads(Path("releases/0.0.1/manifest.yml").read_text())
        server.update(status="verified", source="a"*40)
        for name in release.COMPONENTS:
            server[name].update(digest="sha256:"+"a"*64, image=release.repo(name))
        with patch.object(Path, "read_text", return_value=json.dumps(dict(server, android=self.item))), \
                patch.object(release, "run"), patch.object(release, "output", side_effect=["","0.0.1","1","0.0.1","0.0.1"]):
            self.assertEqual(release.selected("0.0.1"), server)


if __name__ == "__main__":
    unittest.main()
