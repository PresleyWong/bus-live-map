import { decodeVehicles } from './gtfsrt.js';
import { Route, footprint, circle, metersBetween } from './route.js';
import { BusLayer } from './bus3d.js';
import { LandmarkLayer } from './landmarks.js';
import { sunPosition, daylight } from './sun.js';

// ---------- config ----------
const params = new URLSearchParams(location.search);
const ROUTE = (params.get('route') || 'T801').toUpperCase();
const POLL_MS = 10000;
const LOST_KEEP_S = 20 * 60; // how long to keep a bus that left the feed
const FEED = cat => `https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana/?category=${cat}`;
const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const DEFAULT_STOP = { T801: '12003190' }; // Mahogany Residences

const store = {
  get(k, d) { try { const v = localStorage.getItem('blm.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('blm.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const $ = id => document.getElementById(id);
const DEBUG = params.has('debug');
const state = {
  data: null, route: null, stopId: null,
  buses: new Map(),           // id -> {fix, dist, from, to, t0, render}
  lastFetch: 0, feedOk: false,
  alertOn: store.get('alertOn', false), alertMin: store.get('alertMin', 5),
  alerted: new Set(store.get('alerted', [])),
  follow: false, view3d: store.get('view3d', true),
  trip: store.get('trip', 'auto'),           // 'auto' | 'mrt' | 'home'
  nextBusId: null,
  lastLiveAt: store.get('lastLive.' + ROUTE, 0),
  openedAt: Date.now(),
  feedFailSince: 0,
};
if (DEBUG) window.__blm = state;

// ---------- time (Malaysia, UTC+8, no DST) ----------
function klNow() {
  const d = new Date(Date.now() + 8 * 3600e3);
  return { secs: d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds(),
           ymd: d.toISOString().slice(0, 10).replace(/-/g, ''), dow: (d.getUTCDay() + 6) % 7, date: d };
}
function klDay(offsetDays) {
  const d = new Date(Date.now() + 8 * 3600e3 + offsetDays * 86400e3);
  return { ymd: d.toISOString().slice(0, 10).replace(/-/g, ''), dow: (d.getUTCDay() + 6) % 7 };
}
const hhmm = s => { s = ((s % 86400) + 86400) % 86400; const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return `${(h % 12) || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };
const fmtMin = m => { m = Math.max(0, Math.round(m)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`; };
// list cell: minutes when soon, otherwise the clock time
const whenCell = (mins, at) => mins < 60 ? `${Math.max(0, mins)}<small>min · ${hhmm(at)}</small>` : `${hhmm(at).replace(' ', '<small style="display:inline"> ')}</small><small>in ${fmtMin(mins)}</small>`;
// Big hero number: minutes when it's soon, a clock time when it's over an hour away.
function setBigEta(sec) {
  const m = Math.round(sec / 60), k = $('etaKicker');
  k.textContent = k.textContent.replace(/ (in|at)$/, m >= 60 ? ' at' : ' in');
  if (m < 1) { $('etaNum').textContent = 'Now'; $('etaUnit').textContent = ''; }
  else if (m < 60) { $('etaNum').textContent = m; $('etaUnit').textContent = 'min'; }
  else { const [t, ap] = hhmm(klNow().secs + sec).split(' '); $('etaNum').textContent = t; $('etaUnit').textContent = ap; }
}
const title = s => s.toLowerCase().replace(/\b\w/g, c => c.toUpperCase()).replace(/\b(Mrt|Lrt|Ktm|Brt)\b/g, m => m.toUpperCase());

// ---------- map ----------
const map = new maplibregl.Map({
  container: 'map', style: STYLE, center: [101.578, 3.172], zoom: 12.5, pitch: 0, bearing: 0,
  maxPitch: 78, attributionControl: false, antialias: true,
});
map.addControl(new maplibregl.AttributionControl({ compact: true }));
if (DEBUG) window.__map = map;

// ---------- day / night map ----------
// The base style (OpenFreeMap liberty) is a daytime style. At night we re-tint it; by day we restore the originals.
const themed = [];   // { id, prop, layout, day, night }
function themeProp(id, prop, night, layout = false) {
  try {
    const day = layout ? map.getLayoutProperty(id, prop) : map.getPaintProperty(id, prop);
    const defaults = { 'fill-extrusion-opacity': 1, 'fill-opacity': 1, 'text-halo-color': 'rgba(0,0,0,0)', 'text-color': '#000000' };
    themed.push({ id, prop, layout, day: day ?? defaults[prop] ?? null, night });
  } catch { /* layer has no such property */ }
}
function styleMap() {
  const tint = {
    background: ['background-color', '#0b1220'], water: ['fill-color', '#0d2236'], park: ['fill-color', '#0f2a22'],
    landcover_wood: ['fill-color', '#0f2620'], landcover_grass: ['fill-color', '#0f2620'], landuse_residential: ['fill-color', '#101a2b'],
  };
  for (const layer of map.getStyle().layers) {
    const id = layer.id;
    if (tint[id]) themeProp(id, ...tint[id]);
    else if (layer.type === 'background') themeProp(id, 'background-color', '#0b1220');
    else if (layer.type === 'fill' && /landuse|landcover|park|building/.test(id)) themeProp(id, 'fill-color', '#111b2e');
    else if (layer.type === 'fill' && /water/.test(id)) themeProp(id, 'fill-color', '#0d2236');
    else if (layer.type === 'line' && /road|street|highway|motorway|trunk|primary|secondary|tertiary|minor|service|path|track|bridge|tunnel/.test(id)) {
      themeProp(id, 'line-color', /motorway|trunk/.test(id) ? '#33415e' : '#222d45');
    } else if (layer.type === 'line' && /water|river/.test(id)) themeProp(id, 'line-color', '#0d2236');
    else if (layer.type === 'symbol') {
      themeProp(id, 'text-color', '#8ea2c6'); themeProp(id, 'text-halo-color', '#0b1220');
      if (/poi/.test(id)) map.setLayoutProperty(id, 'visibility', 'none');
    } else if (layer.type === 'fill-extrusion') {
      themeProp(id, 'fill-extrusion-color', ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 6], 0, '#18243b', 40, '#24375a', 120, '#3a5486']);
      themeProp(id, 'fill-extrusion-opacity', 0.92);
    }
  }
  const hasBuildings = map.getStyle().layers.some(l => l.type === 'fill-extrusion');
  if (!hasBuildings && map.getSource('openmaptiles')) {
    map.addLayer({ id: 'blm-buildings', type: 'fill-extrusion', source: 'openmaptiles', 'source-layer': 'building', minzoom: 13,
      paint: { 'fill-extrusion-color': '#d6d9de', 'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8],
               'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0], 'fill-extrusion-opacity': 0.9 } });
    themeProp('blm-buildings', 'fill-extrusion-color', '#1d2c48');
  }
  updateDaylight(true);
  setInterval(() => updateDaylight(), 60e3);
}

// ?time=18:45 previews the map at another time of day (KL time)
const TIME_OVERRIDE = (() => { const m = /^(\d{1,2}):(\d{2})$/.exec(params.get('time') || ''); return m ? (+m[1] * 60 + +m[2]) * 60 : null; })();
function sunNow() {
  let ms = Date.now();
  if (TIME_OVERRIDE != null) ms += (TIME_OVERRIDE - klNow().secs) * 1000;
  const c = state.route?.pointAt(state.route.length / 2) || { lat: 3.17, lon: 101.57 };
  return sunPosition(ms, c.lat, c.lon);
}
function updateDaylight(force = false) {
  const sun = sunNow(), f = daylight(sun.alt), isDay = f >= 0.5;
  state.sun = sun; state.daylight = f;
  if (force || isDay !== state.isDay) {
    state.isDay = isDay;
    document.body.classList.toggle('day', isDay);
    // our own label layers (added after the base style was themed)
    const own = { 'stop-labels': isDay ? ['#1d2a44', '#ffffff'] : ['#c8d6f0', '#0b1220'] };
    for (const [id, [c, h]] of Object.entries(own)) if (map.getLayer(id)) { map.setPaintProperty(id, 'text-color', c); map.setPaintProperty(id, 'text-halo-color', h); }
    for (const t of themed) {
      try { (t.layout ? map.setLayoutProperty : map.setPaintProperty).call(map, t.id, t.prop, isDay ? t.day : t.night); } catch { /* ignore */ }
    }
    try {
      map.setSky(isDay
        ? { 'sky-color': '#7fb8ff', 'horizon-color': '#e6f2ff', 'fog-color': '#eef3f8', 'sky-horizon-blend': 0.5, 'horizon-fog-blend': 0.7, 'fog-ground-blend': 0.35, 'atmosphere-blend': 0.6 }
        : { 'sky-color': '#0a1630', 'horizon-color': '#3a1f4d', 'fog-color': '#0b1220', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.25, 'atmosphere-blend': 0.8 });
    } catch { /* older engines */ }
  }
  const deg = 180 / Math.PI, altDeg = sun.alt * deg;
  // MapLibre's light lights extrusion walls from the sun's real direction by day
  map.setLight(altDeg > 0
    ? { anchor: 'map', color: '#fff4e0', intensity: 0.25 + 0.3 * Math.min(1, altDeg / 30), position: [1.5, sun.az * deg, Math.max(10, 90 - altDeg)] }
    : { anchor: 'viewport', color: '#cfe0ff', intensity: 0.45, position: [1.4, 210, 40] });
  const dir = [Math.sin(sun.az) * Math.cos(sun.alt), Math.cos(sun.az) * Math.cos(sun.alt), Math.sin(sun.alt)];
  window.__landmarks?.setSun?.(dir, f);
  state.bus3d?.setSun?.(dir, f);
}

const empty = { type: 'FeatureCollection', features: [] };

function addRouteLayers() {
  const r = state.route;
  map.addSource('route', { type: 'geojson', data: r.geojsonLine(), lineMetrics: true });
  map.addLayer({ id: 'route-glow', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ff2d55', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 8, 17, 30], 'line-blur': 12, 'line-opacity': 0.45 } });
  map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 3, 17, 9],
             'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#ff2d55', 0.5, '#ff8a5c', 1, '#ff2d55'] } });
  map.addLayer({ id: 'route-arrows', type: 'symbol', source: 'route',
    layout: { 'symbol-placement': 'line', 'symbol-spacing': 90, 'text-field': '›', 'text-size': ['interpolate', ['linear'], ['zoom'], 12, 14, 17, 26],
              'text-keep-upright': false, 'text-allow-overlap': true, 'text-font': ['Noto Sans Bold'] },
    paint: { 'text-color': '#ffffff', 'text-opacity': 0.85 } });

  map.addSource('stops', { type: 'geojson', data: empty });
  map.addSource('stop-points', { type: 'geojson', data: empty });
  map.addLayer({ id: 'stop-pillars', type: 'fill-extrusion', source: 'stops',
    paint: { 'fill-extrusion-color': ['case', ['get', 'mine'], '#3de0ff', '#ffffff'], 'fill-extrusion-height': ['get', 'h'],
             'fill-extrusion-base': 0, 'fill-extrusion-opacity': 0.88 } });
  map.addLayer({ id: 'stop-dots', type: 'circle', source: 'stop-points',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['get', 'mine'], 8, 2.5], 16, ['case', ['get', 'mine'], 11, 6]],
             'circle-color': ['case', ['get', 'mine'], '#3de0ff', '#0b1220'], 'circle-stroke-width': 2.5,
             'circle-stroke-color': ['case', ['get', 'mine'], '#ffffff', '#ff2d55'], 'circle-pitch-alignment': 'map' } });
  map.addLayer({ id: 'stop-labels', type: 'symbol', source: 'stop-points', minzoom: 14.5,
    filter: ['!', ['get', 'mine']],
    layout: { 'text-field': ['get', 'name'], 'text-size': 11, 'text-offset': [0, 1.3], 'text-anchor': 'top', 'text-font': ['Noto Sans Regular'],
              'text-max-width': 9 },
    paint: { 'text-color': '#c8d6f0', 'text-halo-color': '#0b1220', 'text-halo-width': 1.5 } });
  map.addLayer({ id: 'my-stop-label', type: 'symbol', source: 'stop-points', filter: ['get', 'mine'],
    layout: { 'text-field': ['get', 'name'], 'text-size': 13, 'text-offset': [0, -2.4], 'text-anchor': 'bottom', 'text-font': ['Noto Sans Bold'],
              'text-allow-overlap': true, 'text-max-width': 12 },
    paint: { 'text-color': '#3de0ff', 'text-halo-color': '#0b1220', 'text-halo-width': 2 } });

  map.addSource('buses', { type: 'geojson', data: empty });
  map.addSource('bus-points', { type: 'geojson', data: empty });
  map.addLayer({ id: 'bus-halo', type: 'circle', source: 'bus-points',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 10, 17, 46], 'circle-color': ['case', ['get', 'next'], '#ffb020', '#ff8a5c'],
             'circle-opacity': 0.18, 'circle-blur': 0.8, 'circle-pitch-alignment': 'map' } });
  map.addLayer({ id: 'bus-body', type: 'fill-extrusion', source: 'buses',
    paint: { 'fill-extrusion-color': ['get', 'color'], 'fill-extrusion-height': ['get', 'top'], 'fill-extrusion-base': ['get', 'base'],
             'fill-extrusion-opacity': 1, 'fill-extrusion-vertical-gradient': true } });
  map.addLayer({ id: 'bus-labels', type: 'symbol', source: 'bus-points',
    layout: { 'text-field': ['get', 'label'], 'text-size': 12, 'text-offset': ['interpolate', ['linear'], ['zoom'], 13, ['literal', [0, -1.4]], 15.5, ['literal', [0, -2]], 18, ['literal', [0, -4.5]], 21, ['literal', [0, -12]]], 'text-anchor': 'bottom', 'text-font': ['Noto Sans Bold'],
              'text-allow-overlap': true, 'text-ignore-placement': true },
    paint: { 'text-color': '#ffffff', 'text-halo-color': ['case', ['get', 'next'], '#a35f00', '#6a1a2a'], 'text-halo-width': 2.2 } });

  // Detailed 3D landmarks (Mahogany Residences, MRT Kwasa Sentral + viaduct and train).
  if (window.THREE && state.landmarks) {
    try {
      const mid = r.pointAt(r.length / 2);
      map.addLayer(new LandmarkLayer(state.landmarks, [mid.lon, mid.lat]), 'bus-halo');
      setTimeout(() => updateDaylight(), 0);
    } catch (e) { console.warn('3D landmarks unavailable', e); }
  }

  // Detailed three.js bus models; the simple extruded buses stay as a fallback.
  if (window.THREE) {
    try {
      const mid = r.pointAt(r.length / 2);
      state.bus3d = new BusLayer(ROUTE, [mid.lon, mid.lat]);
      map.addLayer(state.bus3d, 'bus-labels');
      map.setLayoutProperty('bus-body', 'visibility', 'none');
    } catch (e) { console.warn('3D buses unavailable', e); state.bus3d = null; }
  }

  map.on('click', 'stop-dots', e => openStopPopup(e.features[0].properties.id, e.lngLat));
  map.on('click', 'stop-pillars', e => openStopPopup(e.features[0].properties.id, e.lngLat));
  for (const l of ['stop-dots', 'stop-pillars']) {
    map.on('mouseenter', l, () => map.getCanvas().style.cursor = 'pointer');
    map.on('mouseleave', l, () => map.getCanvas().style.cursor = '');
  }
  map.on('dragstart', () => setFollow(false));
}

