"""Installer checks in disposable directories. Never start or stop host services."""
import io
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import time
import unittest
from contextlib import redirect_stdout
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
                self.assertEqual(f"found {version}" in result.stderr, not supported)
                self.assertNotIn("Runtime log:", result.stderr)
                self.assertFalse(self.state.exists())

    def test_redis_version_boundary_and_valkey(self):
        redis = self.root / "redis-server"
        for version, supported in (("5.0.14", False), ("6.0.0", True), ("6.2.3", True), ("7.2.4", True)):
            with self.subTest(version=version):
                redis.write_text(f"#!/bin/sh\necho 'Redis server v={version} sha=00000000:0'\n")
                redis.chmod(0o700)
                result = self.invoke("doctor")
                self.assertIn("Missing prerequisites", result.stderr)
                self.assertEqual("redis-server >= 6.0" in result.stderr, not supported)
                self.assertEqual(f"found {version}" in result.stderr, not supported)
                self.assertFalse(self.state.exists())
        redis.unlink()
        valkey = self.root / "valkey-server"
        valkey.write_text("#!/bin/sh\necho 'Valkey server v=8.0.1 sha=00000000:0'\n")
        valkey.chmod(0o700)
        result = self.invoke("doctor")
        self.assertNotIn("redis-server", result.stderr)
        self.assertIn("valkey-server", result.stdout)
        self.assertFalse(self.state.exists())

    def test_compose_v2_without_wait_timeout(self):
        docker = self.root / "docker"
        docker.write_text("""#!/bin/sh
[ -z "$OPENAI_API_KEY" ] || exit 1
echo "$*" >> calls
case "$*" in
  "compose version") echo "Docker Compose version v2.2.3" ;;
  "compose up --help") echo "  --build\n  --wait" ;;
  *" up -d "*) exit 2 ;;
esac
""")
        docker.chmod(0o700)
        result = self.invoke("auto")
        self.assertNotEqual(result.returncode, 0)
        calls = (self.root / "calls").read_text()
        self.assertIn("up -d --build --wait", calls)
        self.assertNotIn("--wait-timeout", calls)
        self.assertIn("Docker Desktop -> Settings -> Resources -> Proxies", result.stderr)
        self.assertNotIn("Runtime log:", result.stderr)

    def test_docker_daemon_diagnostics(self):
        docker = self.root / "docker"
        for err_text, expected in (
            ("dial unix /Users/x/Library/Containers/com.docker.docker/Data/docker.raw.sock: connect: connection refused",
             "Engine running"),
            ("Cannot connect to the Docker daemon at unix:///var/run/docker.sock",
             "Docker daemon is not running"),
        ):
            with self.subTest(expected=expected):
                docker.write_text(f"""#!/bin/sh
case "$*" in
  "compose version") echo "Docker Compose version v2.29.0" ;;
  "info") echo "{err_text}" >&2; exit 1 ;;
esac
""")
                docker.chmod(0o700)
                result = self.invoke("auto")
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(expected, result.stderr)
                self.assertNotIn("Runtime log:", result.stderr)
                self.assertFalse((self.state / ".env").exists())

    def test_post_install_audit_and_report(self):
        import install
        self.state.mkdir()
        config = self.state / ".env"
        ready = self.state / "ready"
        with patch.multiple(install, ROOT=self.root, STATE=self.state, CONFIG=config, READY=ready, DEV=self.state / "dev"):
            cfg = install.prepare()
            self.assertIn("# SUANXI_API_KEY=", config.read_text())
            ready.write_text("http://127.0.0.1:5173")
            # Ensure .env mtime is older than ready initially.
            old = time.time() - 10
            os.utime(config, (old, old))
            buf = io.StringIO()
            with redirect_stdout(buf):
                install.report()
            out = buf.getvalue()
            self.assertIn("Artoday ready: http://127.0.0.1:5173/login", out)
            self.assertIn("Demo mode", out)
            self.assertIn("Missing for real generation:", out)
            self.assertIn("SUANXI_API_KEY", out)
            self.assertIn("Public email signup", out)
            self.assertIn("Cloud asset storage (R2)", out)
            self.assertNotIn(cfg["ADMIN_PASSWORD"], out)
            self.assertNotIn(cfg["APP_KEY"], out)
            self.assertNotIn("modified after startup", out)

            # Editing .env after startup triggers restart reminder and updates missing-capability list.
            with config.open("a") as f:
                f.write("OPENAI_API_KEY=sk-secret-value-never-print\n")
            newer = time.time() + 10
            os.utime(config, (newer, newer))
            buf = io.StringIO()
            with redirect_stdout(buf):
                install.report()
            out = buf.getvalue()
            self.assertIn("Built-in gateway (OpenAI)", out)
            self.assertIn("Video generation:", out)
            self.assertIn("modified after startup", out)
            self.assertNotIn("sk-secret-value-never-print", out)

            # Check partial/full/misconfigured config audits.
            fal_only = install.audit_config({"FAL_KEY": "fal-test"})
            self.assertTrue(any("Canvas agent" in m for m in fal_only["missing_items"]))

            openai_no_img = install.audit_config({"OPENAI_API_KEY": "k", "OPENAI_IMAGE_MODEL": "off"})
            self.assertTrue(any("Image generation" in m for m in openai_no_img["missing_items"]))
            self.assertTrue(any("Video generation" in m for m in openai_no_img["missing_items"]))

            suanxi = install.audit_config({"SUANXI_API_KEY": "sx-test"})
            self.assertEqual(suanxi["ai_mode"], "remote")
            self.assertEqual(suanxi["missing_items"], [])

            bad = install.audit_config({
                "GATEWAY_MOCK": "off",
                "ACCOUNT_MAIL_URL": "http://insecure.example.com",
                "ACCOUNT_MAIL_KEY": "short",
                "R2_ACCESS_KEY_ID": "ak",
                "CREDITS_MODE": "enforce",
                "AUTH_MODE": "dev",
            })
            self.assertGreaterEqual(len(bad["warnings"]), 4)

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
