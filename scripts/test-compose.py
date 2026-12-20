"""Exercise a disposable local Compose install with no provider keys."""
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
origin = f"http://127.0.0.1:{port}"
project = "artoday-test-" + secrets.token_hex(6)
env = {key: value for key, value in os.environ.items()
       if key in {"HOME", "PATH", "USER", "SSH_AUTH_SOCK", "XDG_RUNTIME_DIR"} or key.startswith("DOCKER_")}
env["WEB_PORT"] = str(port)


def compose(*args, capture=False):
    return subprocess.run(
        ["docker", "compose", "--env-file", os.devnull, "-p", project, "-f", "docker-compose.yml", *args],
        cwd=ROOT, env=env, text=True, check=True, stdout=subprocess.PIPE if capture else None,
    ).stdout


def get(path):
    with urlopen(origin + path, timeout=20) as response:
        return response.read()


def api(path, data=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    body = None if data is None else json.dumps(data).encode()
    with urlopen(Request(origin + "/api/" + path, body, headers), timeout=45) as response:
        return json.load(response)["data"]


def test_install():
    compose("up", "-d", "--build", "--wait", "--wait-timeout", "180")
    assert json.loads(get("/api/health"))["ok"]
    assert b'id="root"' in get("/login")
    logs = compose("logs", "--no-color", "backend", capture=True)
    match = re.search(r"first account admin@localhost with password (\S+)", logs)
    assert match, "missing initial account"
    login = api("auth/login", {"email": "admin@localhost", "password": match[1]})
    assert login["user"]["demo_mode"] and login["user"]["admin_studio"] and login["user"]["is_super_admin"]
    token = login["token"]
    pid = api("projects", {"name": "First canvas"}, token)["id"]
    assert b'id="root"' in get("/projects/" + pid)
    assert "mock-image" in json.dumps(api("engine/models", token=token))
    image = api("ai/generate-image", {"prompt": "Paper dragon", "project_id": pid}, token)
    assert image["model"] == "mock-image" and image["url"].startswith("/storage/")
    first = get(image["url"])
    assert first.startswith(b"\x89PNG")
    compose("up", "-d", "--force-recreate", "--no-deps", "--wait", "backend")
    # Recreating the API may change its IP. Wait through the web proxy DNS TTL.
    import time
    for retry in range(12):
        try:
            assert api("projects/" + pid, token=token)["id"] == pid
            break
        except OSError:
            if retry == 11:
                raise
            time.sleep(1)
    assert get(image["url"]) == first
    print("OK: first login, studio, demo image, persisted session, project and file")


if __name__ == "__main__":
    try:
        test_install()
    finally:
        compose("down", "-v", "--rmi", "local")