function renderStops() {
  if (!map.getSource('stops')) return;
  const seen = new Set(), pillars = [], points = [];
  for (const s of state.route.stops) {
    if (seen.has(s.id)) continue; seen.add(s.id);
    const mine = s.id === state.stopId || (state.route && tripDir() === 'home' && s.id === state.route.stops[0].id);
    pillars.push({ type: 'Feature', properties: { id: s.id, mine, h: mine ? 26 : 18 }, geometry: { type: 'Polygon', coordinates: [circle(s.lon, s.lat, mine ? 6 : 4)] } });
    points.push({ type: 'Feature', properties: { id: s.id, mine, name: title(s.name) }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } });
  }
  map.getSource('stops').setData({ type: 'FeatureCollection', features: pillars });
  map.getSource('stop-points').setData({ type: 'FeatureCollection', features: points });
}

let popup;
function openStopPopup(id, lngLat) {
  const s = state.route.stops.find(x => x.id === id);
  popup?.remove();
  const el = document.createElement('div');
  el.innerHTML = `<div class="pop-name"></div>`;
  el.firstChild.textContent = title(s.name);
  if (id !== state.stopId) {
    const b = document.createElement('button'); b.className = 'pop-btn'; b.textContent = 'Set as my stop';
    b.onclick = () => { setStop(id); popup.remove(); };
    el.appendChild(b);
  }
  popup = new maplibregl.Popup({ closeButton: false, offset: 14 }).setLngLat(lngLat).setDOMContent(el).addTo(map);
}

