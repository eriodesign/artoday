"""Installer checks in disposable directories. Never start or stop host services."""
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


class InstallTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.state = self.root / ".artoday"
        (self.root / "scripts").mkdir()
        shutil.copy(ROOT / "scripts/install.py", self.root / "scripts")
        shutil.copy(ROOT / "install.sh", self.root)
        for tool in ("dirname", "python3"):
            (self.root / tool).symlink_to(shutil.which(tool))

    def invoke(self, action):
        return subprocess.run(
            ["./install.sh", action], cwd=self.root, capture_output=True, text=True,
            env={"PATH": str(self.root), "HOME": str(self.root), "OPENAI_API_KEY": "host-only"},
        )

    def test_missing_tools(self):
        self.assertNotEqual(self.invoke("doctor").returncode, 0)
        self.assertFalse(self.state.exists())
        result = self.invoke("auto")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Docker Compose", result.stderr)
        self.assertFalse((self.state / ".env").exists())

    def test_node_version_boundary(self):
        # Other tools are absent from this isolated PATH. Check the Node warning alone.
        node = self.root / "node"
        for version, supported in (("22.12.0", False), ("22.13.0", True), ("24.0.0", True)):
            with self.subTest(version=version):
                node.write_text(f"#!/bin/sh\necho v{version}\n")
                node.chmod(0o700)
                result = self.invoke("doctor")
                self.assertIn("Missing prerequisites", result.stderr)
                self.assertEqual("node >= 22.13" in result.stderr, not supported)
                self.assertFalse(self.state.exists())

    def test_auto_fallback(self):
        docker = self.root / "docker"
        docker.write_text("""#!/bin/sh
[ -z "$OPENAI_API_KEY" ] || exit 1
echo "$*" >> calls
case "$*" in *" up -d "*) exit 2 ;; esac
""")
        docker.chmod(0o700)
        result = self.invoke("auto")
        self.assertNotEqual(result.returncode, 0)
        calls = (self.root / "calls").read_text()
        self.assertIn("up -d --build --wait", calls)
        self.assertIn("artoday-local-", calls)
        config = self.state / ".env"
        self.assertEqual(config.stat().st_mode & 0o777, 0o600)
        self.assertNotIn("host-only", config.read_text())
        before = config.read_bytes()
        self.invoke("start")
        self.assertEqual(before, config.read_bytes())
        self.assertEqual((self.root / "calls").read_text().count("up -d --build"), 2)

    def test_separate_installations(self):
        self.state.mkdir()
        config = self.state / ".env"
        config.write_text("existing")
        self.assertIn("native installation", self.invoke("docker").stderr)
        self.assertEqual(config.read_text(), "existing")

    def test_dev_requires_native_tools(self):
        result = self.invoke("dev")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Missing prerequisites", result.stderr)
        self.assertFalse((self.state / ".env").exists())

    def test_dev_leaves_compose_install_alone(self):
        self.state.mkdir()
        (self.state / "compose-project").write_text("artoday-local-0123456789ab")
        result = self.invoke("dev")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("native only", result.stderr)
        self.assertFalse((self.state / ".env").exists())

    def test_dev_build_and_dependency_refresh(self):
        import install
        web = self.root / "frontend"
        for directory in (web, self.root / "mcp"):
            (directory / "node_modules").mkdir(parents=True)
            (directory / "package-lock.json").write_text("{}")
            (directory / "package.json").write_text("{}")
        with patch.multiple(install, ROOT=self.root, STATE=self.state, WEB=web), patch.object(install.sp, "run") as run:
            def commands(dev):
                run.reset_mock()
                install.build(dev)
                return [c.args[0] for c in run.call_args_list]

            first = commands(True)
            self.assertEqual(first[0][3], self.state / "server-dev")
            self.assertEqual(first[-1], ["npm", "run", "predev"])
            self.assertEqual(sum(cmd[:2] == ["npm", "ci"] for cmd in first), 2)
            self.assertFalse(any(cmd[:2] == ["npm", "ci"] for cmd in commands(True)))
            (web / "package-lock.json").write_text('{"version":2}')
            self.assertEqual(sum(cmd[:2] == ["npm", "ci"] for cmd in commands(True)), 1)
            production = commands(False)
            self.assertEqual(production[0][3], self.state / "server")
            self.assertEqual(production[-1], ["npm", "run", "build"])

    def test_busy_port(self):
        from install import free_port
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            port = listener.getsockname()[1]
            self.assertNotEqual(free_port(port, set()), port)


if __name__ == "__main__":
    unittest.main()
