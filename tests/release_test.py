import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path("infrastructure").resolve()))
import release


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        self.m = json.loads(Path("releases/0.0.1/manifest.yml").read_text())
        self.m.update(status="verified", source="a" * 40)
        for component in release.COMPONENTS:
            self.m[component].update(image=release.repo(component), digest="sha256:" + "a" * 64)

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


if __name__ == "__main__":
    unittest.main()