// Bus footprint in metres (x = right, y = forward); exaggerated so it reads at city zoom.
const BODY = [[-5, -16], [5, -16], [5, 12], [3.6, 16], [-3.6, 16], [-5, 12]];
const ROOF = [[-4, -13], [4, -13], [4, 10], [-4, 10]];
const NOSE = [[-4.6, 11], [4.6, 11], [3.4, 15.2], [-3.4, 15.2]];

function busFeatures(now) {
  const bodies = [], points = [];
  for (const [id, b] of state.buses) {
    const p = b.render;
    if (!p) continue;
    const next = id === state.nextBusId;
    const z = map.getZoom(), k = Math.max(1.2, Math.min(5, 2 ** (15.8 - z)));
    const sc = pts => pts.map(([x, y]) => [x * k, y * k]);
    const color = b.lost ? '#6b7690' : next ? '#ffb020' : '#ff6b5c';
    bodies.push({ type: 'Feature', properties: { color, base: 1.5 * k, top: 11 * k }, geometry: { type: 'Polygon', coordinates: [footprint(p.lon, p.lat, p.bearing, sc(BODY))] } });
    bodies.push({ type: 'Feature', properties: { color: '#1b2236', base: 11 * k, top: 12.5 * k }, geometry: { type: 'Polygon', coordinates: [footprint(p.lon, p.lat, p.bearing, sc(ROOF))] } });
    bodies.push({ type: 'Feature', properties: { color: '#d8f4ff', base: 5 * k, top: 10 * k }, geometry: { type: 'Polygon', coordinates: [footprint(p.lon, p.lat, p.bearing, sc(NOSE))] } });
    const eta = b.lost ? ` · seen ${Math.max(1, Math.round((Date.now() / 1000 - b.fix.timestamp) / 60))} min ago`
      : b.eta != null ? ` · ${fmtMin(b.eta / 60)}` : '';
    points.push({ type: 'Feature', properties: { next, label: `${b.fix.plate}${eta}` }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } });
  }
  return [{ type: 'FeatureCollection', features: bodies }, { type: 'FeatureCollection', features: points }];
}

// ---------- animation ----------
// The open-data feed is typically 20-60 s old. Estimate where the bus is *now*
// from its last GPS fix, its reported speed and the timetabled speed for that stretch.
function estDist(b) {
  const r = state.route, L = r.length;
  const age = Math.min(90, Math.max(0, Date.now() / 1000 - (b.fix.timestamp || Date.now() / 1000)));
  if (b.lost || b.fix.speed < 3) return b.dist; // stopped / out of feed (traffic light, bus stop)
  const v = (Math.min(b.fix.speed, 60) / 3600 + r.schedSpeedAt(b.dist)) / 2; // km per second
  return (b.dist + Math.min(0.5, v * age)) % L;
}

let lastPaint = 0;
function frame(ts) {
  requestAnimationFrame(frame);
  if (!state.route || !map.getSource('buses') || ts - lastPaint < 33) return;
  lastPaint = ts;
  const now = performance.now();
  const dt = Math.min(0.5, (now - (state.lastFrame || now)) / 1000); state.lastFrame = now;
  const L = state.route.length;
  for (const b of state.buses.values()) {
    if (b.onRoute) {
      // Chase the estimated live position. Move forward smoothly, never backwards.
      const target = estDist(b);
      if (b.renderDist == null) b.renderDist = target;
      const fwd = ((target - b.renderDist) % L + L) % L;
      if (fwd <= 2) b.renderDist = (b.renderDist + fwd * Math.min(1, dt * 1.5)) % L; // glide
      else if (fwd < L - 0.4) b.renderDist = target;                                  // big jump: snap
      // else: target slightly behind (GPS wobble / over-estimate): hold still
      b.render = state.route.pointAt(b.renderDist);
    } else {
      b.render = { lon: b.fix.lon, lat: b.fix.lat, bearing: b.fix.bearing };
    }
  }
  const [bodies, points] = busFeatures(now);
  if (state.bus3d) {
    const z = map.getZoom(), scale = Math.max(1, Math.min(12, 2 ** (17.8 - z)));
    state.bus3d.update([...state.buses].filter(([, b]) => b.render).map(([id, b]) =>
      ({ id, lon: b.render.lon, lat: b.render.lat, bearing: b.render.bearing, scale, lost: !!b.lost })));
  } else map.getSource('buses').setData(bodies);
  map.getSource('bus-points').setData(points);
  if (state.follow) {
    const b = state.buses.get(state.nextBusId) || [...state.buses.values()][0];
    if (b?.render && !map.isMoving()) map.jumpTo({ center: [b.render.lon, b.render.lat], bearing: b.render.bearing });
  }
}

