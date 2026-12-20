"""Mirror the pinned pose index, white models, depth maps and thumbnails locally.

Opt-in (`npm run references:poses`): the pose images are published for study only
and may not be used commercially (see the NOTICE.txt written next to them). Run this
only if your use complies with that licence."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import urllib.request

REV = "8b6243fb8d5329f4ed12efa1b1f1137908d49c92"
SHA256 = "0cd5a81cec6b438b53d7d5b369f2cc2a8f6a0f050a8e5ea0d7dec1ea3420133c"
BASE = f"https://raw.githubusercontent.com/anhao/ai-pose-gallery-zh/{REV}/"
# SHA-256 of sorted paths and Git blob IDs for all four representations per pose.
FILES_SHA256 = "76740178cbf50968a1a3b2a2c8eb75542ecbffee69800784cf0318e7495c6a8f"
ROOT = Path(__file__).resolve().parents[1] / "frontend" / "public" / "references"
TARGET = ROOT / REV[:8]
GROUPS = {"full_single": "全身", "upper80v2": "半身", "full_sexy": "全身 · 18+", "pair60": "双人 · 18+"}


def prepare(data):
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError("Unexpected pose index digest")
    rows = []
    for item in json.loads(data):
        code = item["id"]
        match = re.fullmatch(r"(full_single|upper80v2|full_sexy|pair60)_P\d+_(front|diag|side|high|low)", code)
        if not match or item["原图"] != f"img/{code}.png" or item["缩略图"] != f"thumbs/{code}.jpg":
            raise ValueError("Invalid pose " + code)
        category = GROUPS[match[1]]
        if match[1] == "upper80v2" and item["分类"] != "可爱系":
            category += " · 18+"
        title = item["姿势名称"] + " · " + item["角度"]
        rows.append([code, category, title, item["分类"], item["角度"], 0, 0])
    if len(rows) != 1439 or len({r[0] for r in rows}) != 1439:
        raise ValueError("Incomplete pose index")
    rows.sort(key=lambda row: ("18+" in row[1], row[1].startswith("半身")))
    return rows


def paths(rows):
    for code, *_ in rows:
        yield f"img/{code}.png"
        yield f"thumbs/{code}.jpg"
        for folder in ("img", "thumbs"):
            yield f"{folder}/depth/{code}.webp"


def digest(files):
    lines = "".join(f"{name} {sha}\n" for name, sha in sorted(files.items()))
    return hashlib.sha256(lines.encode()).hexdigest()


def local_files(names, folder):
    files = {}
    for name in names:
        path = folder / name
        if path.is_file():
            content = path.read_bytes()
            files[name] = hashlib.sha1(f"blob {len(content)}\0".encode() + content).hexdigest()
    return files


def sync(names, folder, source):
    current = local_files(names, folder)
    if digest(current) == FILES_SHA256:
        return
    if source:
        expected = local_files(names, source)
    else:
        url = f"https://api.github.com/repos/anhao/ai-pose-gallery-zh/git/trees/{REV}?recursive=1"
        with urllib.request.urlopen(url, timeout=60) as response:
            expected = {entry["path"]: entry["sha"] for entry in json.load(response)["tree"]
                        if entry["path"] in names}
    if digest(expected) != FILES_SHA256:
        raise ValueError("Incomplete or invalid pose source")
    missing = [name for name in expected if current.get(name) != expected[name]]
    print("Preparing", len(missing), "pose files", flush=True)
    for name in missing:
        path = folder / name
        path.parent.mkdir(exist_ok=True, parents=True)
        if source:
            shutil.copyfile(source / name, path)
    if not source:
        config = "".join(f'url = "{BASE}{name}"\noutput = "{name}"\n' for name in missing)
        subprocess.run(["curl", "--parallel", "--parallel-max", "16", "--retry", "3",
                        "--connect-timeout", "15", "--max-time", "90", "-fsSL", "--config", "-"],
                       input=config.encode(), cwd=folder, check=True)
    if digest(local_files(names, folder)) != FILES_SHA256:
        raise ValueError("Pose file verification failed. Rerun to repair missing or damaged files.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index", type=Path, help="Offline copy of data/pose-zh.json")
    parser.add_argument("--source", type=Path, help="Local mirror containing img/ and thumbs/")
    args = parser.parse_args()
    # Keep interrupted first-time downloads outside public/ so they are resumable.
    folder = TARGET if TARGET.exists() else ROOT.parents[1] / "node_modules" / ".cache" / TARGET.name
    folder.mkdir(parents=True, exist_ok=True)
    cached = folder / "pose-zh.json"
    index = args.index or (args.source / "data/pose-zh.json" if args.source else cached)
    if index.exists() or args.index or args.source:
        data = index.read_bytes()
    else:
        with urllib.request.urlopen(BASE + "data/pose-zh.json", timeout=60) as response:
            data = response.read()
    rows = prepare(data)
    cached.write_bytes(data)
    sync(set(paths(rows)), folder, args.source)
    (folder / "pose.json").write_text(json.dumps(rows, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    (folder / "NOTICE.txt").write_text(
        "AI 姿势参考图库 · 白模及深度图\n原作者 https://x.com/giaaibusi\n"
        "原始站点 https://ai-pose-gallery.pages.dev/\n"
        f"中文索引 https://github.com/anhao/ai-pose-gallery-zh/tree/{REV}\n"
        "图片和原始数据不适用代码的 MIT 许可，仅供学习参考，不得用于商业用途。\n", encoding="utf8")
    if folder != TARGET:
        ROOT.mkdir(parents=True, exist_ok=True)
        folder.rename(TARGET)
    print("poses", len(rows), Counter(row[1] for row in rows))


if __name__ == "__main__":
    main()
