#!/usr/bin/env python3
"""Local server for News Chart. Standard library only.

    python3 server.py            then open http://127.0.0.1:8765

Serves the UI, fetches price bars (Alpaca if you add a key, otherwise Yahoo),
caches finished days on disk, and saves your headline list to news.json.
"""
import json
import os
import re
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(ROOT, "static")
CACHE = os.path.join(ROOT, "cache")
KEYS_FILE = os.path.join(ROOT, "keys.json")
NEWS_FILE = os.path.join(STATIC, "news.json")
PORT = int(os.environ.get("PORT", "8765"))
SYMBOL_RE = re.compile(r"^[A-Z][A-Z0-9.\-]{0,9}$")
YAHOO_1M_DAYS = 29
WRITE_LOCK = threading.Lock()


class UpstreamError(Exception):
    pass


# ---------- time helpers (US Eastern without needing tzdata on Windows) ----------

def _nth_sunday(year, month, n):
    first = date(year, month, 1)
    return first + timedelta(days=(6 - first.weekday()) % 7 + 7 * (n - 1))


def et_offset(utc_dt):
    y = utc_dt.year
    start = datetime.combine(_nth_sunday(y, 3, 2), datetime.min.time(), timezone.utc) + timedelta(hours=7)
    end = datetime.combine(_nth_sunday(y, 11, 1), datetime.min.time(), timezone.utc) + timedelta(hours=6)
    return timedelta(hours=-4 if start <= utc_dt < end else -5)


def et_date(epoch):
    u = datetime.fromtimestamp(epoch, timezone.utc)
    return (u + et_offset(u)).date()


def today_et():
    return et_date(datetime.now(timezone.utc).timestamp())


def utc_midnight(d):
    return int(datetime.combine(d, datetime.min.time(), timezone.utc).timestamp())


# ---------- upstream APIs ----------

def http_get_json(url, headers=None):
    req = urllib.request.Request(url, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        body = e.read(300).decode("utf-8", "replace")
        raise UpstreamError(f"HTTP {e.code}: {body}") from None
    except (urllib.error.URLError, TimeoutError, ValueError) as e:
        raise UpstreamError(str(e)) from None


def load_keys():
    kid, sec = os.environ.get("ALPACA_KEY_ID"), os.environ.get("ALPACA_SECRET_KEY")
    if kid and sec:
        return kid, sec
    try:
        with open(KEYS_FILE, encoding="utf-8") as f:
            k = json.load(f)
        return k["id"], k["secret"]
    except (OSError, KeyError, ValueError):
        return None


def alpaca_bars(symbol, tf, start, end, keys):
    # The free plan only serves consolidated (SIP) data older than 15 minutes.
    latest = datetime.now(timezone.utc) - timedelta(minutes=16)
    lo = datetime.combine(start, datetime.min.time(), timezone.utc)
    hi = min(datetime.combine(end + timedelta(days=1), datetime.min.time(), timezone.utc) + timedelta(hours=5), latest)
    if lo >= hi:
        return []
    params = {
        "timeframe": "1Min" if tf == "1m" else "1Day",
        "start": lo.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "end": hi.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "limit": "10000", "adjustment": "split", "feed": "sip", "sort": "asc",
    }
    headers = {"APCA-API-KEY-ID": keys[0], "APCA-API-SECRET-KEY": keys[1]}
    base = f"https://data.alpaca.markets/v2/stocks/{urllib.parse.quote(symbol)}/bars?"
    out = []
    for _ in range(100):
        data = http_get_json(base + urllib.parse.urlencode(params), headers)
        for b in data.get("bars") or []:
            t = int(datetime.fromisoformat(b["t"].replace("Z", "+00:00")).timestamp())
            out.append([t, b["o"], b["h"], b["l"], b["c"], b["v"]])
        if not data.get("next_page_token"):
            break
        params["page_token"] = data["next_page_token"]
    return out


def yahoo_bars(symbol, tf, start, end):
    base = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol)}?"
    if tf == "1m":
        start = max(start, today_et() - timedelta(days=YAHOO_1M_DAYS - 1))
        step = 7  # Yahoo allows at most 8 days of 1-minute bars per request
    else:
        step = 3000
    out, cur = [], start
    while cur <= end:
        stop = min(cur + timedelta(days=step - 1), end)
        params = {
            "interval": "1m" if tf == "1m" else "1d",
            "period1": utc_midnight(cur),
            "period2": utc_midnight(stop + timedelta(days=1)) + 5 * 3600,
            "includePrePost": "true" if tf == "1m" else "false",
        }
        data = http_get_json(base + urllib.parse.urlencode(params), {"User-Agent": "Mozilla/5.0"})
        result = (data.get("chart") or {}).get("result")
        if not result:
            raise UpstreamError(str((data.get("chart") or {}).get("error") or "no data"))
        r = result[0]
        q = r["indicators"]["quote"][0]
        for i, t in enumerate(r.get("timestamp") or []):
            o, h, l, c = q["open"][i], q["high"][i], q["low"][i], q["close"][i]
            if None in (o, h, l, c):
                continue
            out.append([t, round(o, 4), round(h, 4), round(l, 4), round(c, 4), q["volume"][i] or 0])
        cur = stop + timedelta(days=1)
    return out