// ---------- data ----------
async function loadRoute() {
  if (window.BLM_DATA?.[ROUTE]) state.data = window.BLM_DATA[ROUTE]; // single-file build
  else {
    const res = await fetch(`data/${ROUTE}.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`No data for route ${ROUTE}`);
    state.data = await res.json();
  }
  state.route = new Route(state.data.patterns[0]);
  try {
    state.landmarks = window.BLM_LANDMARKS || (ROUTE === 'T801' ? await (await fetch('data/landmarks.json')).json() : null);
  } catch { state.landmarks = null; }
  const saved = store.get('stop.' + ROUTE, null);
  state.stopId = state.route.stops.some(s => s.id === saved) ? saved : (DEFAULT_STOP[ROUTE] || state.route.stops[0].id);
  $('routeBadge').textContent = ROUTE;
  $('routeName').textContent = title(state.data.name);
  document.title = `${ROUTE} Live 3D`;
}

async function poll() {
  if (document.hidden && !state.alertOn) return;
  try {
    const res = await fetch(FEED(state.data.category), { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status);
    state.feedFailSince = 0;
    const { vehicles } = decodeVehicles(await res.arrayBuffer());
    const mine = vehicles.filter(v => v.routeId === ROUTE || v.routeId === state.data.routeId);
    const now = performance.now(), seen = new Set();
    for (const v of mine) {
      seen.add(v.id);
      const old = state.buses.get(v.id);
      if (old) old.lost = false;
      if (old && old.fix.timestamp === v.timestamp && old.fix.lat === v.lat && old.fix.lon === v.lon) continue; // no new fix yet
      const proj = state.route.project(v.lon, v.lat, v.bearing, v.speed, old?.dist);
      const onRoute = !!proj && proj.off < 120;
      if (onRoute) observeTrip(old, v, proj.dist);
      state.buses.set(v.id, {
        fix: v, onRoute, dist: onRoute ? proj.dist : null,
        render: old?.render, renderDist: onRoute ? old?.renderDist : null, eta: null,
      });
    }
    // The open feed drops buses that are between trips (e.g. resting at the terminus).
    // Keep them on the map at their last position for a while instead of making them vanish.
    for (const [id, b] of state.buses) {
      if (seen.has(id)) continue;
      if (Date.now() / 1000 - b.fix.timestamp > LOST_KEEP_S) state.buses.delete(id); else b.lost = true;
    }
    state.lastFetch = Date.now(); state.feedOk = true;
    if ([...state.buses.values()].some(b => !b.lost && b.onRoute)) { state.lastLiveAt = Date.now(); store.set('lastLive.' + ROUTE, state.lastLiveAt); }
    store.set('seen.' + ROUTE, [...state.buses.values()].map(b => b.fix));
  } catch (e) {
    console.warn('feed error', e);
    state.feedOk = false;
    state.feedFailSince ||= Date.now();
  }
  updateEta();
}

// ---------- ETA ----------
function activeServices(day) {
  return Object.entries(state.data.services).filter(([, s]) => s.days[day.dow] && day.ymd >= s.start && day.ymd <= s.end).map(([k]) => k);
}

function todaysDepartures() {
  const p = state.route.pattern, day = klDay(0);
  return [...new Set(activeServices(day).flatMap(s => p.departures[s] || []))].sort((a, b) => a - b);
}

function scheduledArrivals(stopIdx, limit = 6) {
  const p = state.route.pattern, stop = state.route.stops[stopIdx], out = [];
  const now = klNow().secs;
  for (const off of [0, 1]) {
    const day = klDay(off);
    const deps = new Set(activeServices(day).flatMap(s => p.departures[s] || []));
    for (const d of [...deps].sort((a, b) => a - b)) {
      const at = d + stop.t + off * 86400;
      if (at >= now - 30) out.push({ at, dep: d });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

function tripDir() {
  if (state.trip !== 'auto') return state.trip;
  return klNow().secs < 14 * 3600 ? 'mrt' : 'home';   // mornings to the MRT, afternoons/evenings home
}

function updateEta() {
  const dir = tripDir();
  renderJourney();
  renderAlertUi();
  if (dir === 'home') return updateDepartures();
  updateToMrt();
}

// ---------- journey card: From -> To, with a swap button ----------
const ICON_HOME = '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 3 2 11.5h3V21h5.5v-6h3v6H19v-9.5h3z"/></svg>';
const ICON_MRT = '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 2c-4 0-8 .5-8 4v9.5A3.5 3.5 0 0 0 7.5 19L6 20.5v.5h2.2l2-2h3.6l2 2H18v-.5L16.5 19a3.5 3.5 0 0 0 3.5-3.5V6c0-3.5-4-4-8-4M7.5 17a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3m3.5-7H6V6h5zm2 0V6h5v4zm3.5 7a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3"/></svg>';
let lastDir = null;
function renderJourney() {
  const r = state.route; if (!r) return;
  const dir = tripDir();
  const home = r.stops.find(s => s.id === state.stopId), mrt = r.stops[0];
  const homeStop = { kind: 'home', name: title(home.name), icon: ICON_HOME };
  const mrtStop = { kind: 'mrt', name: title(mrt.name).replace(/ Pintu \w+$/, ''), icon: ICON_MRT };
  const [from, to] = dir === 'mrt' ? [homeStop, mrtStop] : [mrtStop, homeStop];
  const fill = (el, stop, label) => {
    el.dataset.kind = stop.kind;
    el.querySelector('.jr-ico').innerHTML = stop.icon;
    el.querySelector('.jr-label').textContent = label;
    el.querySelector('.jr-name').textContent = stop.name;
    el.querySelector('.jr-edit').hidden = stop.kind !== 'home';
    el.disabled = stop.kind !== 'home';
    el.setAttribute('aria-label', `${label} ${stop.name}${stop.kind === 'home' ? '. Tap to change your home stop' : ''}`);
  };
  fill($('jrA'), from, 'Board at'); fill($('jrB'), to, 'Get off at');
  const jr = $('journey');
  jr.dataset.dir = dir; $('sheet').dataset.dir = dir;
  $('jrTitle').textContent = dir === 'mrt' ? 'To the MRT' : 'Going home';
  $('autoDir').checked = state.trip === 'auto';
  $('tripHint').textContent = state.trip === 'auto'
    ? (dir === 'mrt' ? 'Auto picks this before 2 pm. It flips to Going home at 2 pm.' : 'Auto picks this after 2 pm. It flips to To the MRT tomorrow morning.')
    : 'You chose this direction. Tap ⇅ to reverse, or turn on Auto.';
  $('etaKicker').textContent = dir === 'mrt' ? `Bus reaches ${homeStop.name} in` : `Next bus leaves ${mrtStop.name} in`;
  if (lastDir && lastDir !== dir) { jr.classList.remove('flip'); void jr.offsetWidth; jr.classList.add('flip'); }
  lastDir = dir;
}

function setTrip(trip) {
  const before = tripDir();
  state.trip = trip; store.set('trip', trip);
  updateEta(); renderStops();
  if (tripDir() !== before) flyToStop();
}

function boardingStop() {
  const r = state.route;
  return tripDir() === 'home' ? r.stops[0] : r.stops.find(x => x.id === state.stopId);
}

function updateToMrt() {
  const r = state.route;
  const firstIdx = r.stops.findIndex(s => s.id === state.stopId);
  const stop = r.stops[firstIdx];
  const live = [];
  for (const [id, b] of state.buses) {
    b.eta = null;
    if (!b.onRoute || b.dist == null || b.lost) continue;
    const pos = estDist(b), lag = 0;
    const idx = r.stopIndexAfter(state.stopId, pos);
    if (idx >= 0) {
      const target = r.stops[idx];
      let eta = Math.max(0, r.timeAt(target.dist) - r.timeAt(pos) - lag);
      if (pos < 0.25 && b.fix.speed < 3) { // resting at the start of the loop: it waits for its timetabled departure
        const nowS = klNow().secs, dep = todaysDepartures().find(d => d >= nowS - 60);
        if (dep != null) eta += Math.max(0, dep - nowS);
      }
      b.eta = eta;
      live.push({ id, eta, age: Math.round(Date.now() / 1000 - b.fix.timestamp), stops: r.stopsBetween(pos, target.dist), plate: b.fix.plate, distKm: target.dist - pos });
    } else {
      // Already past the stop: it finishes this loop, then starts the next timetabled trip.
      const nowS = klNow().secs, atTerminus = nowS + Math.max(0, r.duration - r.timeAt(pos) - lag);
      const dep = todaysDepartures().find(d => d >= atTerminus - 60);
      if (dep == null) continue;
      const eta = dep - nowS + stop.t;
      b.eta = eta;
      live.push({ id, eta, nextTrip: true, dep, stops: r.stopsBetween(pos, r.length) + firstIdx, plate: b.fix.plate,
                  distKm: r.length - pos + stop.dist });
    }
  }
  live.sort((a, b) => a.eta - b.eta);
  const next = live[0];
  state.nextBusId = next?.id ?? null;

  // hero
  const sched = scheduledArrivals(firstIdx, 8);
  const now = klNow().secs;
  if (next) {
    setBigEta(next.eta);
    $('etaTitle').textContent = `${next.plate} is ${next.stops === 0 ? 'at the next stop' : next.stops + ' stop' + (next.stops > 1 ? 's' : '') + ' away'}`;
    const hu = relText(usualDelay('h_' + stop.id, next.dep ?? matchDep(now + next.eta - stop.t)));
    $('etaSub').textContent = (hu ? `This trip is ${hu} · ` : '') + (next.nextTrip
      ? `Finishing its loop first, then leaves ${title(r.stops[0].name).replace(/ Pintu \w+$/, "")} at ${hhmm(next.dep)}`
      : `${next.distKm.toFixed(1)} km away · last GPS ${next.age}s ago, position estimated`);
    const total = Math.max(next.distKm, 0.01), span = Math.min(6, Math.max(2, total * 1.2));
    const pct = Math.max(0, Math.min(1, 1 - total / span));
    $('strip').classList.add('has-bus');
    $('stripBus').style.left = `calc(${pct * 100}% * .94)`; $('stripFill').style.width = `${pct * 94}%`;
  } else {
    const s = sched.find(x => x.at >= now);
    $('strip').classList.remove('has-bus'); $('stripFill').style.width = '0';
    if (s) {
      setBigEta(s.at - now);
      $('etaTitle').textContent = state.buses.size ? 'No bus heading to your stop yet' : 'No T801 bus on the road right now';
      const su = relText(usualDelay('h_' + stop.id, s.dep));
      $('etaSub').textContent = `Next by timetable at ${hhmm(s.at)} (leaves Kwasa Sentral ${hhmm(s.dep)})${su ? ` · ${su}` : ''}`;
    } else {
      $('etaNum').textContent = '--'; $('etaUnit').textContent = '';
      $('etaTitle').textContent = 'No more buses today'; $('etaSub').textContent = 'Check back in the morning';
    }
  }

  // list
  $('listTitle').textContent = `Buses to ${title(stop.name)}`;
  const ul = $('arrivals'); ul.innerHTML = '';
  const rows = live.map(l => ({ tag: 'live', what: `${l.plate}`, sub: l.nextTrip ? `Next loop, leaves ${hhmm(l.dep)}` : `${l.stops} stop${l.stops === 1 ? '' : 's'} away`, mins: Math.round(l.eta / 60), at: now + l.eta }));
  for (const x of rows) { const u = relText(usualDelay('h_' + stop.id, matchDep(x.at - stop.t))); if (u) x.sub += ` · ${u}`; }
  for (const s of sched) {
    if (rows.length >= 6) break;
    if (rows.some(x => Math.abs(x.at - s.at) < 6 * 60)) continue; // probably the live bus already shown
    const u = relText(usualDelay('h_' + stop.id, s.dep));
    rows.push({ tag: 'sched', what: 'Timetable', sub: `Leaves ${title(r.stops[0].name).replace(/ Pintu \w+$/, '')} ${hhmm(s.dep)}${u ? ` · ${u}` : ''}`, mins: Math.round((s.at - now) / 60), at: s.at });
  }
  rows.sort((a, b) => a.at - b.at);
  for (const x of rows) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="tag ${x.tag}">${x.tag === 'live' ? 'Live' : 'Sched'}</span><div class="what"><div></div><div class="eta-sub"></div></div><div class="when">${whenCell(x.mins, x.at)}</div>`;
    li.querySelector('.what div').textContent = x.what; li.querySelector('.what .eta-sub').textContent = x.sub;
    ul.appendChild(li);
  }
  if (!rows.length) ul.innerHTML = '<li><div class="what eta-sub">Nothing more scheduled today.</div></li>';

  updateRelNote();
  updateLiveBadge();
  if (next) checkAlert(`${next.id}|${state.buses.get(next.id)?.fix.tripId}|${state.stopId}`, next.eta,
    `${ROUTE} arriving in ${Math.max(0, Math.round(next.eta / 60))} min`,
    `${next.plate} is ${next.stops} stop${next.stops === 1 ? '' : 's'} from ${title(stop.name)}`, `min to ${title(stop.name)}`, next.plate);
}

// ---------- To Home: departures from the start of the loop (MRT Kwasa Sentral) ----------
function updateDepartures() {
  const r = state.route, origin = r.stops[0];
  const homeIdx = r.stops.findIndex(s => s.id === state.stopId), home = r.stops[homeIdx];
  const now = klNow().secs;
  // departures still to come today (fall back to tomorrow's first ones)
  let deps = todaysDepartures().filter(d => d >= now - 60).map(d => ({ dep: d, day: 0 }));
  if (deps.length < 4) {
    const day = klDay(1), p = r.pattern;
    const tmr = [...new Set(activeServices(day).flatMap(sv => p.departures[sv] || []))].sort((a, b) => a - b);
    deps = deps.concat(tmr.slice(0, 4 - deps.length).map(d => ({ dep: d + 86400, day: 1 })));
  }
  // where each live bus will be free to start a trip from the station
  const buses = [];
  let leaving = null;
  for (const [id, b] of state.buses) {
    b.eta = null;
    if (!b.onRoute || b.dist == null || b.lost) continue;
    const pos = estDist(b);
    if (pos < 0.35 && b.fix.speed >= 3) { leaving = { id, plate: b.fix.plate }; continue; }  // pulling out right now
    const atStation = pos < 0.25 || pos > r.length - 0.12;
    const avail = atStation ? now : now + Math.max(0, r.duration - r.timeAt(pos));
    buses.push({ id, plate: b.fix.plate, avail, atStation, stopsLeft: r.stopsBetween(pos, r.length), kmLeft: Math.max(0, r.length - pos) });
  }
  buses.sort((a, b) => a.avail - b.avail);
  const rows = deps.slice(0, 6).map(d => {
    const i = buses.findIndex(b => b.avail <= d.dep + 15 * 60);
    const bus = i >= 0 ? buses.splice(i, 1)[0] : null;
    const pred = bus ? Math.max(d.dep, bus.avail + (bus.atStation ? 0 : 120)) : d.dep;  // ~2 min turnaround
    if (bus) state.buses.get(bus.id).eta = pred - now;
    return { ...d, bus, pred, late: Math.round((pred - d.dep) / 60) };
  });
  const next = rows.find(x => x.pred >= now - 30);
  state.nextBusId = next?.bus?.id ?? null;

  // hero
  $('strip').classList.toggle('has-bus', !!next?.bus && !next.bus.atStation);
  if (next) {
    setBigEta(next.pred - now);
    $('etaTitle').textContent = next.bus
      ? (next.bus.atStation ? `${next.bus.plate} is waiting at the station` : `${next.bus.plate} is ${next.bus.stopsLeft} stop${next.bus.stopsLeft === 1 ? '' : 's'} from the station`)
      : `Next departure from ${title(origin.name).replace(/ Pintu \w+$/, "")}`;
    const du = relText(usualDelay('d', next.dep));
    $('etaSub').textContent = `Leaves ${hhmm(next.pred)}${next.late > 0 ? ` (${next.late} min late)` : du ? ` (${du})` : ''} · home at ${title(home.name)} ~${hhmm(next.pred + home.t)}`
      + (leaving ? ` · ${leaving.plate} is pulling out now` : '');
    if (next.bus && !next.bus.atStation) {
      const span = Math.max(2, Math.min(14.6, next.bus.kmLeft * 1.2)), pct = Math.max(0, Math.min(1, 1 - next.bus.kmLeft / span));
      $('stripBus').style.left = `calc(${pct * 100}% * .94)`; $('stripFill').style.width = `${pct * 94}%`;
    } else $('stripFill').style.width = '0';
  } else {
    $('etaNum').textContent = '--'; $('etaUnit').textContent = '';
    $('etaTitle').textContent = 'No more departures today'; $('etaSub').textContent = 'Check back in the morning';
  }

  // list
  $('listTitle').textContent = `Leaving ${title(origin.name).replace(/ Pintu \w+$/, "")}`;
  const ul = $('arrivals'); ul.innerHTML = '';
  for (const x of rows) {
    if (x.pred < now - 30) continue;
    const li = document.createElement('li');
    const tag = x.bus ? 'live' : 'sched';
    li.innerHTML = `<span class="tag ${tag}">${x.bus ? 'Live' : 'Sched'}</span><div class="what"><div></div><div class="eta-sub"></div></div><div class="when">${whenCell(Math.round((x.pred - now) / 60), x.pred)}</div>`;
    li.querySelector('.what div').textContent = x.bus ? `${x.bus.plate}${x.bus.atStation ? ' · at station' : ''}` : (x.day ? 'Tomorrow' : 'Timetable');
    const du = relText(usualDelay('d', x.dep));
    li.querySelector('.what .eta-sub').textContent = `Home ~${hhmm(x.pred + home.t)}${x.late > 0 ? ` · ${x.late} min late` : du ? ` · ${du}` : ''}`;
    ul.appendChild(li);
  }
  updateRelNote();
  updateLiveBadge();
  if (next) checkAlert(`dep|${next.dep}|${next.day}`, next.pred - now,
    `${ROUTE} leaves in ${Math.max(0, Math.round((next.pred - now) / 60))} min`,
    `${next.bus ? next.bus.plate : 'The next bus'} leaves ${title(origin.name)} at ${hhmm(next.pred)}`, `min until it leaves ${title(origin.name)}`, next.bus?.plate || ROUTE);
}

// Full-map view: frame the next bus together with the stop you board at.
function frameBusAndStop() {
  const s = boardingStop(), b = state.buses.get(state.nextBusId);
  if (!s) return;
  setFollow(false);
  if (!b?.render) { map.easeTo({ center: [s.lon, s.lat], zoom: 15.5, duration: 1200 }); return; }
  const bounds = new maplibregl.LngLatBounds([s.lon, s.lat], [s.lon, s.lat]).extend([b.render.lon, b.render.lat]);
  map.fitBounds(bounds, { padding: { top: 140, bottom: 140, left: 50, right: 90 }, maxZoom: 16.5,
    pitch: state.view3d ? 55 : 0, bearing: map.getBearing(), duration: 1600 });
}

function syncMini() {
  $('miniNum').textContent = $('etaNum').textContent; $('miniUnit').textContent = $('etaUnit').textContent;
  $('miniKicker').textContent = $('etaKicker').textContent; $('miniTitle').textContent = $('etaTitle').textContent;
}

// ---------- reliability: learn how late each timetabled trip usually runs ----------
// Samples are kept on this device only: { d: {depSecs: [[ymd, delaySec], ...]}, h_<stopId>: {...} }
const REL_KEY = 'rel.' + ROUTE;
let rel = store.get(REL_KEY, {});
const klSecsOf = unix => (((unix + 8 * 3600) % 86400) + 86400) % 86400;
function recordDelay(kind, actualSecs, offsetFromDep) {
  // match to the timetabled departure this run most likely belongs to (from 5 min early to 25 min late)
  const deps = todaysDepartures();
  let best = null;
  for (const d of deps) {
    const delay = actualSecs - (d + offsetFromDep);
    if (delay >= -300 && delay <= 1500 && (best == null || Math.abs(delay) < Math.abs(best.delay))) best = { d, delay };
  }
  if (!best) return;
  const day = klDay(0).ymd, bucket = (rel[kind] ||= {}), arr = (bucket[best.d] ||= []);
  if (arr.some(x => x[0] === day)) return;              // one sample per trip per day
  arr.push([day, Math.round(best.delay)]);
  if (arr.length > 12) arr.splice(0, arr.length - 12);
  store.set(REL_KEY, rel);
}
function observeTrip(old, v, dist) {
  const r = state.route;
  if (!r || !old?.onRoute || old.dist == null || v.timestamp <= old.fix.timestamp) return;
  const dt = v.timestamp - old.fix.timestamp;
  if (dt > 600 || dist - old.dist > 4 || dist < old.dist) return;   // gap too big or not a forward move
  // left Kwasa Sentral: back-date to when it was at the start of the loop
  if (old.dist < 0.4 && dist >= 0.4 && dist < 2.5) recordDelay('d', klSecsOf(v.timestamp) - r.timeAt(dist), 0);
  // passed the home stop: interpolate the moment it went by
  const home = r.stops.find(x => x.id === state.stopId);
  if (home && old.dist < home.dist && dist >= home.dist) {
    const at = old.fix.timestamp + (home.dist - old.dist) / Math.max(1e-6, dist - old.dist) * dt;
    recordDelay('h_' + home.id, klSecsOf(at), home.t);
  }
}
function matchDep(secs) {   // nearest timetabled departure to a time
  let best = null; for (const d of todaysDepartures()) if (best == null || Math.abs(d - secs) < Math.abs(best - secs)) best = d;
  return best ?? secs;
}
function usualDelay(kind, dep) {
  const arr = rel[kind]?.[((dep % 86400) + 86400) % 86400];
  if (!arr || arr.length < 2) return null;
  const v = arr.map(x => x[1]).sort((a, b) => a - b), mid = v.length >> 1;
  return { min: Math.round((v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2) / 60), n: v.length };
}
function relText(u) {
  if (!u) return '';
  return Math.abs(u.min) <= 1 ? 'usually on time' : u.min > 0 ? `usually ${u.min} min late` : `usually ${-u.min} min early`;
}
const relSamples = () => Object.values(rel).reduce((n, b) => n + Object.values(b).reduce((m, a) => m + a.length, 0), 0);

// ---------- service disruption banner ----------
function updateRelNote() {
  const n = relSamples();
  $('relNote').textContent = n < 2
    ? 'Bas Mana? learns how late each trip usually runs while the app is open. Hints like "usually 5 min late" appear after it has seen a trip on two days.'
    : `Delay hints are learned on this phone from ${n} trip${n === 1 ? '' : 's'} seen so far. They improve the more you use the app.`;
}

function updateBanner() {
  const el = $('banner'); if (!el || !state.route) return;
  const now = klNow().secs, r = state.route, deps = todaysDepartures();
  let msg = '', kind = 'warn';
  if (state.feedFailSince && Date.now() - state.feedFailSince > 60e3) {
    msg = `<b>Can't reach live bus data.</b> Check your internet connection. Times shown are from the timetable.`; kind = 'err';
  } else if (state.lastFetch && deps.length) {
    // a timetabled bus should be on the road now (left 3+ min ago and not yet finished its loop)
    const shouldRun = deps.some(d => now - d >= 180 && now - d <= r.duration);
    const liveNow = [...state.buses.values()].some(b => !b.lost && b.onRoute);
    // silence we actually watched: since the last live bus this session, or since the app opened
    const seenThisVisit = (state.lastLiveAt || 0) >= state.openedAt;
    const silentMin = Math.round((Date.now() - Math.max(state.lastLiveAt || 0, state.openedAt)) / 60e3);
    if (shouldRun && !liveNow && silentMin >= (seenThisVisit ? 15 : 5)) {
      msg = `<b>${ROUTE} service may be disrupted.</b> No bus has shown up in the live feed for ${fmtMin(silentMin)}, though one should be running. Times shown are from the timetable.`;
    }
  }
  el.hidden = !msg; el.className = 'banner glass ' + kind; if (msg) $('bannerText').innerHTML = msg;
}

function updateLiveBadge() {
  updateBanner();
  syncMini();
  const el = $('liveStatus');
  el.classList.toggle('on', state.feedOk); el.classList.toggle('err', !state.feedOk && state.lastFetch === 0 ? false : !state.feedOk);
  if (!state.lastFetch) { $('liveText').textContent = state.feedOk ? 'Live' : 'Connecting'; return; }
  const ago = Math.round((Date.now() - state.lastFetch) / 1000);
  const n = [...state.buses.values()].filter(b => !b.lost).length, idle = state.buses.size - n;
  $('liveText').textContent = `${state.feedOk ? 'Live' : 'Offline'} · ${n} bus${n === 1 ? '' : 'es'} on route${idle ? ` + ${idle} resting` : ''} · ${ago < 5 ? 'just now' : ago + 's ago'}`;
}

// ---------- alerts ----------
let audioCtx;
function chime() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime;
    [880, 1175, 1568].forEach((f, i) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(audioCtx.destination);
      g.gain.setValueAtTime(0.0001, t + i * 0.18); g.gain.exponentialRampToValueAtTime(0.35, t + i * 0.18 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.6);
      o.start(t + i * 0.18); o.stop(t + i * 0.18 + 0.65);
    });
  } catch { /* audio blocked */ }
}

