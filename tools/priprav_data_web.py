"""
Připraví svíčková data pro web (GitHub Pages): data/NQ_M1_2024.csv -> data/web/NQ_M1_2024.csv.gz
a seznam data/web/manifest.json. Aplikace otevřená z webu si podle něj sama stáhne, co jí chybí,
takže na novém počítači už není potřeba nic stahovat ani importovat ručně.

Použití:  python tools/priprav_data_web.py
Pak:      git add -A; git commit -m "data"; git push
"""
import gzip
import json
import os
import re
import sys
from datetime import datetime, timezone

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
SRC = os.path.join(ROOT, "data")
OUT = os.path.join(SRC, "web")
NAME = re.compile(r"^([A-Z0-9]+)_M1_(\d{4})\.csv$", re.I)


def last_time(path):
    """Čas posledního řádku CSV (unix UTC)."""
    with open(path, "rb") as f:
        f.seek(0, 2)
        size = f.tell()
        f.seek(max(0, size - 4096))
        line = f.read().decode("utf-8", "replace").strip().splitlines()[-1]
    ts = line.split(",")[0]
    return int(datetime.strptime(ts, "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc).timestamp())


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
    os.makedirs(OUT, exist_ok=True)
    files, total = [], 0
    for name in sorted(os.listdir(SRC)):
        m = NAME.match(name)
        if not m:
            continue
        src = os.path.join(SRC, name)
        dst = os.path.join(OUT, name + ".gz")
        if not os.path.exists(dst) or os.path.getmtime(dst) < os.path.getmtime(src):
            with open(src, "rb") as fi, open(dst, "wb") as raw:
                with gzip.GzipFile(filename=name, mode="wb", fileobj=raw, compresslevel=9, mtime=0) as fo:
                    fo.write(fi.read())
            print(f"  {name} -> {os.path.getsize(dst) / 1e6:.1f} MB")
        size = os.path.getsize(dst)
        total += size
        files.append({"sym": m.group(1).upper(), "year": int(m.group(2)), "file": name + ".gz",
                      "to": last_time(src), "bytes": size})
    # soubory, ke kterým už není CSV, pryč
    keep = {f["file"] for f in files}
    for name in os.listdir(OUT):
        if name.endswith(".gz") and name not in keep:
            os.remove(os.path.join(OUT, name))
    manifest = {"updated": int(datetime.now(timezone.utc).timestamp()), "files": files}
    with open(os.path.join(OUT, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=1)
    print(f"Hotovo: {len(files)} souborů, celkem {total / 1e6:.0f} MB v data/web")


if __name__ == "__main__":
    main()
