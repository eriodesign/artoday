"""Start a private, loopback-only Artoday stack. Requires Python 3.9+ on POSIX."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import subprocess as sp
import sys
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / ".artoday"
CONFIG = STATE / ".env"
READY = STATE / "ready"
DEV = STATE / "dev"
STOP = STATE / "stop"
LOG = STATE / "install.log"
LOCAL = "127.0.0.1"
WEB = ROOT / "frontend"
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))

TOOL_ORDER = ("go", "node", "npm", "mysqld", "mysql", "redis-server", "ffmpeg", "ffprobe")
VERSION_RULES = {
    # Match the engine requirement of the locked pdfjs-dist dependency.
    "node": (["-v"], r"v(\d+)\.(\d+)(?:\.(\d+))?", (22, 13)),
    "go": (["version"], r"go(\d+)\.(\d+)(?:\.(\d+))?", (1, 24)),
    "mysqld": (["--version"], r"Ver (\d+)\.(\d+)(?:\.(\d+))?", (8, 0)),
    "redis-server": (["--version"], r"v=(\d+)\.(\d+)(?:\.(\d+))?", (6, 0)),
}
BREW_PACKAGES = {
    "go": "go",
    "node": "node",
    "npm": "node",
    "mysqld": "mysql@8.4",
    "mysql": "mysql@8.4",
    "redis-server": "redis",
    "ffmpeg": "ffmpeg",
    "ffprobe": "ffmpeg",
}


class InstallerError(RuntimeError):
    """User-facing installer error with explicit control over runtime log display."""

    def __init__(self, message, show_log=False):
        super().__init__(message)
        self.show_log = show_log


def inspect_native():
    # Homebrew keeps versioned MySQL out of PATH. Prefer its LTS builds.
    bins = [Path(prefix) / "opt" / pkg / "bin" for prefix in ("/opt/homebrew", "/usr/local")
            for pkg in ("mysql@8.4", "mysql@8.0")]
    mysqld = next((str(d / "mysqld") for d in bins if (d / "mysqld").is_file()), shutil.which("mysqld"))
    tools = {key: shutil.which(key) for key in ("mysql", "redis-server", "node", "npm", "go", "ffmpeg", "ffprobe")}
    if not tools["redis-server"]:
        tools["redis-server"] = shutil.which("valkey-server")
    if not mysqld and Path("/usr/sbin/mysqld").is_file():
        mysqld = "/usr/sbin/mysqld"
    tools["mysqld"] = mysqld
    if mysqld and Path(mysqld).with_name("mysql").is_file():
        tools["mysql"] = str(Path(mysqld).with_name("mysql"))

    checks = []
    missing = []
    for key in TOOL_ORDER:
        path = tools[key]
        rule = VERSION_RULES.get(key)
        need = f">= {rule[2][0]}.{rule[2][1]}" if rule else None
        if not path:
            checks.append({"name": key, "status": "missing", "path": None, "found": None, "need": need})
            missing.append(key)
            continue
        if not rule:
            checks.append({"name": key, "status": "ok", "path": path, "found": None, "need": None})
            continue
        args, pattern, minimum = rule
        try:
            version = sp.check_output([path, *args], text=True, stderr=sp.STDOUT, timeout=10)
        except (OSError, sp.SubprocessError):
            checks.append({"name": key, "status": "broken", "path": path, "found": None, "need": need})
            missing.append(f"{key} (not working at {path})")
            continue
        if "MariaDB" in version:
            checks.append({"name": key, "status": "mariadb", "path": path, "found": "MariaDB", "need": need})
            missing.append(f"{key} {need} (found MariaDB at {path}; MySQL 8+ required)")
            continue
        m = re.search(pattern, version)
        if not m:
            first_line = (version.strip().splitlines() or ["unknown"])[0]
            checks.append({"name": key, "status": "broken", "path": path, "found": first_line, "need": need})
            missing.append(f"{key} {need} (unrecognized version at {path})")
            continue
        major, minor = int(m.group(1)), int(m.group(2))
        patch = m.group(3)
        found = f"{major}.{minor}.{patch}" if patch is not None else f"{major}.{minor}"
        if (major, minor) < minimum:
            checks.append({"name": key, "status": "outdated", "path": path, "found": found, "need": need})
            missing.append(f"{key} {need} (found {found} at {path})")
        else:
            checks.append({"name": key, "status": "ok", "path": path, "found": found, "need": need})

    if os.geteuid() == 0:
        checks.append({"name": "user", "status": "broken", "path": None, "found": "root", "need": "non-root user"})
        missing.append("non-root user")
    return tools, checks, missing


def native_tools():
    tools, _, missing = inspect_native()
    return tools, missing


def native_fix_hints(checks):
    hints = []
    if sys.platform == "darwin":
        to_install = []
        to_upgrade = []
        for item in checks:
            pkg = BREW_PACKAGES.get(item["name"])
            if not pkg:
                continue
            if item["status"] in ("missing", "mariadb"):
                if pkg not in to_install:
                    to_install.append(pkg)
            elif item["status"] == "outdated":
                if pkg not in to_upgrade:
                    to_upgrade.append(pkg)
        to_upgrade = [pkg for pkg in to_upgrade if pkg not in to_install]
        if to_install:
            hints.append("macOS (Homebrew): brew install " + " ".join(to_install))
        if to_upgrade:
            hints.append("macOS (Homebrew): brew upgrade " + " ".join(to_upgrade))
        if any(p in to_install or p in to_upgrade for p in ("mysql@8.4", "redis")):
            hints.append("No need to start system MySQL or Redis services — Artoday manages isolated instances.")
    else:
        hints.append("Install/upgrade the missing tools (Go 1.24+, Node.js 22.13+, MySQL 8 server/client, Redis 6+, FFmpeg).")
    return hints


def docker_env():
    # Never forward host model credentials into Docker Compose.
    return {k: v for k, v in os.environ.items()
            if k in ("PATH", "HOME", "USER", "SSH_AUTH_SOCK", "XDG_RUNTIME_DIR") or k.startswith("DOCKER_")}


def docker_status(env=None):
    env = docker_env() if env is None else env
    if not shutil.which("docker", path=env.get("PATH")):
        return "missing", "docker command not found"
    try:
        comp = sp.run(["docker", "compose", "version"], env=env, capture_output=True, text=True, timeout=15)
    except (OSError, sp.SubprocessError) as exc:
        return "no-compose", str(exc)
    if comp.returncode != 0:
        detail = (comp.stderr or comp.stdout or "").strip().splitlines()
        return "no-compose", detail[0] if detail else "docker compose v2 unavailable"
    comp_ver = (comp.stdout or "").strip().splitlines()
    ver_label = comp_ver[0] if comp_ver else "Docker Compose v2"
    try:
        info = sp.run(["docker", "info"], env=env, capture_output=True, text=True, timeout=15)
    except (OSError, sp.SubprocessError) as exc:
        return "stopped", str(exc)
    if info.returncode != 0:
        err = (info.stderr or info.stdout or "").strip()
        low = err.lower()
        if "docker.raw.sock" in low or "connection refused" in low:
            return "starting", err
        if "permission denied" in low:
            return "permission", err
        return "stopped", err
    return "ready", ver_label


def docker_error_message(state, detail, fallback_missing=None):
    if state == "missing":
        base = "Docker with Compose v2 is required for this mode."
    elif state == "no-compose":
        base = f"Docker Compose v2 is required ({detail}). Update Docker Desktop or install the compose plugin."
    elif state == "starting":
        base = ("Docker is starting or its engine is unreachable. Wait for Docker Desktop to show "
                "'Engine running' (complete any first-run prompts, or check 'docker context ls'), then retry.")
    elif state == "permission":
        base = "Current user cannot access the Docker socket (permission denied). Check Docker group/socket permissions."
    else:
        base = "Docker daemon is not running. Start Docker Desktop (or Colima/OrbStack) and confirm 'docker info' succeeds, then retry."
    if fallback_missing:
        base += "\nAlternatively, fix the missing native prerequisites (" + ", ".join(fallback_missing) + ") and run './install.sh'."
    return base


def compose_wait_args(env):
    try:
        res = sp.run(["docker", "compose", "up", "--help"], env=env, capture_output=True, text=True, timeout=10)
        text = (res.stdout or "") + "\n" + (res.stderr or "")
    except (OSError, sp.SubprocessError):
        return ["--wait", "--wait-timeout", "180"], False
    if not text.strip():
        return ["--wait", "--wait-timeout", "180"], False
    if "--wait-timeout" in text:
        return ["--wait", "--wait-timeout", "180"], False
    if "--wait" in text:
        return ["--wait"], False
    return [], True


def read_env(path=CONFIG):
    cfg = {}
    if not path.is_file():
        return cfg
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        cfg[key.strip()] = value
    return cfg


def local_voices_ready(cfg):
    if cfg.get("ARTODAY_ENABLE_LOCAL_VOICES") != "1":
        return False
    root = cfg.get("ARTODAY_VOICE_DIR") or str(Path.home() / ".cache" / "artoday-voices")
    base = Path(root)
    if not base.is_absolute():
        return False
    model = base / "kokoro-multi-lang-v1_0"
    required = (base / "venv/bin/python", model / ".ready", model / "model.onnx", model / "voices.bin")
    return all(p.is_file() for p in required)


def audit_config(cfg, is_docker=False):
    """Inspect non-secret setup readiness. Never returns credential values."""
    warnings = []
    missing_items = []
    optional_items = []

    suanxi = bool(cfg.get("SUANXI_API_KEY"))
    gateway_mode = cfg.get("GATEWAY_MODE", "").lower()
    rust_url = cfg.get("RUST_AI_BASE_URL", "")
    rust_key = bool(cfg.get("RUST_AI_API_KEY") or cfg.get("IFASHOP_AI_API_KEY"))
    gemini = bool(cfg.get("GEMINI_API_KEY"))
    openai = bool(cfg.get("OPENAI_API_KEY"))
    fal = bool(cfg.get("FAL_KEY"))
    replicate = bool(cfg.get("REPLICATE_API_TOKEN"))
    mock_mode = cfg.get("GATEWAY_MOCK", "auto").lower() or "auto"
    custom_models = bool(cfg.get("GATEWAY_MODELS_FILE"))
    minimax = bool(cfg.get("MINIMAX_API_KEY"))
    local_voices = False if is_docker else local_voices_ready(cfg)

    is_remote = (gateway_mode == "remote") or (gateway_mode != "inproc" and (bool(rust_url) or suanxi or rust_key))
    if is_remote:
        if gateway_mode == "remote" and not (rust_url and (rust_key or suanxi)):
            warnings.append("GATEWAY_MODE=remote requires both RUST_AI_BASE_URL and RUST_AI_API_KEY (or SUANXI_API_KEY).")
        source = "SuanXi gateway" if suanxi and not rust_url else "Remote gateway"
        ai_mode = "remote"
        ai_summary = f"{source} — text/agent, vision, image, video, audio & media tools ready"
    elif gemini or openai or fal or replicate:
        if gateway_mode == "inproc" and suanxi:
            warnings.append("SUANXI_API_KEY is ignored when GATEWAY_MODE=inproc; remove GATEWAY_MODE or set GATEWAY_MODE=remote to use SuanXi.")
        ai_mode = "builtin"
        providers = []
        if gemini:
            providers.append("Gemini")
        if openai:
            providers.append("OpenAI-compatible" if cfg.get("OPENAI_BASE_URL") else "OpenAI")
        if fal:
            providers.append("fal.ai")
        if replicate:
            providers.append("Replicate")
        has_text = (gemini and cfg.get("GEMINI_TEXT_MODEL", "").lower() != "off") or (
            openai and cfg.get("OPENAI_TEXT_MODEL", "").lower() != "off"
        )
        has_image = (
            (gemini and not (cfg.get("GEMINI_IMAGE_MODEL", "").lower() == "off" and cfg.get("GEMINI_PRO_IMAGE_MODEL", "").lower() == "off"))
            or (openai and cfg.get("OPENAI_IMAGE_MODEL", "").lower() != "off")
            or fal
            or replicate
        )
        has_video = (gemini and cfg.get("GEMINI_VIDEO_MODEL", "").lower() != "off") or fal or replicate
        ready_mods = [label for ok, label in (
            (has_text, "agent/text & vision"),
            (has_image, "image & edit"),
            (has_video, "video"),
        ) if ok]
        if custom_models and not ready_mods:
            ready_mods.append("custom registry")
        ai_summary = f"Built-in gateway ({', '.join(providers)}) — ready: {', '.join(ready_mods) or 'none'}"
        if not has_text and not custom_models:
            missing_items.append("Canvas agent, chat & vision: set GEMINI_API_KEY, OPENAI_API_KEY, or SUANXI_API_KEY")
        if not has_image and not custom_models:
            missing_items.append("Image generation & editing: set GEMINI_API_KEY, FAL_KEY, REPLICATE_API_TOKEN, or SUANXI_API_KEY (or enable OPENAI_IMAGE_MODEL)")
        if not has_video and not custom_models:
            missing_items.append("Video generation: set GEMINI_API_KEY, FAL_KEY, REPLICATE_API_TOKEN, or SUANXI_API_KEY")
        if minimax or local_voices:
            missing_items.append("Dedicated media tools (cutout, upscale, watermark removal) & video audio understanding: require SUANXI_API_KEY or a remote gateway")
        else:
            missing_items.append("Speech/dubbing, video audio understanding & media tools (cutout, upscale, watermark removal): require SUANXI_API_KEY / remote gateway (dubbing alone can use MINIMAX_API_KEY or backend/scripts/install-voices.sh)")
    else:
        ai_mode = "demo"
        if gateway_mode == "inproc" and suanxi:
            warnings.append("SUANXI_API_KEY is ignored when GATEWAY_MODE=inproc; remove GATEWAY_MODE or set GATEWAY_MODE=remote to use SuanXi.")
        if mock_mode in ("off", "false", "0"):
            warnings.append("GATEWAY_MOCK=off with no AI provider key configured — backend cannot start until a model key is added or GATEWAY_MOCK=auto.")
        ai_summary = "Demo mode (offline mock — placeholder images, sample clips and simulated chat)"
        missing_items.extend([
            f"Real AI model keys: none set in {CONFIG} (or configure a platform key in /bm/engine)",
            "  * All-in-one (text, image, video, speech & media tools): set SUANXI_API_KEY (https://suanxi.app)",
            "  * Or own keys: GEMINI_API_KEY (text+image+video), OPENAI_API_KEY (text+image), FAL_KEY / REPLICATE_API_TOKEN (image+video)",
            "  * Guide: docs/providers.md",
        ])

    mail_url = cfg.get("ACCOUNT_MAIL_URL", "")
    mail_key = cfg.get("ACCOUNT_MAIL_KEY", "")
    if bool(mail_url) != bool(mail_key):
        warnings.append("Email signup is partially configured: set both ACCOUNT_MAIL_URL (https://...) and ACCOUNT_MAIL_KEY (>= 32 chars).")
    elif mail_url and not mail_url.startswith("https://"):
        warnings.append("ACCOUNT_MAIL_URL must start with https:// to enable email signup.")
    elif mail_key and len(mail_key) < 32:
        warnings.append("ACCOUNT_MAIL_KEY must be at least 32 characters to enable email signup.")
    elif not mail_url:
        optional_items.append("Public email signup: disabled (single-user admin@localhost works now; set ACCOUNT_MAIL_URL + ACCOUNT_MAIL_KEY for public registration)")

    r2_keys = ("R2_S3_ENDPOINT", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_PUBLIC_BASE")
    r2_set = [bool(cfg.get(k)) for k in r2_keys]
    if cfg.get("R2_ACCESS_KEY_ID") and not cfg.get("R2_PUBLIC_BASE"):
        warnings.append("R2_ACCESS_KEY_ID is set without R2_PUBLIC_BASE (backend startup will fail).")
    elif any(r2_set) and not all(r2_set):
        warnings.append("Cloudflare R2 is partially configured: set all R2_S3_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_PUBLIC_BASE.")
    elif not any(r2_set):
        optional_items.append("Cloud asset storage (R2): not configured (using local disk storage)")

    if cfg.get("CREDITS_MODE", "").lower() == "enforce" and cfg.get("AUTH_MODE", "jwt").lower() != "jwt":
        warnings.append("CREDITS_MODE=enforce requires AUTH_MODE=jwt.")

    return {
        "ai_mode": ai_mode,
        "ai_summary": ai_summary,
        "missing_items": missing_items,
        "optional_items": optional_items,
        "warnings": warnings,
    }


def print_config_audit(cfg, is_docker=False, heading="Status & what is not configured yet:"):
    info = audit_config(cfg, is_docker=is_docker)
    print(f"\n{heading}")
    print(f"  AI models: {info['ai_summary']}")
    if info["warnings"]:
        print("  Configuration warnings:")
        for item in info["warnings"]:
            print(f"    ! {item}")
    if info["missing_items"]:
        label = "Missing for real generation:" if info["ai_mode"] == "demo" else "Missing capabilities:"
        print(f"  {label}")
        for item in info["missing_items"]:
            prefix = "    " if item.startswith("  ") else "    - "
            print(f"{prefix}{item}")
    if info["optional_items"]:
        print("  Optional (not configured):")
        for item in info["optional_items"]:
            print(f"    - {item}")
    return info


def free_port(preferred, taken):
    with socket.socket() as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((LOCAL, preferred))
        except OSError:
            sock.bind((LOCAL, 0))
        port = sock.getsockname()[1]
    if port in taken:
        return free_port(0, taken)
    taken.add(port)
    return port


def prepare():
    # Never pick up an existing project's .env, database or provider keys.
    if CONFIG.is_symlink():
        raise InstallerError("Refusing symlink for installer credentials")
    if not CONFIG.is_file():
        if (STATE / "mysql").exists() or (STATE / "compose-project").exists():
            raise InstallerError("Missing .artoday/.env. Restore it from backup.")
        with CONFIG.open("x") as out:
            out.write(
                f"APP_KEY={secrets.token_hex(32)}\n"
                f"ADMIN_EMAIL=admin@localhost\n"
                f"ADMIN_PASSWORD={secrets.token_urlsafe(18)}\n"
                f"DB_PASSWORD={secrets.token_hex(24)}\n"
                f"MYSQL_LOCAL_ROOT={secrets.token_hex(32)}\n"
                f"REDIS_PASSWORD={secrets.token_hex(24)}\n"
                f"ADMIN_STUDIO=true\n"
                f"\n"
                f"# Real AI models (uncomment one or more, then run: ./install.sh stop && ./install.sh)\n"
                f"# Guide: docs/providers.md\n"
                f"# SUANXI_API_KEY=\n"
                f"# GEMINI_API_KEY=\n"
                f"# OPENAI_API_KEY=\n"
                f"# OPENAI_BASE_URL=\n"
                f"# FAL_KEY=\n"
                f"# REPLICATE_API_TOKEN=\n"
            )
    cfg = read_env(CONFIG)
    if not all(cfg.get(key) for key in ("APP_KEY", "DB_PASSWORD", "REDIS_PASSWORD", "ADMIN_PASSWORD")):
        raise InstallerError("Incomplete .artoday/.env. Restore the original credentials.")
    if any(not re.fullmatch("[a-f0-9]{48}", cfg[key]) for key in ("DB_PASSWORD", "REDIS_PASSWORD")):
        raise InstallerError("Invalid local database credentials")
    if not re.fullmatch("[a-f0-9]{64}", cfg.get("MYSQL_LOCAL_ROOT", "")):
        raise InstallerError("Invalid local MySQL configuration")
    return cfg


def server_path(dev):
    return STATE / ("server-dev" if dev else "server")


def build(dev):
    print("Building Artoday. First installation downloads dependencies.", flush=True)
    sp.run(["go", "build", "-o", server_path(dev), "./cmd/server"], cwd=ROOT / "backend", check=True)
    env = dict(os.environ, ARTODAY_LOCAL_API=f"http://{LOCAL}:8788")
    for folder in (ROOT / "mcp", WEB):
        # Keep repeat development starts fast. npm ci removes this marker on a fresh install.
        stamp = folder / "node_modules" / ".artoday-lock"
        digest = hashlib.sha256((folder / "package-lock.json").read_bytes() +
                                (folder / "package.json").read_bytes()).hexdigest()
        if dev and stamp.is_file() and stamp.read_text() == digest:
            continue
        sp.run(["npm", "ci", "--no-audit", "--no-fund"], cwd=folder, env=env, check=True)
        stamp.write_text(digest)
    sp.run(["npm", "run", "predev" if dev else "build"], cwd=WEB, env=env, check=True)


def wait_for(procs, check, label, timeout=90):
    for _ in range(timeout * 4):
        for child in procs:
            if child.poll() is not None:
                raise InstallerError(f"{Path(child.args[0]).name} exited while starting {label}", show_log=True)
        try:
            if check():
                return
        except (OSError, ValueError):
            pass
        time.sleep(0.25)
    raise InstallerError("Timed out waiting for " + label, show_log=True)


def healthy(url):
    with HTTP.open(url + "/api/health", timeout=2) as r:
        return json.load(r)["ok"]


def listening(port):
    with socket.create_connection((LOCAL, port), timeout=1):
        return True


def shutdown(child):
    if child.poll() is None:
        child.terminate()
        child.wait(timeout=90)


def initialize_mysql(tools, args, cfg, sock):
    # Initialize outside the final directory. No empty password ever listens on TCP.
    with tempfile.TemporaryDirectory(dir=STATE) as tmp:
        base = [*args, "--datadir=" + tmp]
        sp.run([*base, "--initialize-insecure"], check=True)
        child = sp.Popen([*base, "--skip-networking"])
        try:
            client = [tools["mysql"], "--no-defaults", "--protocol=socket", "--socket=" + str(sock), "-uroot"]
            wait_for([child], lambda: sock.exists() and sp.run(
                [*client, "-e", "SELECT 1"], stdout=sp.DEVNULL, stderr=sp.DEVNULL
            ).returncode == 0, "local MySQL socket")
            sql = ("ALTER USER 'root'@'localhost' IDENTIFIED BY '" + cfg["MYSQL_LOCAL_ROOT"] + "';\n"
                   "CREATE DATABASE artoday CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;\n"
                   "CREATE USER 'studio'@'127.0.0.1' IDENTIFIED BY '" + cfg["DB_PASSWORD"] + "';\n"
                   "GRANT ALL ON artoday.* TO 'studio'@'127.0.0.1';\n")
            sp.run(client, input=sql, text=True, check=True)
        finally:
            shutdown(child)
        Path(tmp).rename(STATE / "mysql")


def serve(tools, dev):
    cfg = prepare()
    ports = set()
    web = web_port()
    ports.add(web)
    api, db, redis = [free_port(p, ports) for p in (8788, 0, 0)]
    url = f"http://{LOCAL}:{web}"
    work = STATE / "runtime" / "api"
    work.mkdir(parents=True, exist_ok=True)
    children = []

    def spawn(args, cwd=STATE, **extra):
        env = {k: os.environ[k] for k in ("HOME", "PATH", "LANG", "TMPDIR") if k in os.environ}
        children.append(sp.Popen(args, cwd=cwd, env=dict(env, **extra)))

    def stop(*_):
        STOP.touch()

    signal.signal(signal.SIGTERM, stop)
    with tempfile.TemporaryDirectory(prefix="at-sock-", dir="/tmp") as socket_dir:
        sock = Path(socket_dir) / "mysql.sock"
        mysql = [tools["mysqld"], "--no-defaults", "--mysqlx=OFF", "--secure-file-priv=NULL", "--performance-schema=OFF",
                 "--innodb-buffer-pool-size=64M", "--socket=" + str(sock), "--bind-address=" + LOCAL,
                 "--pid-file=" + str(Path(socket_dir) / "mysql.pid"), "--skip-name-resolve"]
        if not (STATE / "mysql").exists():
            initialize_mysql(tools, mysql, cfg, sock)
        try:
            spawn([*mysql, "--datadir=" + str(STATE / "mysql"), f"--port={db}"])
            conf = STATE / "redis.conf"
            conf.write_text(f"bind {LOCAL}\nport {redis}\nrequirepass {cfg['REDIS_PASSWORD']}\n")
            spawn([tools["redis-server"], conf])
            wait_for(children, lambda: listening(db) and listening(redis), "databases")
            spawn([server_path(dev)], work, APP_BIND_HOST=LOCAL, APP_PORT=str(api), APP_URL=url,
                  COLLAB_WS_PORT="0", DB_HOST=LOCAL, DB_PORT=str(db), DB_DATABASE="artoday",
                  DB_USERNAME="studio", REDIS_HOST=LOCAL, REDIS_PORT=str(redis),
                  MIGRATIONS_DIR=str(ROOT / "backend/database/migrations"), STORAGE_DIR=str(STATE / "storage"))
            wait_for(children, lambda: healthy(f"http://{LOCAL}:{api}"), "API")
            vite = [tools["node"], "node_modules/vite/bin/vite.js"]
            if not dev:
                vite.append("preview")
            spawn([*vite, "--host", LOCAL, "--port", str(web), "--strictPort"], WEB,
                  ARTODAY_LOCAL_API=f"http://{LOCAL}:{api}")
            wait_for(children, lambda: healthy(url), "web proxy")
            with HTTP.open(url + "/login", timeout=5) as r:
                if b'id="root"' not in r.read():
                    raise InstallerError("Web build missing", show_log=True)
            if dev:
                DEV.touch()
            (STATE / "url.tmp").write_text(url)
            (STATE / "url.tmp").replace(READY)
            while not STOP.exists() and all(c.poll() is None for c in children):
                time.sleep(0.5)
        finally:
            READY.unlink(missing_ok=True)
            DEV.unlink(missing_ok=True)
            for child in reversed(children):
                shutdown(child)


def web_port():
    saved = STATE / "port"
    preferred = int(saved.read_text()) if saved.exists() else 5173
    port = free_port(preferred, set())
    saved.write_text(str(port))
    return port


def compose(action, fallback_missing=None):
    # Use a saved, distinct project and never forward host model credentials.
    marker = STATE / "compose-project"
    env = docker_env()
    if action in ("stop", "status"):
        if not shutil.which("docker", path=env.get("PATH")):
            raise InstallerError("Docker with Compose v2 is required for this mode")
        comp = sp.run(["docker", "compose", "version"], env=env, capture_output=True, text=True)
        if comp.returncode != 0:
            raise InstallerError("Docker Compose v2 is required for this mode")
    else:
        print("[1/3] Checking Docker and Compose v2...", flush=True)
        state, detail = docker_status(env)
        if state != "ready":
            raise InstallerError(docker_error_message(state, detail, fallback_missing=fallback_missing))
    if not marker.exists():
        prepare()
        marker.write_text("artoday-local-" + secrets.token_hex(6))
    project = marker.read_text()
    if not re.fullmatch("artoday-local-[a-f0-9]{12}", project):
        raise InstallerError("Invalid Compose project marker")
    cmd = ["docker", "compose", "--env-file", str(CONFIG), "-f", "docker-compose.yml", "-p", project]
    if action == "stop":
        sp.run([*cmd, "stop"], env=env, check=True)
        READY.unlink(missing_ok=True)
        print("Stopped. Your data is in", STATE)
        return
    active = sp.check_output([*cmd, "ps", "-q", "frontend"], env=env).strip()
    if active:
        if action == "update":
            raise InstallerError("Stop this installation before updating")
        if not READY.exists() or not healthy(READY.read_text()):
            raise InstallerError(
                f"Studio is starting or unavailable. Inspect logs with: docker compose -p {project} logs --tail=60"
            )
        report()
        return
    if action == "status":
        print("Artoday is stopped (Docker Compose mode).")
        if CONFIG.is_file():
            print_config_audit(read_env(CONFIG), is_docker=True)
        print("\nStart with ./install.sh")
        sys.exit(1)
    cfg = prepare()
    for warn in audit_config(cfg, is_docker=True)["warnings"]:
        print(f"Warning: {warn}", flush=True)
    port = web_port()
    env["WEB_PORT"] = str(port)
    existing = sp.check_output([*cmd, "ps", "-a", "-q", "frontend"], env=env).strip()
    build_flag = "--build" if not existing or action == "update" else "--no-build"
    wait_args, use_poll = compose_wait_args(env)
    step_note = "Building and starting containers (first run pulls images and dependencies)..." if build_flag == "--build" else "Starting containers..."
    print(f"[2/3] {step_note}", flush=True)
    try:
        sp.run([*cmd, "up", "-d", build_flag, *wait_args], env=env, check=True)
    except sp.CalledProcessError as exc:
        raise InstallerError(
            "Docker Compose failed to build or start Artoday.\n"
            "If image pull failed (EOF / timeout), check network access, Docker Desktop -> Settings -> Resources -> Proxies "
            "(clear stale manual proxy IPs), and remove broken registry-mirrors in Docker Engine settings.\n"
            "If BuildKit failed with '401 Unauthorized', run 'docker logout' (expired token) or, on older Docker Compose "
            "(e.g. v2.2.x), update Docker Desktop or pre-pull base images ('docker pull golang:1.24-alpine alpine:3.21 node:24-alpine nginx:alpine').\n"
            f"Inspect logs with: docker compose -p {project} logs --tail=60"
        ) from exc
    print("[3/3] Verifying studio health...", flush=True)
    url = f"http://{LOCAL}:{port}"
    try:
        wait_for([], lambda: healthy(url), "studio health check", 180 if use_poll else 30)
    except InstallerError as exc:
        raise InstallerError(
            f"Studio health check failed at {url}/api/health.\n"
            f"Inspect logs with: docker compose -p {project} logs --tail=60"
        ) from exc
    READY.write_text(url)
    report()


def report():
    url = READY.read_text()
    is_docker = (STATE / "compose-project").exists()
    mode = "Docker Compose" if is_docker else ("Native (dev — frontend hot reload)" if DEV.exists() else "Native")
    print(f"\nArtoday ready: {url}/login")
    if DEV.exists():
        print("  Dev note:      Frontend changes reload automatically. Run './install.sh stop && ./install.sh dev' after Go changes.")
    print(f"  Mode:          {mode}")
    print(f"  Initial login: ADMIN_EMAIL and ADMIN_PASSWORD in {CONFIG} (keep private)")
    if CONFIG.is_file():
        cfg = read_env(CONFIG)
        info = print_config_audit(cfg, is_docker=is_docker)
        try:
            if CONFIG.stat().st_mtime > READY.stat().st_mtime:
                print("\n  Note: .artoday/.env was modified after startup. Restart to apply changes: ./install.sh stop && ./install.sh")
        except OSError:
            pass
        if info["ai_mode"] == "demo":
            print("\nNext steps:")
            print(f"  1. Open {url}/login and sign in with ADMIN_EMAIL / ADMIN_PASSWORD from {CONFIG}.")
            print(f"  2. To enable real AI models, edit {CONFIG} (see docs/providers.md) and run: ./install.sh stop && ./install.sh")
    print("\nStop with ./install.sh stop  (also: ./install.sh status | ./install.sh update)")


def run_doctor():
    _, checks, missing = inspect_native()
    d_state, d_detail = docker_status()
    print("Artoday environment check (doctor):")
    for item in checks:
        name = item["name"]
        status = item["status"]
        if status == "ok":
            ver = f"{item['found']} " if item["found"] else ""
            print(f"  [OK]       {name:<13} {ver}({item['path']})")
        elif status == "missing":
            need = f"need {item['need']}" if item["need"] else "not found"
            extra = " (or valkey-server)" if name == "redis-server" else ""
            print(f"  [MISSING]  {name:<13} {need}{extra}")
        elif status == "mariadb":
            print(f"  [WRONG DB] {name:<13} found MariaDB at {item['path']} — MySQL {item['need']} required")
        elif status == "outdated":
            print(f"  [OUTDATED] {name:<13} {item['found']} ({item['path']}) — need {item['need']}")
        else:
            detail = f"{item['found']} " if item["found"] else ""
            loc = f"({item['path']}) " if item["path"] else ""
            print(f"  [ERROR]    {name:<13} {detail}{loc}— need {item['need'] or 'working binary'}")

    print("\nDocker fallback:")
    if d_state == "ready":
        print(f"  [OK]       {d_detail} (daemon running — './install.sh auto' or './install.sh docker' is ready)")
    elif d_state == "starting":
        print("  [STARTING] Docker Desktop is still starting or unreachable (wait for 'Engine running' or check 'docker context ls')")
    elif d_state == "stopped":
        print("  [STOPPED]  Docker is installed, but the daemon is not running (start Docker Desktop / Colima / OrbStack)")
    elif d_state == "permission":
        print("  [ERROR]    Docker socket permission denied for current user")
    elif d_state == "no-compose":
        print(f"  [MISSING]  Docker Compose v2 unavailable ({d_detail})")
    else:
        print("  [MISSING]  Docker not installed")

    if CONFIG.is_file():
        print_config_audit(read_env(CONFIG), is_docker=(STATE / "compose-project").exists(),
                           heading="Existing installation configuration:")

    if missing:
        print("\nHow to fix native prerequisites:")
        for hint in native_fix_hints(checks):
            print(f"  {hint}")
        if d_state == "ready":
            print("  Or install with Docker right now: ./install.sh auto")
        elif d_state in ("stopped", "starting"):
            print("  Or start Docker and run: ./install.sh auto")
        raise InstallerError("Missing prerequisites: " + ", ".join(missing) + ". See INSTALL.md")
    print("\nReady for native installation. Run './install.sh' (or './install.sh dev' for hot reload).")


def main():
    parser = argparse.ArgumentParser(
        description=__doc__,
        epilog="Use auto for a new installation, dev for native frontend hot reload, "
               "doctor to check tools, or update to rebuild a stopped installation. See INSTALL.md.",
    )
    parser.add_argument("action", nargs="?", default="start",
                        choices=["start", "auto", "docker", "dev", "stop", "status", "doctor", "update"])
    action = parser.parse_args().action
    if sys.version_info < (3, 9):
        raise InstallerError("Python 3.9 or later is required")
    if action == "doctor":
        run_doctor()
        return

    os.umask(0o077)
    STATE.mkdir(mode=0o700, exist_ok=True)
    if STATE.is_symlink() or STATE.stat().st_uid != os.getuid():
        raise InstallerError("Expected a private .artoday directory owned by the current user")
    STATE.chmod(0o700)
    lock = (STATE / "lock").open("a")

    def acquire():
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except BlockingIOError:
            return False

    dev = action == "dev"
    if dev and (STATE / "compose-project").exists():
        raise InstallerError("Development mode is native only. Use a separate checkout for a Docker installation")
    if not acquire():
        if (STATE / "compose-project").exists():
            raise InstallerError("Another Compose operation is in progress")
        if action == "stop":
            STOP.touch()
            wait_for([], acquire, "shutdown", 180)
            print("Stopped. Your data is in", STATE)
            return
        if action == "update":
            raise InstallerError("Finish running tasks and run ./install.sh stop before updating")
        if READY.exists() and healthy(READY.read_text()):
            if dev and not DEV.exists():
                raise InstallerError("Native preview is running. Finish tasks and run ./install.sh stop before dev")
            if action == "docker":
                raise InstallerError("This folder has a native installation. Use a separate checkout for Docker")
            report()
            return
        raise InstallerError("Install or startup already in progress.", show_log=True)
    if (STATE / "compose-project").exists():
        compose(action)
        return
    if action == "docker" and CONFIG.exists():
        raise InstallerError("This folder has a native installation. Use a separate checkout for Docker.")
    if action == "docker":
        compose(action)
        return
    if action == "auto" and not CONFIG.exists():
        _, _, missing_auto = inspect_native()
        if missing_auto:
            if not shutil.which("docker"):
                raise InstallerError("Install Docker Compose or these native dependencies: " +
                                     ", ".join(missing_auto) + ". See INSTALL.md")
            print("Native prerequisites incomplete (" + ", ".join(missing_auto) + "); switching to Docker Compose...",
                  flush=True)
            compose(action, fallback_missing=missing_auto)
            return
    if action in ("status", "stop"):
        print("Stopped")
        if action == "status":
            if CONFIG.is_file():
                print_config_audit(read_env(CONFIG), is_docker=False)
                print("\nStart with ./install.sh")
            sys.exit(1)
        return

    print("[1/4] Checking native tools...", flush=True)
    tools, checks, missing = inspect_native()
    if missing:
        lines = ["Missing prerequisites: " + ", ".join(missing) + ". See INSTALL.md"]
        lines.extend(native_fix_hints(checks))
        d_state, _ = docker_status()
        if not dev and not CONFIG.exists():
            if d_state == "ready":
                lines.append("Docker with Compose v2 is ready — run './install.sh auto' (or './install.sh docker') to install with Docker instead.")
            elif d_state in ("stopped", "starting"):
                lines.append("Or start Docker and run './install.sh auto' to install with Docker instead.")
        raise InstallerError("\n".join(lines))
    READY.unlink(missing_ok=True)
    STOP.unlink(missing_ok=True)
    DEV.unlink(missing_ok=True)
    cfg = prepare()
    for warn in audit_config(cfg, is_docker=False)["warnings"]:
        print(f"Warning: {warn}", flush=True)
    if dev or action == "update" or not all(p.exists() for p in (
        STATE / "server", WEB / "dist/index.html", WEB / "node_modules/vite/package.json"
    )):
        print("[2/4] Building backend and web studio...", flush=True)
        build(dev)
    else:
        print("[2/4] Reusing existing backend and web build...", flush=True)
    print("[3/4] Starting private MySQL, Redis, API and web studio...", flush=True)
    with LOG.open("a") as log:
        proc = sp.Popen([sys.executable, __file__, "_serve", str(lock.fileno()), "dev" if dev else "preview"],
                        pass_fds=(lock.fileno(),), stdin=sp.DEVNULL, stdout=log, stderr=log,
                        start_new_session=True)
    print("[4/4] Waiting for health check and login page...", flush=True)
    try:
        wait_for([proc], READY.is_file, "Artoday services", 210)
    except BaseException:
        STOP.touch()
        raise
    report()


if __name__ == "__main__":
    if sys.argv[1:2] == ["_serve"]:
        # Keep the inherited flock open for the lifetime of all child services.
        fcntl.flock(int(sys.argv[2]), fcntl.LOCK_EX | fcntl.LOCK_NB)
        serve(native_tools()[0], sys.argv[3] == "dev")
    else:
        try:
            main()
        except InstallerError as exc:
            msg = f"Artoday: {exc}"
            if exc.show_log and LOG.is_file() and LOG.stat().st_size > 0:
                msg += f"\nRuntime log: {LOG}"
            sys.exit(msg)
        except (OSError, RuntimeError, sp.SubprocessError) as exc:
            msg = f"Artoday: {exc}"
            if LOG.is_file() and LOG.stat().st_size > 0:
                msg += f"\nRuntime log: {LOG}"
            sys.exit(msg)