async function notify(titleText, body) {
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      const reg = await navigator.serviceWorker?.getRegistration();
      const opts = { body, tag: 'bus-arrival', renotify: true, requireInteraction: true, vibrate: [300, 120, 300, 120, 600], icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' };
      if (reg) await reg.showNotification(titleText, opts); else new Notification(titleText, opts);
    }
  } catch (e) { console.warn('notify failed', e); }
  navigator.vibrate?.([300, 120, 300, 120, 600]);
}

function checkAlert(key, etaSec, titleText, bodyText, unitText, plate) {
  if (!state.alertOn || etaSec == null) return;
  if (etaSec <= state.alertMin * 60 + 20 && etaSec >= -30 && !state.alerted.has(key)) {
    state.alerted.add(key); store.set('alerted', [...state.alerted].slice(-30));
    chime();
    notify(titleText, bodyText);
    $('arriveNum').textContent = Math.max(0, Math.round(etaSec / 60)); $('arriveUnit').textContent = unitText; $('arrivePlate').textContent = plate;
    $('arrive').hidden = false;
  }
}

let wakeLock = null;
async function syncWakeLock() {
  const want = state.alertOn && $('wakeLock').checked && !document.hidden;
  try {
    if (want && !wakeLock && 'wakeLock' in navigator) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => wakeLock = null); }
    else if (!want && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { wakeLock = null; }
}

