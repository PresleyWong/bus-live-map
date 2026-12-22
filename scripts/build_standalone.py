#!/usr/bin/env python3
"""Bundle the app into one HTML file that opens straight from disk (no web server).

Usage: python3 scripts/build_standalone.py [ROUTE ...]  ->  dist/bus-live-3d.html
Offline caching and app install need a real https site, so they are off in this build.
"""
import json, os, re, sys

ROOT = os.path.join(os.path.dirname(__file__), "..")
read = lambda p: open(os.path.join(ROOT, p), encoding="utf-8").read()
routes = sys.argv[1:] or ["T801"]

html = read("index.html")
js = "\n".join(re.sub(r"^(import .*;|export )", lambda m: "" if m.group(0).startswith("import") else "", read(f"js/{f}"), flags=re.M)
               for f in ("gtfsrt.js", "route.js", "timetable.js", "sun.js", "bus3d.js", "landmarks.js", "app.js"))
data = {r: json.loads(read(f"data/{r}.json")) for r in routes}
icon = read("icons/icon.svg").replace('"', "'").replace("\n", "")

html = html.replace('<link rel="manifest" href="manifest.webmanifest">\n', "")
html = html.replace('<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">\n', "")
html = html.replace('href="icons/icon.svg"', 'href="data:image/svg+xml,' + icon.replace("#", "%23") + '"')
html = html.replace('<link rel="stylesheet" href="vendor/maplibre-gl.css">', "<style>" + read("vendor/maplibre-gl.css") + "</style>")
html = html.replace('<link rel="stylesheet" href="css/app.css">', "<style>" + read("css/app.css") + "</style>")
html = html.replace('<script src="vendor/maplibre-gl.js"></script>', "<script>" + read("vendor/maplibre-gl.js").replace("</script", "<\\/script") + "</script>")
html = html.replace('<script src="vendor/three.min.js"></script>', "<script>" + read("vendor/three.min.js").replace("</script", "<\\/script") + "</script>")
html = html.replace('<script type="module" src="js/app.js"></script>',
                    "<script>window.BLM_DATA=" + json.dumps(data, separators=(",", ":")) + ";window.BLM_LANDMARKS=" + read("data/landmarks.json") + ";</script>\n"
                    "<script>(()=>{\n" + js.replace("</script", "<\\/script") + "\n})();</script>")
os.makedirs(os.path.join(ROOT, "dist"), exist_ok=True)
out = os.path.join(ROOT, "dist", "bus-live-3d.html")
open(out, "w", encoding="utf-8").write(html)
print(out, os.path.getsize(out) // 1024, "KB")
