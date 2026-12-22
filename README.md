# Bas Mana?

A Progressive Web App that shows Rapid KL MRT feeder bus **T801** live on a 3D map,
lets you pick the stop you board at, and alerts you when the bus is about to arrive.

- Live positions: [data.gov.my GTFS Realtime](https://developer.data.gov.my/realtime-api/gtfs-realtime) (Prasarana), updated every 30 s and read straight from the browser.
- Route, stops and timetable: GTFS Static from the same API, pre-built into `data/T801.json` by `scripts/build_data.py`.
  A daily GitHub Action (`refresh-data.yml`) rebuilds it.
- Map: MapLibre GL (vendored in `vendor/`) with OpenFreeMap tiles and 3D buildings.

## Run locally

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

## Other routes

```sh
python3 scripts/build_data.py T801 T802 U6000
```
then open `?route=T802`.

## Tests

```sh
npm test
```
Needs Node 20+ and Python 3; nothing to install. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Hosting

Static files only. Step-by-step guide for GitHub Pages: see [DEPLOY.md](DEPLOY.md).
Short version: public repo → upload these files → Settings → Pages → Deploy from branch → `main` / root.

## Alert limits

Alerts are checked by the open page. They work while the app is open or recently backgrounded
(turn on "Keep screen on" for best results). There is no server, so a fully closed app cannot alert you.