function renderAlertUi() {
  const home = state.route && tripDir() === 'home';
  $('btnAlert').setAttribute('aria-pressed', state.alertOn);
  $('alertMin').textContent = state.alertMin;
  $('alertSub').textContent = home ? 'Alert me before it leaves the MRT' : 'Alert me when the bus is';
  $('alertTitle').textContent = state.alertOn ? `Alert on · ${state.alertMin} min before` : (home ? 'Departure alert off' : 'Arrival alert off');
}

// ---------- UI ----------
function setStop(id) {
  state.stopId = id; store.set('stop.' + ROUTE, id);
  const s = state.route.stops.find(x => x.id === id);
  renderStops(); updateEta();
}

function buildPicker() {
  const list = $('stopList'), q = $('stopSearch').value.trim().toLowerCase();
  list.innerHTML = '';
  const seen = new Set();
  state.route.stops.forEach((s, i) => {
    if (seen.has(s.id)) return; seen.add(s.id);
    if (q && !s.name.toLowerCase().includes(q)) return;
    const li = document.createElement('li');
    if (s.id === state.stopId) li.className = 'sel';
    li.innerHTML = `<button><span class="pin"></span><span class="nm"></span><span class="mins">+${Math.round(s.t / 60)} min</span></button>`;
    li.querySelector('.nm').textContent = title(s.name);
    li.querySelector('button').onclick = () => {
      setStop(s.id); $('picker').hidden = true;
      flyToStop();
    };
    list.appendChild(li);
  });
}

