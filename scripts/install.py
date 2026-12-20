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


def native_tools():
    # Homebrew keeps versioned MySQL out of PATH. Prefer its LTS builds.
    bins = [Path(prefix) / "opt" / pkg / "bin" for prefix in ("/opt/homebrew", "/usr/local")
            for pkg in ("mysql@8.4", "mysql@8.0")]
    mysqld = next((str(d / "mysqld") for d in bins if (d / "mysqld").is_file()), shutil.which("mysqld"))
    tools = {key: shutil.which(key) for key in ("mysql", "redis-server", "node", "npm", "go", "ffmpeg", "ffprobe")}
    if not mysqld and Path("/usr/sbin/mysqld").is_file():
        mysqld = "/usr/sbin/mysqld"
    tools["mysqld"] = mysqld
    if mysqld and Path(mysqld).with_name("mysql").is_file():
        tools["mysql"] = str(Path(mysqld).with_name("mysql"))
    missing = [key for key, value in tools.items() if not value]
    for cmd, args, pattern, minimum in (
        # Match the engine requirement of the locked pdfjs-dist dependency.
        ("node", ["-v"], r"v(\d+)\.(\d+)", (22, 13)),
        ("go", ["version"], r"go(\d+)\.(\d+)", (1, 24)),
        ("mysqld", ["--version"], r"Ver (\d+)\.(\d+)", (8, 0)),
        ("redis-server", ["--version"], r"v=(\d+)\.(\d+)", (7, 0)),
    ):
        if tools[cmd]:
            try:
                version = sp.check_output([tools[cmd], *args], text=True, stderr=sp.STDOUT, timeout=10)
            except (OSError, sp.SubprocessError):
                missing.append(cmd + " (not working)")
                continue
            m = re.search(pattern, version)
            if not m or "MariaDB" in version or tuple(map(int, m.groups())) < minimum:
                missing.append(f"{cmd} >= {minimum[0]}.{minimum[1]}")
    if os.geteuid() == 0:
        missing.append("non-root user")
    return tools, missing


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
        raise RuntimeError("Refusing symlink for installer credentials")
    if not CONFIG.is_file():
        if (STATE / "mysql").exists() or (STATE / "compose-project").exists():
            raise RuntimeError("Missing .artoday/.env. Restore it from backup.")
        with CONFIG.open("x") as out:
            out.write(f"APP_KEY={secrets.token_hex(32)}\nADMIN_EMAIL=admin@localhost\n"
                      f"ADMIN_PASSWORD={secrets.token_urlsafe(18)}\nDB_PASSWORD={secrets.token_hex(24)}\n"
                      f"MYSQL_LOCAL_ROOT={secrets.token_hex(32)}\n"
                      f"REDIS_PASSWORD={secrets.token_hex(24)}\nADMIN_STUDIO=true\n")
    cfg = {}
    for line in CONFIG.read_text().splitlines():
        key, _, value = line.partition("=")
        cfg[key.strip()] = value.strip()
    if not all(cfg.get(key) for key in ("APP_KEY", "DB_PASSWORD", "REDIS_PASSWORD", "ADMIN_PASSWORD")):
        raise RuntimeError("Incomplete .artoday/.env. Restore the original credentials.")
    if any(not re.fullmatch("[a-f0-9]{48}", cfg[key]) for key in ("DB_PASSWORD", "REDIS_PASSWORD")):
        raise RuntimeError("Invalid local database credentials")
    if not re.fullmatch("[a-f0-9]{64}", cfg.get("MYSQL_LOCAL_ROOT", "")):
        raise RuntimeError("Invalid local MySQL configuration")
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
                raise RuntimeError(f"{Path(child.args[0]).name} exited while starting {label}")
        try:
            if check():
                return
        except (OSError, ValueError):
            pass
        time.sleep(0.25)
    raise RuntimeError("Timed out waiting for " + label)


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
                    raise RuntimeError("Web build missing")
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


