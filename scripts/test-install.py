"""Installer checks in disposable directories. Never start or stop host services."""
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import unittest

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

    def test_busy_port(self):
        from install import free_port
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            listener.listen()
            port = listener.getsockname()[1]
            self.assertNotEqual(free_port(port, set()), port)


if __name__ == "__main__":
    unittest.main()