function flyToStop() {
  const s = boardingStop();
  setFollow(false);
  map.flyTo({ center: [s.lon, s.lat], zoom: 16.4, pitch: state.view3d ? 62 : 0, bearing: map.getBearing() + 40, duration: 2200, essential: true });
}

function fitRoute(animate = true) {
  const b = new maplibregl.LngLatBounds();
  state.route.shape.forEach(p => b.extend([p[0], p[1]]));
  setFollow(false);
  map.fitBounds(b, { padding: { top: 120, bottom: innerWidth >= 900 ? 60 : 330, left: innerWidth >= 900 ? 440 : 30, right: 70 },
    pitch: state.view3d ? 50 : 0, bearing: state.view3d ? -20 : 0, duration: animate ? 1800 : 0 });
}

function setFollow(on) {
  state.follow = on; $('btnFollow').classList.toggle('active', on);
  if (on) {
    const b = state.buses.get(state.nextBusId) || [...state.buses.values()][0];
    if (!b?.render) { state.follow = false; $('btnFollow').classList.remove('active'); toast('No bus on the road to follow yet'); return; }
    map.flyTo({ center: [b.render.lon, b.render.lat], zoom: 17.2, pitch: 68, bearing: b.render.bearing, duration: 1800 });
  }
}

function toast(msg) {
  $('etaSub').textContent = msg;
}