def compose(action):
    # Use a saved, distinct project and never forward host model credentials.
    marker = STATE / "compose-project"
    env = {k: v for k, v in os.environ.items()
           if k in ("PATH", "HOME", "USER", "SSH_AUTH_SOCK", "XDG_RUNTIME_DIR") or k.startswith("DOCKER_")}
    if not shutil.which("docker"):
        raise RuntimeError("Docker with Compose v2 is required for this mode")
    sp.run(["docker", "compose", "version"], env=env, check=True)
    if action not in ("stop", "status"):
        sp.run(["docker", "info"], env=env, stdout=sp.DEVNULL, check=True)
    if not marker.exists():
        prepare()
        marker.write_text("artoday-local-" + secrets.token_hex(6))
    project = marker.read_text()
    if not re.fullmatch("artoday-local-[a-f0-9]{12}", project):
        raise RuntimeError("Invalid Compose project marker")
    cmd = ["docker", "compose", "--env-file", str(CONFIG), "-f", "docker-compose.yml", "-p", project]
    if action == "stop":
        sp.run([*cmd, "stop"], env=env, check=True)
        READY.unlink(missing_ok=True)
        return
    active = sp.check_output([*cmd, "ps", "-q", "frontend"], env=env).strip()
    if active:
        if action == "update":
            raise RuntimeError("Stop this installation before updating")
        if not READY.exists() or not healthy(READY.read_text()):
            raise RuntimeError("Studio is starting or unavailable. Check Docker logs locally.")
        report()
        return
    if action == "status":
        sys.exit("Stopped")
    prepare()
    port = web_port()
    env["WEB_PORT"] = str(port)
    existing = sp.check_output([*cmd, "ps", "-a", "-q", "frontend"], env=env).strip()
    build_flag = "--build" if not existing or action == "update" else "--no-build"
    sp.run([*cmd, "up", "-d", build_flag, "--wait", "--wait-timeout", "180"], env=env, check=True)
    url = f"http://{LOCAL}:{port}"
    if not healthy(url):
        raise RuntimeError("Studio health check failed")
    READY.write_text(url)
    report()


def report():
    url = READY.read_text()
    if DEV.exists():
        print("Development mode. Frontend changes reload automatically. Restart dev after Go changes.")
    print(f"Artoday ready: {url}/login")
    print(f"Initial login: ADMIN_EMAIL and ADMIN_PASSWORD in {CONFIG}")
    print("Stop with ./install.sh stop")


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
        raise RuntimeError("Python 3.9 or later is required")
    if action == "doctor":
        _, missing = native_tools()
        if missing:
            raise RuntimeError("Missing prerequisites: " + ", ".join(missing) + ". See INSTALL.md")
        print("Ready for native installation")
        return

    os.umask(0o077)
    STATE.mkdir(mode=0o700, exist_ok=True)
    if STATE.is_symlink() or STATE.stat().st_uid != os.getuid():
        raise RuntimeError("Expected a private .artoday directory owned by the current user")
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
        raise RuntimeError("Development mode is native only. Use a separate checkout for a Docker installation")
    if not acquire():
        if (STATE / "compose-project").exists():
            raise RuntimeError("Another Compose operation is in progress")
        if action == "stop":
            STOP.touch()
            wait_for([], acquire, "shutdown", 180)
            print("Stopped. Your data is in", STATE)
            return
        if action == "update":
            raise RuntimeError("Finish running tasks and run ./install.sh stop before updating")
        if READY.exists() and healthy(READY.read_text()):
            if dev and not DEV.exists():
                raise RuntimeError("Native preview is running. Finish tasks and run ./install.sh stop before dev")
            if action == "docker":
                raise RuntimeError("This folder has a native installation. Use a separate checkout for Docker")
            report()
            return
        raise RuntimeError(f"Install or startup already in progress. See {LOG}")
    if (STATE / "compose-project").exists():
        compose(action)
        return
    if action == "docker" and CONFIG.exists():
        raise RuntimeError("This folder has a native installation. Use a separate checkout for Docker.")
    if action == "docker" or (action == "auto" and not CONFIG.exists() and native_tools()[1]):
        if not shutil.which("docker"):
            raise RuntimeError("Install Docker Compose or these native dependencies: " +
                               ", ".join(native_tools()[1]) + ". See INSTALL.md")
        compose(action)
        return
    if action in ("status", "stop"):
        print("Stopped")
        if action == "status":
            sys.exit(1)
        return

    tools, missing = native_tools()
    if missing:
        raise RuntimeError("Missing prerequisites: " + ", ".join(missing) + ". See INSTALL.md")
    READY.unlink(missing_ok=True)
    STOP.unlink(missing_ok=True)
    DEV.unlink(missing_ok=True)
    prepare()
    if dev or action == "update" or not all(p.exists() for p in (
        STATE / "server", WEB / "dist/index.html", WEB / "node_modules/vite/package.json"
    )):
        build(dev)
    print("Starting private MySQL, Redis, API and studio...", flush=True)
    with LOG.open("a") as log:
        proc = sp.Popen([sys.executable, __file__, "_serve", str(lock.fileno()), "dev" if dev else "preview"],
                        pass_fds=(lock.fileno(),), stdin=sp.DEVNULL, stdout=log, stderr=log,
                        start_new_session=True)
    try:
        wait_for([proc], READY.is_file, "startup", 210)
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
        except (OSError, RuntimeError, sp.SubprocessError) as exc:
            sys.exit(f"Artoday: {exc}. Runtime log: {LOG}")
