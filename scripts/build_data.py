#!/usr/bin/env python3
"""Build compact route data for the app from Prasarana's public GTFS Static feed.

Usage:  python3 scripts/build_data.py T801 [T802 ...]
Writes data/<ROUTE>.json and data/index.json.
Source: https://developer.data.gov.my/realtime-api/gtfs-static
"""
import csv, io, json, os, statistics, sys, urllib.request, zipfile
from collections import defaultdict

CATEGORIES = ["rapid-bus-mrtfeeder", "rapid-bus-kl", "rapid-bus-penang"]
URL = "https://api.data.gov.my/gtfs-static/prasarana/?category={}"
OUT = os.path.join(os.path.dirname(__file__), "..", "data")


def load(cat):
    with urllib.request.urlopen(URL.format(cat), timeout=120) as r:
        z = zipfile.ZipFile(io.BytesIO(r.read()))
    return {n[:-4]: list(csv.DictReader(io.TextIOWrapper(z.open(n), "utf-8-sig")))
            for n in z.namelist() if n.endswith(".txt")}


def secs(hms):
    h, m, s = (int(x) for x in hms.split(":"))
    return h * 3600 + m * 60 + s


def build(feed, cat, short):
    routes = [r for r in feed["routes"]
              if short in (r.get("route_short_name"), r.get("route_long_name"), r["route_id"])]
    if not routes:
        return None
    route = routes[0]
    trips = [t for t in feed["trips"] if t["route_id"] == route["route_id"]]
    stops = {s["stop_id"]: s for s in feed["stops"]}
    trip_ids = {t["trip_id"] for t in trips}
    st = defaultdict(list)
    for row in feed["stop_times"]:
        if row["trip_id"] in trip_ids:
            st[row["trip_id"]].append(row)
    for v in st.values():
        v.sort(key=lambda r: int(r["stop_sequence"]))

    patterns = []  # one per (direction, shape)
    by_pattern = defaultdict(list)
    for t in trips:
        if st[t["trip_id"]]:
            by_pattern[(t.get("direction_id") or "0", t["shape_id"])].append(t)
    for (direction, shape_id), ptrips in sorted(by_pattern.items()):
        shape = sorted((r for r in feed["shapes"] if r["shape_id"] == shape_id),
                       key=lambda r: int(r["shape_pt_sequence"]))
        # pick the most common stop pattern, median running time per stop
        sig = defaultdict(list)
        for t in ptrips:
            sig[tuple(r["stop_id"] for r in st[t["trip_id"]])].append(t)
        stop_ids, main = max(sig.items(), key=lambda kv: len(kv[1]))
        offsets = []
        for i in range(len(stop_ids)):
            vals = []
            for t in main:
                rows = st[t["trip_id"]]
                vals.append(secs(rows[i]["arrival_time"]) - secs(rows[0]["departure_time"]))
            offsets.append(int(statistics.median(vals)))
        first_rows = st[main[0]["trip_id"]]
        pstops = []
        for i, sid in enumerate(stop_ids):
            s = stops[sid]
            pstops.append({
                "id": sid, "code": s.get("stop_code", ""), "name": " ".join(s["stop_name"].split()).strip('"'),
                "lat": round(float(s["stop_lat"]), 6), "lon": round(float(s["stop_lon"]), 6),
                "dist": round(float(first_rows[i]["shape_dist_traveled"] or 0), 4), "t": offsets[i],
            })
        departures = defaultdict(list)
        for t in ptrips:
            departures[t["service_id"]].append(secs(st[t["trip_id"]][0]["departure_time"]))
        patterns.append({
            "direction": direction, "headsign": ptrips[0].get("trip_headsign", ""),
            "shape": [[round(float(r["shape_pt_lon"]), 6), round(float(r["shape_pt_lat"]), 6),
                       round(float(r["shape_dist_traveled"] or 0), 4)] for r in shape],
            "stops": pstops,
            "departures": {k: sorted(set(v)) for k, v in departures.items()},
        })
    services = {c["service_id"]: {
        "days": [int(c[d]) for d in ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")],
        "start": c["start_date"], "end": c["end_date"]} for c in feed["calendar"]}
    used = {s for p in patterns for s in p["departures"]}
    return {
        "route": short, "routeId": route["route_id"], "category": cat,
        "name": patterns[0]["headsign"] if route.get("route_long_name") in ("", short) else route["route_long_name"],
        "color": "#" + (route.get("route_color") or "E4002B"),
        "services": {k: v for k, v in services.items() if k in used},
        "patterns": patterns,
    }


def main():
    wanted = sys.argv[1:] or ["T801"]
    os.makedirs(OUT, exist_ok=True)
    feeds, index = {}, []
    for short in wanted:
        for cat in CATEGORIES:
            feeds.setdefault(cat, load(cat))
            data = build(feeds[cat], cat, short)
            if data:
                with open(os.path.join(OUT, f"{short}.json"), "w") as f:
                    json.dump(data, f, separators=(",", ":"))
                index.append({"route": short, "category": cat, "name": data["name"]})
                print(f"{short}: {cat}, {len(data['patterns'])} pattern(s)")
                break
        else:
            print(f"{short}: not found", file=sys.stderr)
    with open(os.path.join(OUT, "index.json"), "w") as f:
        json.dump(index, f, indent=1)


if __name__ == "__main__":
    main()