function wireUi() {
  $('jrSwap').onclick = () => setTrip(tripDir() === 'mrt' ? 'home' : 'mrt');
  $('autoDir').onchange = () => setTrip($('autoDir').checked ? 'auto' : tripDir());
  const openPicker = () => { $('picker').hidden = false; $('stopSearch').value = ''; buildPicker(); };
  $('jrA').onclick = $('jrB').onclick = e => { if (e.currentTarget.dataset.kind === 'home') openPicker(); };
  $('closePicker').onclick = () => $('picker').hidden = true;
  $('picker').onclick = e => { if (e.target === $('picker')) $('picker').hidden = true; };
  $('stopSearch').oninput = buildPicker;
  // Panel has three sizes on phones: mini (full map), normal, open (list).
  const sheet = $('sheet');
  const setSheet = mode => {
    sheet.classList.toggle('mini', mode === 'mini'); sheet.classList.toggle('open', mode === 'open');
    $('btnFull').setAttribute('aria-pressed', mode === 'mini');
    $('btnFull').title = $('btnFull').ariaLabel = mode === 'mini' ? 'Show panel' : 'Full map';
    if (mode !== 'open') sheet.scrollTop = 0;
    syncMini();
  };
  const mode = () => sheet.classList.contains('mini') ? 'mini' : sheet.classList.contains('open') ? 'open' : 'normal';
  $('btnFull').onclick = () => {
    const going = mode() !== 'mini';
    setSheet(going ? 'mini' : 'normal');
    if (going) frameBusAndStop();
  };
  $('miniBar').onclick = () => setSheet('normal');
  $('grabber').onclick = () => setSheet(mode() === 'normal' ? 'open' : 'normal');
  let sy = null;
  sheet.addEventListener('touchstart', e => { sy = sheet.scrollTop <= 0 ? e.touches[0].clientY : null; }, { passive: true });
  sheet.addEventListener('touchend', e => {
    if (sy == null) return; const dy = e.changedTouches[0].clientY - sy; sy = null;
    const m = mode();
    if (dy < -40) setSheet(m === 'mini' ? 'normal' : 'open');
    else if (dy > 50) setSheet(m === 'open' ? 'normal' : 'mini');
  }, { passive: true });
  $('btnStop').onclick = flyToStop;
  $('btnRoute').onclick = () => fitRoute();
  $('btnFollow').onclick = () => setFollow(!state.follow);
  $('btnView').onclick = () => {
    state.view3d = !state.view3d; store.set('view3d', state.view3d);
    $('btnView').textContent = state.view3d ? '3D' : '2D';
    map.easeTo({ pitch: state.view3d ? 60 : 0, bearing: state.view3d ? map.getBearing() || -20 : 0, duration: 1000 });
  };
  $('btnView').textContent = state.view3d ? '3D' : '2D';
  $('btnAlert').onclick = async () => {
    state.alertOn = !state.alertOn; store.set('alertOn', state.alertOn);
    if (state.alertOn) {
      chime(); // unlocks audio on iOS / Chrome with this tap
      if ('Notification' in window && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch { } }
    }
    renderAlertUi(); syncWakeLock(); updateEta();
  };
  $('minus').onclick = () => { state.alertMin = Math.max(1, state.alertMin - 1); store.set('alertMin', state.alertMin); renderAlertUi(); };
  $('plus').onclick = () => { state.alertMin = Math.min(30, state.alertMin + 1); store.set('alertMin', state.alertMin); renderAlertUi(); };
  $('arriveOk').onclick = () => $('arrive').hidden = true;
  $('wakeLock').checked = store.get('wake', true);
  $('wakeLock').onchange = () => { store.set('wake', $('wakeLock').checked); syncWakeLock(); };
  document.addEventListener('visibilitychange', () => { syncWakeLock(); if (!document.hidden) poll(); });
  renderAlertUi();

  let deferred;
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('btnInstall').hidden = false; });
  $('btnInstall').onclick = async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; $('btnInstall').hidden = true; };
}

// ---------- boot ----------
async function boot() {
  wireUi();
  try { await loadRoute(); }
  catch (e) { $('routeName').textContent = e.message; return; }
  // Bring back buses seen recently (they may be resting and missing from the feed).
  for (const f of store.get('seen.' + ROUTE, [])) {
    if (Date.now() / 1000 - f.timestamp > LOST_KEEP_S) continue;
    const proj = state.route.project(f.lon, f.lat, f.bearing, f.speed, null);
    const onRoute = !!proj && proj.off < 120;
    state.buses.set(f.id, { fix: f, onRoute, dist: onRoute ? proj.dist : null, lost: true, eta: null });
  }
  const ready = () => {
    styleMap(); addRouteLayers(); renderStops(); setTimeout(() => updateDaylight(true), 0);
    fitRoute(false);
    // cinematic intro: sweep in to the user's stop then settle on the route
    const s = boardingStop();
    setTimeout(() => map.flyTo({ center: [s.lon, s.lat], zoom: 15.2, pitch: state.view3d ? 58 : 0, bearing: -35, duration: 3200, essential: true }), 400);
    requestAnimationFrame(frame);
  };
  if (map.isStyleLoaded()) ready(); else map.once('load', ready);
  await poll();
  setInterval(poll, POLL_MS);
  setInterval(() => { updateLiveBadge(); }, 1000);
  setInterval(() => { if (!state.buses.size) updateEta(); }, 30000);
}
boot();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('sw', e));
}
