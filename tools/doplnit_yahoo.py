"""
Doplní nejnovější M1 svíčky (za dobu, kterou HistData ještě nevydal) z Yahoo Finance.

HistData vydává data se zpožděním (třeba měsíc). Yahoo má minutové svíčky futures (NQ=F, ES=F)
za posledních ~30 dní. Futures jsou ale o prémii výš než index (HistData = cena indexu), proto se
každý obchodní den posune o rozdíl mezi uzavírací cenou futures a indexu (^NDX / ^GSPC) v 16:00 NY.
Výsledek se připíše na konec data/NQ_M1_<rok>.csv (a ES) – navazuje na HistData bez skoku.

Až HistData data vydá, stahni_dlouha_data.py soubor přepíše skutečnými daty.

Použití:  python tools/doplnit_yahoo.py
"""
import json
import os
import sys
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
DATA = os.path.join(ROOT, "data")
NY = ZoneInfo("America/New_York")
PAIRS = {"NQ": ("NQ%3DF", "%5ENDX"), "ES": ("ES%3DF", "%5EGSPC")}


def chart(ticker, interval, p1, p2):
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}"
           f"?interval={interval}&period1={p1}&period2={p2}&includePrePost=true")
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=60) as r:
                res = json.load(r)["chart"]["result"][0]
            q = res["indicators"]["quote"][0]
            out = {}
            for i, t in enumerate(res.get("timestamp") or []):
                v = (q["open"][i], q["high"][i], q["low"][i], q["close"][i])
                if None not in v:
                    out[t] = v
            return out
        except Exception as e:  # noqa: BLE001
            if attempt == 2:
                raise
            print(f"    ! {e}, zkouším znovu…")
            time.sleep(3)


def last_row(path):
    with open(path, "rb") as f:
        f.seek(0, 2)
        f.seek(max(0, f.tell() - 4096))
        line = f.read().decode("utf-8", "replace").strip().splitlines()[-1]
    p = line.split(",")
    t = int(datetime.strptime(p[0], "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc).timestamp())
    return t, float(p[4])


def trading_day(t):
    """Obchodní den NY (seance od 18:00 předchozího dne)."""
    return (datetime.fromtimestamp(t, NY) + timedelta(hours=6)).date()


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
    now = int(time.time())
    for sym, (fut, idx) in PAIRS.items():
        path = os.path.join(DATA, f"{sym}_M1_{datetime.now(timezone.utc).year}.csv")
        if not os.path.exists(path):
            print(f"{sym}: chybí {path}, nejdřív spusť stahni_dlouha_data.py")
            continue
        t_last, c_last = last_row(path)
        if now - t_last < 3600:
            print(f"{sym}: data jsou aktuální")
            continue
        # minutové futures po 7denních kusech (Yahoo dá max ~30 dní zpět)
        bars = {}
        start = max(t_last + 60, now - 29 * 86400)
        p = start
        while p < now:
            bars.update(chart(fut, "1m", p, min(now, p + 7 * 86400)))
            p += 7 * 86400
        bars = {t: v for t, v in bars.items() if t > t_last and t % 60 == 0 and t + 60 <= now}  # jen celé minuty
        if not bars:
            print(f"{sym}: Yahoo nemá nic nového")
            continue
        # prémie futures nad indexem pro každý obchodní den: close futures v 16:00 NY − close indexu
        daily = chart(idx, "1d", start - 5 * 86400, now)
        prem = {}
        for t, v in daily.items():
            d = datetime.fromtimestamp(t, NY).date()
            close_t = int(datetime(d.year, d.month, d.day, 16, 0, tzinfo=NY).timestamp())
            fb = bars.get(close_t - 60)
            if fb:
                prem[d] = fb[3] - v[3]
        if not prem:
            print(f"{sym}: nepodařilo se spočítat prémii futures, přeskakuji")
            continue
        days = sorted(prem)
        rows = []
        for t in sorted(bars):
            d = trading_day(t)
            # prémie daného dne, jinak nejbližší předchozí (dnešek před uzavírací cenou → včerejší)
            cand = [x for x in days if x <= d]
            pr = prem[cand[-1]] if cand else prem[days[0]]
            o, h, l, c = (x - pr for x in bars[t])
            rows.append((t, o, h, l, c))
        with open(path, "a", newline="", encoding="utf-8") as f:
            for t, o, h, l, c in rows:
                ts = datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
                f.write(f"{ts},{o:.2f},{h:.2f},{l:.2f},{c:.2f}\n")
        first = datetime.fromtimestamp(rows[0][0], timezone.utc).strftime("%d.%m.%Y %H:%M")
        last = datetime.fromtimestamp(rows[-1][0], timezone.utc).strftime("%d.%m.%Y %H:%M")
        gap = rows[0][1] - c_last
        print(f"{sym}: +{len(rows)} svíček z Yahoo ({first} → {last} UTC), prémie {min(prem.values()):.1f}–{max(prem.values()):.1f}, "
              f"skok na navázání {gap:+.2f}")


if __name__ == "__main__":
    main()
