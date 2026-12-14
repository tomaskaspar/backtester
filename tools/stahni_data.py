"""
Stáhne skutečná data futures NQ a ES (Yahoo Finance: NQ=F, ES=F) do složky data/.

Yahoo dává zdarma:
  - M1 jen za posledních ~30 dní
  - M5 za posledních ~60 dní
  - H1 za poslední ~2 roky
  - D1 od roku 2000 (celá historie)

Skript data PŘIDÁVÁ k tomu, co už máš staženo (duplicity se odstraní).
Když ho spustíš aspoň jednou týdně, M1 historie ti postupně roste bez mezer.

Použití:  python tools/stahni_data.py            (NQ i ES)
          python tools/stahni_data.py NQ         (jen NQ)
Výstup:   data/NQ_M1.csv, data/NQ_M5.csv, data/NQ_H1.csv, data/ES_...
"""
import csv
import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timezone

SYMBOLS = {"NQ": "NQ=F", "ES": "ES=F", "MNQ": "MNQ=F", "MES": "MES=F", "YM": "YM=F", "GC": "GC=F"}
# (název TF, interval Yahoo, kolik dní zpět, max. dní na jeden požadavek)
FRAMES = [("M1", "1m", 29, 7), ("M5", "5m", 59, 59), ("H1", "1h", 729, 729), ("D1", "1d", 9600, 9600)]
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
UA = {"User-Agent": "Mozilla/5.0"}


def fetch(ticker, interval, p1, p2):
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(ticker)}"
           f"?interval={interval}&period1={p1}&period2={p2}&includePrePost=true")
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
                d = json.load(r)
            res = d["chart"]["result"]
            if not res:
                raise RuntimeError(d["chart"].get("error"))
            res = res[0]
            ts = res.get("timestamp") or []
            q = res["indicators"]["quote"][0]
            rows = {}
            for i, t in enumerate(ts):
                o, h, l, c = q["open"][i], q["high"][i], q["low"][i], q["close"][i]
                if None in (o, h, l, c):
                    continue
                v = q.get("volume", [0] * len(ts))[i] or 0
                rows[int(t)] = (o, h, l, c, v)
            return rows
        except Exception as e:  # noqa: BLE001
            if attempt == 2:
                print(f"    ! chyba: {e}")
                return {}
            time.sleep(2 + attempt * 3)


def load_existing(path):
    rows = {}
    if not os.path.exists(path):
        return rows
    with open(path, newline="", encoding="utf-8") as f:
        rd = csv.reader(f)
        next(rd, None)
        for r in rd:
            try:
                t = int(datetime.strptime(r[0], "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc).timestamp())
                rows[t] = tuple(float(x) for x in r[1:6])
            except (ValueError, IndexError):
                pass
    return rows


def save(path, rows):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["time", "open", "high", "low", "close", "volume"])
        for t in sorted(rows):
            o, h, l, c, v = rows[t]
            ts = datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
            w.writerow([ts, f"{o:.2f}", f"{h:.2f}", f"{l:.2f}", f"{c:.2f}", int(v)])


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
    want = [s.upper() for s in sys.argv[1:]] or ["NQ", "ES"]
    os.makedirs(OUT_DIR, exist_ok=True)
    now = int(time.time())
    for sym in want:
        if sym not in SYMBOLS:
            print(f"Neznámý symbol {sym}. Dostupné: {', '.join(SYMBOLS)}")
            continue
        print(f"== {sym} ({SYMBOLS[sym]}) ==")
        for tf, interval, days, chunk in FRAMES:
            path = os.path.join(OUT_DIR, f"{sym}_{tf}.csv")
            rows = load_existing(path)
            before = len(rows)
            start = now - days * 86400
            p1 = start
            while p1 < now:
                p2 = min(now, p1 + chunk * 86400)
                rows.update(fetch(SYMBOLS[sym], interval, p1, p2))
                p1 = p2
                time.sleep(0.4)
            if rows:
                save(path, rows)
                first = datetime.fromtimestamp(min(rows), timezone.utc).strftime("%d.%m.%Y")
                last = datetime.fromtimestamp(max(rows), timezone.utc).strftime("%d.%m.%Y %H:%M")
                print(f"  {tf}: {len(rows):>7} barů (+{len(rows) - before} nových)  {first} -> {last} UTC  -> {os.path.relpath(path)}")
            else:
                print(f"  {tf}: nic nestaženo")
    print("\nHotovo. V aplikaci: ☰ Session -> Data -> Trh NQ/ES -> Importovat CSV… a vyber soubor ze složky data.")


if __name__ == "__main__":
    import urllib.parse  # noqa: F401
    main()
