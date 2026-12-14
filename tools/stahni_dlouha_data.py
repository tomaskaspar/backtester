"""
Stáhne dlouhou M1 historii (od roku 2010) z HistData.com – zdarma, bez registrace.

  NQ  <- NSXUSD (Nasdaq 100 index)
  ES  <- SPXUSD (S&P 500 index)

Pozor: jde o cenu indexu (CFD), ne o futures kontrakt. Pohyb svíček je prakticky stejný,
jen cenová hladina je o kus níž (futures mají prémii ~0–2 %) a chybí rollové skoky.
HistData má čas v EST bez letního času (UTC-5) – skript ho převede na UTC.

Výstup: data/NQ_M1_2010.csv … data/NQ_M1_2026.csv (jeden soubor na rok, ~20 MB)
Už stažené celé roky se přeskočí, aktuální rok se stáhne znovu (doplní nové měsíce).

Použití:  python tools/stahni_dlouha_data.py              (NQ i ES, od 2010)
          python tools/stahni_dlouha_data.py NQ 2020      (jen NQ, od 2020)
"""
import io
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timedelta, timezone
from http.cookiejar import CookieJar

PAIRS = {"NQ": "nsxusd", "ES": "spxusd"}
BASE = "https://www.histdata.com/download-free-forex-historical-data/?/ascii/1-minute-bar-quotes/"
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
EST = timezone(timedelta(hours=-5))

opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
opener.addheaders = [("User-Agent", "Mozilla/5.0")]


def get(url, data=None, referer=None):
    req = urllib.request.Request(url, data=data)
    if referer:
        req.add_header("Referer", referer)
    for attempt in range(4):
        try:
            with opener.open(req, timeout=180) as r:
                return r.read()
        except Exception as e:  # noqa: BLE001
            if attempt == 3:
                raise
            print(f"    ! {e}, zkouším znovu…")
            time.sleep(3 + attempt * 5)


def download(pair, year, month=None):
    """Stáhne jeden rok (nebo měsíc) přes formulář na stránce HistData. Vrací řádky CSV."""
    path = f"{pair}/{year}" + (f"/{month}" if month else "")
    page = BASE + path
    html = get(page).decode("utf-8", "replace")
    m = re.search(r'name="tk" id="tk" value="([a-f0-9]+)"', html)
    if not m:
        return []
    form = {"tk": m.group(1), "date": str(year), "datemonth": f"{year}{month:02d}" if month else str(year),
            "platform": "ASCII", "timeframe": "M1", "fxpair": pair.upper()}
    raw = get("https://www.histdata.com/get.php", urllib.parse.urlencode(form).encode(), referer=page)
    if not raw or raw[:2] != b"PK":
        return []
    z = zipfile.ZipFile(io.BytesIO(raw))
    name = next(n for n in z.namelist() if n.lower().endswith(".csv"))
    return z.read(name).decode("utf-8", "replace").splitlines()


def convert(lines):
    """'20240101 180000;o;h;l;c;v' (EST) -> {unix_utc: (o,h,l,c)}"""
    rows = {}
    for ln in lines:
        p = ln.split(";")
        if len(p) < 5:
            continue
        try:
            t = datetime.strptime(p[0], "%Y%m%d %H%M%S").replace(tzinfo=EST)
            rows[int(t.timestamp())] = tuple(float(x) for x in p[1:5])
        except ValueError:
            pass
    return rows


def save(path, rows):
    with open(path, "w", newline="", encoding="utf-8") as f:
        f.write("time,open,high,low,close\n")
        for t in sorted(rows):
            o, h, l, c = rows[t]
            ts = datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
            f.write(f"{ts},{o:.2f},{h:.2f},{l:.2f},{c:.2f}\n")


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
    args = [a.upper() for a in sys.argv[1:]]
    syms = [a for a in args if a in PAIRS] or list(PAIRS)
    years = [int(a) for a in args if a.isdigit()]
    y0 = years[0] if years else 2010
    now = datetime.now(timezone.utc)
    os.makedirs(OUT_DIR, exist_ok=True)
    for sym in syms:
        pair = PAIRS[sym]
        print(f"== {sym} ({pair.upper()}, HistData) ==")
        for y in range(y0, now.year + 1):
            path = os.path.join(OUT_DIR, f"{sym}_M1_{y}.csv")
            if y < now.year and os.path.exists(path) and os.path.getsize(path) > 1_000_000:
                print(f"  {y}: už staženo, přeskakuji")
                continue
            rows = {}
            if y < now.year:
                rows.update(convert(download(pair, y)))
            else:  # běžný rok jde stáhnout jen po měsících
                for mo in range(1, now.month + 1):
                    rows.update(convert(download(pair, y, mo)))
                    time.sleep(1)
            if rows:
                save(path, rows)
                a = datetime.fromtimestamp(min(rows), timezone.utc).strftime("%d.%m.%Y")
                b = datetime.fromtimestamp(max(rows), timezone.utc).strftime("%d.%m.%Y")
                print(f"  {y}: {len(rows):>7} svíček  {a} -> {b}  {os.path.getsize(path) / 1e6:.1f} MB")
            else:
                print(f"  {y}: nic")
            time.sleep(1.5)
    print("\nHotovo. V aplikaci: Data -> Trh NQ/ES -> Importovat CSV… (můžeš vybrat víc let najednou).")


if __name__ == "__main__":
    main()
