# Development

A static Progressive Web App: plain JavaScript modules, no build step, no server and nothing to install.
See [deployment](deployment.md) for hosting and releases, and the [user guide](user-guide.md) for what the app does.

## Run it locally

```sh
python3 -m http.server 8000
```

Open http://localhost:8000. The service worker serves cached files first, so after an edit either reload twice after changing `VERSION` in
`sw.js`, or tick **Bypass for network** in Chrome's DevTools (Application → Service workers).

Useful URL options:

| Option | Effect |
|---|---|
| `?route=T802` | Show another route, once its data is built |
| `?time=18:45` | Preview the sun and shadows at that time (Malaysia time), in light mode only. Bus times don't change |
| `?debug` | Expose the app state as `__blm` and the map as `__map` in the console |

## Tests

```sh
npm test
```

Needs Node 20+ and Python 3. Covers the timetable, placing buses on the route, and the data build script.
The interface has no automated tests, so check changes on a small phone, a phone held sideways and a tablet, in light and dark.

## Files

| Path | Purpose |
|---|---|
| `js/app.js` | Map, polling, arrival times, alerts and interface |
| `js/gtfsrt.js` | Decodes the live feed (GTFS Realtime protobuf) |
| `js/route.js` | Route geometry; places a GPS fix on the loop |
| `js/timetable.js` | Which trips run on a day, and each bus's next trip |
| `js/bus3d.js`, `js/landmarks.js`, `js/sun.js` | 3D buses, landmarks and daylight |
| `css/app.css` | All styles, including the light, dark and screen-size rules |
| `sw.js` | Offline cache and notification taps |
| `data/` | Route, stops, timetable and landmarks |
| `scripts/build_data.py` | Builds `data/<ROUTE>.json` from GTFS Static |
| `scripts/build_standalone.py` | Builds a single-file copy in `dist/` |
| `vendor/` | MapLibre GL and three.js |

A new file the app needs must also be added to `SHELL` in `sw.js`, and a new module to the list in `build_standalone.py`.

## Bus data

**Live positions** come from the [GTFS Realtime API](https://developer.data.gov.my/realtime-api/gtfs-realtime), read straight from the browser.
It updates every 30 seconds and allows [4 requests a minute](https://developer.data.gov.my/rate-limit). The app asks about every 30 seconds and
never more than once in 16. A 429 reply means "busy", not "offline". Tabs and people sharing one internet address may share the limit.

**The timetable** comes from GTFS Static:

```sh
python3 scripts/build_data.py T801
```

`.github/workflows/refresh-data.yml` runs this daily and commits only real changes. It needs to stay current, because live trip IDs are matched
against it.

## How positions and arrival times work

1. **Match the trip.** The feed's trip ID is looked up in the timetable. IDs end in `S<n>`, the bus's n-th run of the day, which gives its next trip.
   Unknown IDs fall back to the nearest departure.
2. **Place the bus.** `Route.project` snaps the GPS fix to the loop. Parts of the loop share a road, so heading, the previous position and the
   trip's timing decide which pass the bus is on. The weights were tuned on recorded trips.
3. **Estimate where it is now.** Fixes are 30 to 60 seconds old, so the position is moved forward using the bus's speed and the timetabled speed.
4. **Estimate arrival** from the timetabled time between here and the stop.

Peak trips have longer timetabled running times. Those are used for timetable rows and lateness, but **not** for live arrival times: on recorded
trips that raised the average error from 1.44 to 1.62 minutes.

## Add another route

```sh
python3 scripts/build_data.py T801 T802
```

Then open `?route=T802`. Name every route you want in one command, because `data/index.json` is rewritten each time. To keep new routes
refreshed, add them to the command in `refresh-data.yml`.

The app was designed around T801, a loop from an MRT station. On routes with two directions, only the first is shown.

## Known limits

- Alerts are checked by the open page. Alerting a closed app would need a server with web push.
- In the single-file build, some 3D bus parts sit too high, because `bus3d.js` and `landmarks.js` both define `box()`.
