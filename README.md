# FX Backtester (lokální náhrada FX Replay)

Běží celé v prohlížeči, bez internetu, bez instalace a bez předplatného.
Spuštění: dvojklik na **Spustit.bat** (nebo otevři `index.html` v Chrome/Edge).

## Přihlášení a synchronizace mezi počítači
- Při prvním spuštění se aplikace zeptá na **kód**. „Nemám kód – vytvořit nový“ vygeneruje 8místný kód
  (např. `K7M2-QX9P`) a nahraje tvoje session do cloudu. Kód si ulož – na jiném PC ho zadáš a máš stejné session,
  obchody, kresby i statistiky. Změny se synchronizují samy (zpoždění pár vteřin).
- Kód je zároveň klíč k datům: kdo ho zná, vidí tvoje session. Neposílej ho nikomu.
- Přihlášení / odhlášení kdykoli přes tlačítko **☁** v horní liště přehledu. Bez internetu aplikace normálně funguje
  a změny dorovná po připojení.
- **Svíčky se nesynchronizují** (jsou moc velké). Na novém PC je jednou načti: **🗂 Data → 📁 Načíst celou složku data**
  (složku `data` si přenes přes OneDrive / flashku, nebo ji tam stáhni přes `Stahnout dlouha data.bat`).
- Synchronizace běží přes Firebase (stejný projekt jako TomasFinance). Ve Firestore → **Rules** musí být:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /spaces/{code} {
      allow get, write: if request.auth != null;
      match /transactions/{txId} {
        allow read, write: if request.auth != null;
      }
    }
    match /backtester/{code} {
      allow get, write: if request.auth != null;
      match /sessions/{sid} {
        allow read, write: if request.auth != null;
      }
    }
  }
}
```

## Jak začít
1. Po spuštění se ukáže **Přehled**. Tlačítko **🗂 Data → Importovat CSV…** (nebo „Vygenerovat demo data“ na vyzkoušení).
2. **＋ Nová session**: název, trh (NQ, ES, další), velikost účtu ($10K–$250K nebo vlastní), strategie, začátek
   a **konec session** (Automaticky = poslední dostupná data, nebo vlastní datum) → **Vytvořit a spustit**.
   Hodnota bodu/pipu, tick, spread a komise se nastaví automaticky podle trhu.
3. Krokuj svíčky (`→`), nebo pusť přehrávání (`mezerník`). Budoucí svíčky nevidíš.
4. Obchoduj panelem vpravo: Market / Limit / Stop, SL a TP v pipech, velikost podle rizika v % nebo v lotech.
   Čáry náhledu, SL, TP a čekajících příkazů jde na grafu táhnout myší.
   Náhled pozice: další klik na už zvolený typ (Market/Limit/Stop) ho skryje/ukáže, po zadání obchodu zmizí,
   a když máš vybraný kreslicí nástroj, je vidět jen kříž.
5. Výsledky: záložky Historie (poznámky, export CSV) a Statistiky dole, kompletní analytika přes **⌂ Přehled**.

## Přehled a analytika
- **Přehled**: čas strávený backtestingem (počítá se jen aktivní čas v grafu), přehraný historický čas, čas po dnech,
  počet obchodů, celková win rate, win rate po měsících, obchody podle trhu, poslední session.
- **Session**: všechny session s obdobím, postupem, výsledkem a win rate – **▶ Pokračovat**, Analytika, duplikovat, smazat.
- **Obchody**: všechny obchody napříč session (filtr podle session), včetně R, MAE a MFE.
- **Analytika** (jde otevřít kdykoli i během session, po dokončení se ukáže sama):
  - *Výkonnost*: P/L v čase, zůstatek, win rate, W/L, breakeven obchody a **breakeven práh** (v % účtu),
    průměrné/max RR, ideální RR (MFE), „mohl být zisk/BE“, expectancy, profit factor, ziskové a ztrátové obchody,
    výkonnost podle směru, seance (Asie / Londýn / New York), hodiny, dne, měsíce a kalendář.
  - *Drawdown*: drawdown na equity ($ / %), max. a průměrný drawdown, doba zotavení, četnost,
    MAE histogram v R a drawdown ziskových obchodů.
  - *Simulace*: Monte Carlo – percentily equity, pravděpodobnost zisku, rozdělení výsledků, drawdowny a riziko ruinu.
- **Konec session**: při dosažení konce (vlastní datum nebo konec dat) se otevřené pozice zavřou za trh, čekající
  příkazy se zruší a ukážou se statistiky. Ručně: **⏩ Skok → 🏁 Ukončit session**. U automatického konce jde
  po aktualizaci dat pokračovat dál.
- MAE/MFE se počítají od této verze – starší obchody je nemají (v grafech MAE se neobjeví).

Vše se ukládá automaticky v prohlížeči (session do localStorage, data do IndexedDB).
Data i session jsou vázané na prohlížeč – při smazání dat prohlížeče se smažou.

## Skutečná data NQ / ES (nejjednodušší cesta)
1. Dvojklik na **Stahnout data.bat** – stáhne reálná futures data NQ a ES do složky `data/`:
   - `NQ_M1.csv`, `ES_M1.csv` – minutové svíčky za posledních ~30 dní
   - `NQ_M5.csv`, `ES_M5.csv` – 5min svíčky za ~60 dní
   - `NQ_H1.csv`, `ES_H1.csv` – hodinové svíčky za ~2 roky
   - `NQ_D1.csv`, `ES_D1.csv` – denní svíčky od roku 2000
2. V aplikaci: **☰ Session → Data → Trh NQ → Importovat CSV…** a vyber soubor.
3. **Spouštěj stahování aspoň jednou týdně.** Skript nová data přidává ke starým, takže M1 historie roste.
   V aplikaci pak u dat klikni na **⟳ Aktualizovat** a vyber nový soubor – rozjeté session pokračují tam, kde byly.

Zdroj je Yahoo Finance (kontinuální kontrakt NQ=F / ES=F, čas v UTC). Delší M1 historii zdarma Yahoo nedává –
na roky zpět potřebuješ export z NinjaTraderu / TradingView (viz níže).

## Dlouhá M1 historie od roku 2010 (zdarma)
Dvojklik na **Stahnout dlouha data.bat** – stáhne z HistData.com minutové svíčky Nasdaq 100 (→ `NQ_M1_2010.csv` …)
a S&P 500 (→ `ES_M1_2010.csv` …), jeden soubor na rok (~20 MB, ~340 tis. svíček). Už stažené roky se přeskočí.
- Je to cena **indexu (CFD)**, ne futures: svíčky a pohyb jsou prakticky stejné, jen cena je o kus níž (futures mají prémii)
  a nejsou tam rollové skoky. Na backtest price action ideální.
- Import nejjednodušeji: **🗂 Data → 📁 Načíst celou složku data…** a vyber složku `C:\fxreplay\data`.
  Všechny roky NQ se spojí do jedné sady, ES do druhé (soubory bez roku v názvu se ignorují). Demo data stejného trhu
  se smažou a jejich session se přepojí na skutečná data. Po dalším stažení stačí složku načíst znovu – sada se doplní.
- Celých 16 let NQ (5,3 mil. svíček) se načte asi za 10 s a bere ~450 MB paměti – Chrome to zvládne.

## Kde vzít data zdarma
- **NQ / ES:** export M1 z NinjaTrader 8 (Tools → Historical Data → Export) nebo TradingView export grafu.
  Zdarma jako náhrada: Dukascopy CFD `USATECH.IDX` (≈ NQ) a `USA500.IDX` (≈ ES), případně export US100/US500 z MT5 u brokera.
  Při importu zvol trh NQ/ES – hodnota bodu (NQ 20 $, ES 50 $), tick 0.25 a komise se nastaví samy.
- **HistData.com** – M1 data forex párů po letech (formát „Generic ASCII“). Můžeš vybrat víc souborů najednou.
- **Dukascopy** – Historical Data Export (nutná registrace), stáhni jako CSV, BID, M1.
- **MetaTrader 5** – Zobrazení → Symboly → Bary → vyber M1 → Exportovat.
- **TradingView** – export dat grafu (placená funkce).

Nejlepší je importovat **M1** – vyšší timeframy (M5 … W1) se dopočítají a v replayi pak vidíš
i tvořící se svíčku vyššího TF. Čas se bere tak, jak je v souboru; „Posun času“ při importu ho posune (např. −2 pro GMT+2 data z MT).

## Jak se simulují obchody
- Data jsou brána jako BID, ASK = BID + spread. Long vstupuje na ASK a vystupuje na BID, short obráceně.
- SL/TP a čekající příkazy se vyhodnocují na každém základním baru (M1). Při mezeře (gap) přes SL se zavře za otevírací cenu.
- Pokud v jednom baru zasáhne SL i TP, počítá se konzervativně SL.
- P/L = pohyb v pipech × hodnota pipu za lot × loty − komise. Hodnotu pipu nastavíš při tvorbě session
  (EURUSD = 10 $, USDJPY ≈ 6.5 $, XAUUSD s pipem 0.1 = 10 $).

## Zkratky
`→` další svíčka · `Shift+→` +1 základní bar · `mezerník` play/pauza · `1–8` timeframe
`H` horizontála · `T` trend · `R` paprsek · `B` obdélník · `F` fibo · `L` long pozice · `S` short pozice · `V` kurzor · `M` magnet · `Del` smazat kresbu · `A` auto měřítko
Kolečko = zoom, tažení grafu = posun, tažení cenové/časové osy = měřítko, dvojklik na cenovou osu = auto.

## Kreslení a panely
- **Shift** při kreslení trendovky/paprsku = čára přesně vodorovně s prvním bodem.
- **Ctrl** držený při kreslení = dočasný magnet (přichytí bod k open/high/low/close svíčky – na knot nebo tělo).
- **Long/Short pozice** (`L` / `S`): klikni do grafu, tahej za čtverečky (vstup, SL, TP, pravý okraj) nebo celý box.
  Když je nákres vybraný, tiket vpravo se sám vyplní (směr, typ Market/Limit/Stop, vstup, SL, TP) – stačí kliknout na zadání příkazu.
- Pravý panel i spodní panel jdou zvětšit/zmenšit tažením za okraj, dvojklik na okraj panel skryje/zobrazí. Velikost se pamatuje.

## Čas a skoky na seance
- Vpravo nahoře je **aktuální čas replaye** (konec poslední odehrané svíčky) a výběr časového pásma
  (New York, Chicago, Londýn, Praha, Tokio, UTC). Pásmo platí pro celý graf, historii i zadávání dat; letní/zimní čas se řeší sám.
- Barevné štítky vedle ukazují, které seance jsou právě otevřené (Asie, Londýn, New York, RTH = NY cash 9:30–16:00).
- **⏩ Skok ▾**: Asijská / Londýnská / Newyorská seance, NY open 9:30, NY close 16:00, nový obchodní den CME (18:00 NY),
  +1 h, +4 h, další obchodní den, nebo konkrétní datum a čas. U každé položky vidíš, kdy přesně to bude.
  Přeskočí se těsně před začátek – první svíčka seance se ukáže dalším krokem. Příkazy se cestou normálně vyhodnocují.
- **H4, D1 a W1 se řídí obchodním dnem**, ne půlnocí: u futures (NQ, ES…) začíná den v 18:00 NY předchozího večera
  a končí v 17:00 NY (u forexu 17:00 → 17:00). Denní svíčka úterý = pondělí 18:00 → úterý 17:00, tedy Asie + Londýn + New York.
  H4 svíčky začínají v 18, 22, 2, 6, 10 a 14 h NY, týdenní svíčka v neděli v 18:00 NY.
