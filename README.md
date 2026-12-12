# News Chart

Click a headline, land on the price chart for that day.

## Run it
    python3 server.py
Then open http://127.0.0.1:8765. Needs Python 3.8+ and nothing else to install.
On Windows use `py server.py`.

`preview.html` opens without the server, but its prices are **simulated** and only for trying the controls.

## Price data
| Source | Setup | 1-minute history |
|---|---|---|
| Yahoo (default) | none | last 30 days only; unofficial endpoint, can break |
| Alpaca | free account, paste paper-trading keys via the "Prices:" button | since 2016, delayed 15 minutes on the free plan |

Keys are saved in `keys.json` next to `server.py`. Finished days are cached in `cache/` (delete it to refetch,
for example after a stock split). The overview strip starts at 1 June 2026 (`HISTORY_START` in `static/app.js`).

## Why Alpaca bars can differ from Fidelity Trader+
- **Odd lots.** Alpaca builds bars by the SIP rules: trades under a round lot count toward volume but not open/high/low/close, and a minute with no qualifying trade has no bar at all. Other vendors often include every print, so highs/lows and thin pre-market/after-hours stretches can look different.
- **Free plan delay.** Consolidated (SIP) data on the free plan is 15 minutes behind, so today's chart ends about 15 minutes before the live edge.
- **Bar sessions.** Intraday bars start at 4:00 (pre-market), 9:30 (regular) and 16:00 (after hours), so an hourly bar never mixes sessions.
- Compare a single bar (time, open, high, low, close, volume) in both apps to see which of these is responsible.

## Controls
| Action | How |
|---|---|
| Scroll through time | drag, or left/right arrows |
| Zoom | mouse wheel; drag the price or time axis |
| Measure between two points | hold Shift and drag, or press M then drag. Esc clears |
| Back to drag-to-scroll | V |
| Candles / line | C / L |
| 1m, 5m, 15m, 1h, 1D | 1 to 5 |
| Previous / next headline | [ and ] |
| Jump anywhere | date and time boxes, or click the strip under the chart |

Times are US Eastern. Measurements run from the close of one bar to the close of another.

## Headlines
Add or edit them in the app (saved to `static/news.json`), or import a JSON list:

    [{"date": "2026-12-07", "time": "07:00", "tickers": ["TSLA", "SPCX"], "title": "...", "url": "https://..."}]

`time` is optional. The starter list was compiled on 11 December 2026 from web searches; some entries rest on
a search-result title alone. Times marked `approx` are placeholders, not confirmed release times, so correct
them before reading anything into minute-level moves.

Charting uses TradingView's Lightweight Charts 4.2.3 (Apache 2.0, bundled in `static/vendor`).