# ---------- cached bar lookup ----------

def cache_path(source, symbol, tf, day):
    return os.path.join(CACHE, source, symbol, tf, day.isoformat() + ".json")


def get_bars(symbol, tf, start, end):
    keys = load_keys()
    source = "alpaca" if keys else "yahoo"
    today = today_et()
    end = min(end, today)
    notes = []
    days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
    found, missing = {}, []
    for d in days:
        try:
            with open(cache_path(source, symbol, tf, d), encoding="utf-8") as f:
                found[d] = json.load(f)
        except (OSError, ValueError):
            missing.append(d)

    if missing:
        lo, hi = missing[0], missing[-1]
        fresh = (alpaca_bars(symbol, tf, lo, hi, keys) if keys else yahoo_bars(symbol, tf, lo, hi))
        by_day = {}
        for b in fresh:
            # Daily bars are stamped at or after midnight Eastern, so this works for both sizes.
            by_day.setdefault(et_date(b[0]), []).append(b)
        horizon = today - timedelta(days=YAHOO_1M_DAYS - 1)
        for d in missing:
            bars = by_day.get(d, [])
            found[d] = bars
            # Cache only days that are over. Never cache "empty" for a day Yahoo can no longer serve.
            settled = d < today - timedelta(days=1)
            unavailable = source == "yahoo" and tf == "1m" and d < horizon
            holiday = fresh and d < today - timedelta(days=7)
            if settled and not unavailable and (bars or d.weekday() >= 5 or holiday):
                path = cache_path(source, symbol, tf, d)
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with WRITE_LOCK, open(path, "w", encoding="utf-8") as f:
                    json.dump(bars, f)

    bars = [b for d in days for b in found.get(d, [])]
    if source == "yahoo" and tf == "1m" and start < today - timedelta(days=YAHOO_1M_DAYS - 1):
        notes.append("yahoo_limit")
    return {"bars": bars, "source": source, "notes": notes}


# ---------- HTTP ----------

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=STATIC, **kwargs)

    def log_message(self, fmt, *args):
        if args and str(args[1] if len(args) > 1 else "").startswith(("4", "5")):
            sys.stderr.write("%s\n" % (fmt % args))

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _local_only(self):
        """Reject other websites trying to reach this server from your browser."""
        allowed = {f"127.0.0.1:{self.server.server_port}", f"localhost:{self.server.server_port}"}
        if self.headers.get("Host") not in allowed:
            return False
        origin = self.headers.get("Origin")
        return origin is None or origin in {f"http://{h}" for h in allowed}

    def _json(self, obj, status=200):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self._local_only():
            return self._json({"error": "forbidden"}, 403)
        url = urllib.parse.urlparse(self.path)
        if url.path == "/api/status":
            return self._json({"source": "alpaca" if load_keys() else "yahoo"})
        if url.path == "/api/bars":
            q = dict(urllib.parse.parse_qsl(url.query))
            try:
                symbol, tf = q["symbol"].upper(), q["tf"]
                start, end = date.fromisoformat(q["start"]), date.fromisoformat(q["end"])
                if not SYMBOL_RE.match(symbol) or tf not in ("1m", "1d") or not 0 <= (end - start).days <= 4000:
                    raise ValueError
            except (KeyError, ValueError):
                return self._json({"error": "bad request"}, 400)
            try:
                return self._json(get_bars(symbol, tf, start, end))
            except UpstreamError as e:
                return self._json({"error": str(e)}, 502)
        return super().do_GET()

    def do_POST(self):
        if not self._local_only() or self.headers.get("Content-Type", "").split(";")[0] != "application/json":
            return self._json({"error": "forbidden"}, 403)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 2_000_000:
                raise ValueError
            data = json.loads(self.rfile.read(length))
        except ValueError:
            return self._json({"error": "bad request"}, 400)

        if self.path == "/api/news":
            if not isinstance(data, list):
                return self._json({"error": "expected a list"}, 400)
            with WRITE_LOCK:
                with open(NEWS_FILE + ".tmp", "w", encoding="utf-8") as f:
                    json.dump(data, f, indent=1, ensure_ascii=False)
                os.replace(NEWS_FILE + ".tmp", NEWS_FILE)
            return self._json({"ok": True})

        if self.path == "/api/keys":
            kid, sec = str(data.get("id", "")).strip(), str(data.get("secret", "")).strip()
            if not (kid.isalnum() and sec.isalnum()):
                return self._json({"error": "Keys should contain only letters and numbers."}, 400)
            probe = date.today() - timedelta(days=10)
            try:
                alpaca_bars("AAPL", "1d", probe, probe + timedelta(days=5), (kid, sec))
            except UpstreamError as e:
                return self._json({"error": f"Alpaca rejected the key. {e}"}, 400)
            fd = os.open(KEYS_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump({"id": kid, "secret": sec}, f)
            return self._json({"ok": True})

        return self._json({"error": "not found"}, 404)


def main():
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"News Chart is running at http://127.0.0.1:{PORT}  (Ctrl+C to stop)")
    print("Price source:", "Alpaca" if load_keys() else "Yahoo, last 30 days of 1-minute bars (add an Alpaca key in the app for more)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
