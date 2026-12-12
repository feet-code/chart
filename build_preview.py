#!/usr/bin/env python3
"""Make preview.html: one self-contained file that runs without the server (simulated prices)."""
import json, pathlib
root = pathlib.Path(__file__).parent
s = root / "static"
read = lambda p: (s / p).read_text(encoding="utf-8")
safe = lambda js: js.replace("</script", "<\\/script")
html = read("index.html")
html = html.replace('<link rel="stylesheet" href="styles.css">', "<style>\n" + read("styles.css") + "</style>")
html = html.replace('<script src="vendor/lightweight-charts.js"></script>', "<script>\n" + safe(read("vendor/lightweight-charts.js")) + "\n</script>")
seed = safe(json.dumps(json.loads(read("news.json"))).replace("<", "\\u003c"))
html = html.replace('<script src="app.js"></script>', f"<script>window.NEWS_SEED = {seed};</script>\n<script>\n" + safe(read("app.js")) + "</script>")
(root / "preview.html").write_text(html, encoding="utf-8")
