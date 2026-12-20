"""Prepare the fixed, public reference library. No account or database writes."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import tarfile
import tempfile
import urllib.request
import shutil

REV = "513f26a2eb6782da95857551e83ba4f60a861e10"
SHA256 = "14943ef184a41887ceb851819f88b25e236e8f57b485783bb6087d0efd40e10f"
ROOT = Path(__file__).resolve().parents[1] / "frontend" / "public" / "references"
TARGET = ROOT / REV[:8]
SOURCES = {"real": ("data.js", 1407), "anime": ("data-anime.js", 1320),
           "portrait": ("data-portrait.js", 1499)}
CATEGORY = {"春": "春季", "夏": "夏季", "秋": "秋季", "冬": "冬季", "ランジェリー": "内衣",
            "パーティ": "礼服", "水着": "泳装", "セクシー": "个性穿搭"}


def check_webp(name, head, size):
    if head[:4] != b"RIFF" or head[8:16] != b"WEBPVP8 " or size != int.from_bytes(head[4:8], "little") + 8:
        raise ValueError("Invalid WebP " + str(name))


def unpack(archive, dest):
    digest = hashlib.sha256()
    with archive.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != SHA256:
        raise ValueError("Unexpected reference archive digest. Check the pinned source before updating.")
    texts = {}
    sizes = {}
    with tarfile.open(archive, "r|gz") as tar:
        for member in tar:
            if not member.isfile() or not member.name.startswith("nvzhuang-" + REV + "/"):
                continue
            path = member.name.split("/", 1)[1]
            if path in {"LICENSE", "index.html", *(s[0] for s in SOURCES.values())}:
                texts[path] = tar.extractfile(member).read().decode("utf-8")
                continue
            if not re.fullmatch(r"assets/(?:(?:anime/)?(?:img|thumbs)|portrait/thumbs)/[a-zA-Z0-9-]+\.webp", path):
                continue
            name = path[len("assets/"):]
            data = tar.extractfile(member).read()
            check_webp(name, data, len(data))
            sizes[name] = struct.unpack("<HH", data[26:30])
            out = dest / name
            out.parent.mkdir(exist_ok=True, parents=True)
            out.write_bytes(data)

    aliases = re.search(r"const EN2ZH\s*=\s*\{(.*?)\};", texts["index.html"], re.S)[1]
    zh = dict(re.findall(r"'([^']+)'\s*:\s*'([^']+)'", aliases))
    zh.update({"denim": "牛仔", "polka-dot": "波点"})
    for group, (file, count) in SOURCES.items():
        # Read JSON data only. Never execute code from the source archive.
        rows = json.loads(re.search(r"const D(?:_ANIME|_PORTRAIT)?\s*=\s*(\[.*?\]);", texts[file], re.S)[1])
        if len({r["id"] for r in rows}) != count or len(rows) != count:
            raise ValueError("Incomplete or duplicate collection " + group)
        catalog = []
        for row in rows:
            code = row["id"]
            preview = ("" if group == "real" else group + "/") + "thumbs/" + code + ".webp"
            image = preview if group == "portrait" else preview.replace("thumbs/", "img/")
            if row["サムネ"] != preview or row["画像"] != image or preview not in sizes or image not in sizes:
                raise ValueError("Missing or mismatched asset " + preview)
            words = row["キーワード"]
            if group == "portrait":
                category = row["hairZh"]
                label = row["styleZh"] or category + " · " + row["secZh"]
                section = row["sec"]
            else:
                category = CATEGORY[row["カテゴリ"]]
                label = " ".join(dict.fromkeys(zh.get(w, w) for w in words.split()))
                section = ""
            catalog.append([code, category, label, words, section, *sizes[image]])
        (dest / (group + ".json")).write_text(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(group, len(catalog))
    notice = ("服装与插画参考图库及中文关键词\nhttps://github.com/paipiange/nvzhuang/tree/" + REV
              + "\n\nAI 人物与造型参考图（仅预览尺寸）\nあぎ @agi_aibusi · CC0 1.0\n"
              + "https://ai-portrait-gallery.pages.dev/\nhttps://creativecommons.org/publicdomain/zero/1.0/\n\n")
    (dest / "NOTICE.txt").write_text(notice + texts["LICENSE"], encoding="utf-8")


def verify(folder):
    for group, (_, count) in SOURCES.items():
        rows = json.loads((folder / (group + ".json")).read_text(encoding="utf8"))
        if len(rows) != count or len({r[0] for r in rows}) != count:
            raise ValueError("Incomplete collection " + group)
        root = folder if group == "real" else folder / group
        for code, *_ in rows:
            if not re.fullmatch(r"[a-zA-Z0-9-]+", code):
                raise ValueError("Invalid reference ID")
            for kind in (["thumbs"] if group == "portrait" else ["thumbs", "img"]):
                path = root / kind / (code + ".webp")
                with path.open("rb") as stream:
                    check_webp(path, stream.read(16), path.stat().st_size)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, help="Local copy of the pinned GitHub tar.gz")
    args = parser.parse_args()
    if TARGET.exists():
        if not (TARGET / "NOTICE.txt").is_file():
            raise RuntimeError(f"Missing attribution in {TARGET}")
        verify(TARGET)
        print("Reference library is ready:", TARGET)
        return
    ROOT.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=ROOT.parents[1]) as tmp:
        archive = args.archive
        if not archive:
            archive = Path(tmp) / "references.tgz"
            url = "https://codeload.github.com/paipiange/nvzhuang/tar.gz/" + REV
            with urllib.request.urlopen(url, timeout=90) as source, archive.open("wb") as dest:
                shutil.copyfileobj(source, dest)
        staging = Path(tmp) / "library"
        staging.mkdir()
        unpack(archive, staging)
        staging.rename(TARGET)


if __name__ == "__main__":
    main()
