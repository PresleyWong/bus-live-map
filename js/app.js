import { decodeVehicles, hasPlausibleTime } from './gtfsrt.js';
import { Route, footprint, circle, metersBetween } from './route.js';
import { Timetable, clockDiff } from './timetable.js';
import { BusLayer } from './bus3d.js';
import { LandmarkLayer } from './landmarks.js';
import { sunPosition, daylight } from './sun.js';

// ---------- config ----------
const params = new URLSearchParams(location.search);
const ROUTE = (params.get('route') || 'T801').toUpperCase();
// The feed gets a new version every 30 s and allows 4 requests a minute per address.
const FEED_PERIOD_MS = 30000, MIN_POLL_MS = 16000, BUSY_WAIT_MS = 30000;
const TURNAROUND_S = 120;    // least time a bus rests at the station between trips
const TRACK_GAP_S = 240;     // after a longer silence the previous position no longer tells us which pass a bus is on
const LOST_KEEP_S = 20 * 60; // how long to keep a bus that left the feed
const FEED = cat => `https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana/?category=${cat}`;
const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const EXAMPLE_STOP = { T801: '12003190' }; // Mahogany Residences: shown, and labelled as an example, until a stop is chosen
// The timetable's own name, "MRT Kwasa Sentral - Seksyen 6. 7. 8. 9 Kota Damansara", doesn't fit on a phone.
const SHORT_NAME = { T801: 'Kwasa Sentral – Kota Damansara' };

const store = {
  get(k, d) { try { const v = localStorage.getItem('blm.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('blm.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const $ = id => document.getElementById(id);
const DEBUG = params.has('debug');
const state = {
  data: null, route: null, timetable: null, stopId: null,
  buses: new Map(),           // id -> {fix, dist, from, to, t0, render}
  lastFetch: 0, feedOk: false,
  alertOn: store.get('alertOn', false), alertMin: store.get('alertMin', 5),
  alerted: new Set(store.get('alerted', [])),
  follow: false, framing: true,              // framing: keep the next bus and your stop in view until the map is moved by hand
  mapReady: false, view3d: store.get('view3d', true),
  trip: store.get('trip', 'auto'),           // 'auto' | 'mrt' | 'home'
  tripDay: store.get('tripDay', ''),         // the day `trip` was chosen for, or 'always'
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
const whenCell = (mins, at) => mins < 1 ? `Now<small>${hhmm(at)}</small>`
  : mins < 60 ? `${mins}<span class="unit"> min</span><small>${hhmm(at)}</small>`
  : `${hhmm(at).replace(' ', '<span class="unit"> ')}</span><small>in ${fmtMin(mins)}</small>`;
function arrivalRow(live, what, sub, mins, at) {
  const li = document.createElement('li');
  li.innerHTML = `<div class="what"><div class="what-t"><span></span>${live ? '<span class="tag">Live</span>' : ''}</div><div class="eta-sub"></div></div><div class="when">${whenCell(mins, at)}</div>`;
  li.querySelector('.what-t span').textContent = what; li.querySelector('.eta-sub').textContent = sub;
  return li;
}
// Clock time and punctuality beside the big number. `late` is minutes, or null when there is no live bus.
function setArrival(sec, late) {
  const st = $('etaStatus');
  state.etaSec = sec;
  $('etaClock').textContent = sec == null ? '' : hhmm(klNow().secs + sec);
  st.textContent = sec == null ? '' : late === undefined ? 'Live' : late == null ? 'Timetable' : capital(lateText(late)).replace('Running ', '');
  st.dataset.kind = late === null || sec == null ? 'plain' : late >= 2 ? 'late' : 'ok';
}
// Big hero number: minutes when it's soon, a clock time when it's over an hour away.
function setBigEta(sec) {
  const m = Math.round(sec / 60), k = $('etaKicker');
  k.textContent = k.textContent.replace(/ (in|at)$/, m < 1 ? '' : m >= 60 ? ' at' : ' in');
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
map.addControl(new maplibregl.AttributionControl({ compact: false }), 'bottom-left');
map.once('style.load', () => styleMap()); // before the first tiles, so a dark phone doesn't flash a light map
if (DEBUG) window.__map = map;

// ---------- light / dark map ----------
// The base style (OpenFreeMap liberty) is a light style. When the phone is set to dark we re-tint it, so the map matches the panel.
const darkPhone = matchMedia('(prefers-color-scheme: dark)');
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
  darkPhone.addEventListener('change', () => updateDaylight(true));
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
  // Light: shadows follow the real sun, held above the horizon. Dark: always a night scene with lit windows.
  const isDay = !darkPhone.matches, real = sunNow();
  const sun = { az: real.az, alt: isDay ? Math.max(real.alt, 0.35) : Math.min(real.alt, -0.2) }, f = daylight(sun.alt);
  state.sun = sun; state.daylight = f;
  if (force || isDay !== state.isDay) {
    state.isDay = isDay;
    document.body.classList.toggle('day', isDay);
    // our own label layers (added after the base style was themed)
    const own = { 'stop-labels': isDay ? ['#1d2a44', '#ffffff'] : ['#c8d6f0', '#0b1220'],
      'my-stop-label': isDay ? ['#0058d0', '#ffffff'] : ['#7ab8ff', '#0b1220'] };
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

// Rounded orange tag that stretches to fit the text, drawn at twice its size for sharp edges.
function addBusTag() {
  const w = 56, h = 48, r = 18, c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d');
  g.fillStyle = '#ff9500'; g.strokeStyle = '#ffffff'; g.lineWidth = 4;
  g.beginPath(); g.moveTo(r + 2, 2); g.arcTo(w - 2, 2, w - 2, h - 2, r); g.arcTo(w - 2, h - 2, 2, h - 2, r); g.arcTo(2, h - 2, 2, 2, r); g.arcTo(2, 2, w - 2, 2, r); g.closePath();
  g.fill(); g.stroke();
  map.addImage('bus-tag', g.getImageData(0, 0, w, h), { pixelRatio: 2, stretchX: [[22, 34]], stretchY: [[22, 26]], content: [14, 8, 42, 40] });
}

function addRouteLayers() {
  const r = state.route;
  map.addSource('route', { type: 'geojson', data: r.geojsonLine(), lineMetrics: true });
  map.addLayer({ id: 'route-glow', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 6, 17, 14], 'line-opacity': 0.9 } });
  map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 11, 3, 17, 9],
             'line-color': '#007aff' } });
  map.addLayer({ id: 'route-arrows', type: 'symbol', source: 'route',
    layout: { 'symbol-placement': 'line', 'symbol-spacing': 90, 'text-field': '›', 'text-size': ['interpolate', ['linear'], ['zoom'], 12, 14, 17, 26],
              'text-keep-upright': false, 'text-allow-overlap': true, 'text-font': ['Noto Sans Bold'] },
    paint: { 'text-color': '#ffffff', 'text-opacity': 0.85 } });

  map.addSource('stops', { type: 'geojson', data: empty });
  map.addSource('stop-points', { type: 'geojson', data: empty });
  map.addLayer({ id: 'stop-pillars', type: 'fill-extrusion', source: 'stops',
    paint: { 'fill-extrusion-color': ['case', ['get', 'mine'], '#007aff', '#ffffff'], 'fill-extrusion-height': ['get', 'h'],
             'fill-extrusion-base': 0, 'fill-extrusion-opacity': 0.88 } });
  map.addLayer({ id: 'stop-dots', type: 'circle', source: 'stop-points',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, ['case', ['get', 'mine'], 8, 2.5], 16, ['case', ['get', 'mine'], 11, 6]],
             'circle-color': ['case', ['get', 'mine'], '#007aff', '#ffffff'], 'circle-stroke-width': 2.5,
             'circle-stroke-color': ['case', ['get', 'mine'], '#ffffff', '#007aff'], 'circle-pitch-alignment': 'map' } });
  map.addLayer({ id: 'stop-labels', type: 'symbol', source: 'stop-points', minzoom: 14.5,
    filter: ['!', ['get', 'mine']],
    layout: { 'text-field': ['get', 'name'], 'text-size': 11, 'text-offset': [0, 1.3], 'text-anchor': 'top', 'text-font': ['Noto Sans Regular'],
              'text-max-width': 9 },
    paint: { 'text-color': '#c8d6f0', 'text-halo-color': '#0b1220', 'text-halo-width': 1.5 } });

  map.addSource('buses', { type: 'geojson', data: empty });
  map.addSource('bus-points', { type: 'geojson', data: empty });
  map.addLayer({ id: 'bus-halo', type: 'circle', source: 'bus-points',
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 10, 17, 46], 'circle-color': ['case', ['get', 'next'], '#ff9500', '#ffb866'],
             'circle-opacity': 0.18, 'circle-blur': 0.8, 'circle-pitch-alignment': 'map' } });
  map.addLayer({ id: 'bus-body', type: 'fill-extrusion', source: 'buses',
    paint: { 'fill-extrusion-color': ['get', 'color'], 'fill-extrusion-height': ['get', 'top'], 'fill-extrusion-base': ['get', 'base'],
             'fill-extrusion-opacity': 1, 'fill-extrusion-vertical-gradient': true } });
  addBusTag();
  // The name sits above the stop, and moves to a free side when a bus tag is there. It is drawn over the 3D buildings.
  map.addLayer({ id: 'my-stop-label', type: 'symbol', source: 'stop-points', filter: ['get', 'mine'],
    layout: { 'text-field': ['get', 'name'], 'text-size': 13, 'text-font': ['Noto Sans Bold'], 'text-justify': 'auto',
              'text-variable-anchor-offset': ['bottom', [0, -2.4], 'top', [0, 1.4], 'right', [-1.4, 0], 'left', [1.4, 0]],
              'text-allow-overlap': true, 'text-max-width': 12 },
    paint: { 'text-color': '#0058d0', 'text-halo-color': '#ffffff', 'text-halo-width': 2 } });
  map.addLayer({ id: 'bus-labels', type: 'symbol', source: 'bus-points',
    layout: { 'icon-image': ['case', ['get', 'next'], 'bus-tag', ''], 'icon-text-fit': 'both', 'icon-allow-overlap': true,
              'symbol-sort-key': ['case', ['get', 'next'], 1, 0],
              'text-field': ['get', 'label'], 'text-size': 12, 'text-offset': ['interpolate', ['linear'], ['zoom'], 13, ['literal', [0, -1.4]], 15.5, ['literal', [0, -2]], 18, ['literal', [0, -4.5]], 21, ['literal', [0, -12]]], 'text-anchor': 'bottom', 'text-font': ['Noto Sans Bold'],
              'text-allow-overlap': true }, // always shown, and other labels keep clear of it
    paint: { 'text-color': ['case', ['get', 'next'], '#1c1c1e', '#ffffff'],
             'text-halo-color': ['case', ['get', 'next'], 'rgba(255, 149, 0, 0)', '#5a4630'], 'text-halo-width': 2.2 } });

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
  // moved by hand (not by the app): leave the view alone from now on
  for (const ev of ['dragstart', 'zoomstart', 'rotatestart', 'pitchstart']) map.on(ev, e => { if (e.originalEvent) state.framing = false; });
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
  popup?.remove(); state.framing = false;
  const el = document.createElement('div');
  el.innerHTML = `<div class="pop-name"></div>`;
  el.firstChild.textContent = title(s.name);
  if (id !== state.route.stops[0].id && (id !== state.stopId || !state.stopChosen)) {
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
    const color = b.lost ? '#6b7690' : next ? '#ff9500' : '#ffb866';
    bodies.push({ type: 'Feature', properties: { color, base: 1.5 * k, top: 11 * k }, geometry: { type: 'Polygon', coordinates: [footprint(p.lon, p.lat, p.bearing, sc(BODY))] } });
    bodies.push({ type: 'Feature', properties: { color: '#1b2236', base: 11 * k, top: 12.5 * k }, geometry: { type: 'Polygon', coordinates: [footprint(p.lon, p.lat, p.bearing, sc(ROOF))] } });
    bodies.push({ type: 'Feature', properties: { color: '#d8f4ff', base: 5 * k, top: 10 * k }, geometry: { type: 'Polygon', coordinates: [footprint(p.lon, p.lat, p.bearing, sc(NOSE))] } });
    const eta = b.lost ? ` · seen ${Math.max(1, Math.round((Date.now() / 1000 - b.fix.timestamp) / 60))} min ago`
      : b.eta != null ? ` · ${b.eta < 30 ? 'Now' : fmtMin(b.eta / 60)}` : '';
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
  const d = b.dist + Math.min(0.5, v * age);
  return b.trip ? Math.min(L, d) : d % L; // a known trip ends at the station; the next one has its own id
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
      ({ id, lon: b.render.lon, lat: b.render.lat, bearing: b.render.bearing, scale, lost: !!b.lost, next: id === state.nextBusId })));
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
  state.timetable = new Timetable(state.data.services, state.data.patterns[0].trips);
  try {
    state.landmarks = window.BLM_LANDMARKS || (ROUTE === 'T801' ? await (await fetch('data/landmarks.json')).json() : null);
  } catch { state.landmarks = null; }
  const saved = store.get('stop.' + ROUTE, null);
  state.stopChosen = saved !== state.route.stops[0].id && state.route.stops.some(s => s.id === saved); // the MRT end can't be the home stop
  state.stopId = state.stopChosen ? saved : (EXAMPLE_STOP[ROUTE] || state.route.stops[1].id);
  $('routeBadge').textContent = ROUTE;
  $('routeName').textContent = SHORT_NAME[ROUTE] || title(state.data.name);
}

// Running time of a trip relative to the usual one: peak trips are timetabled slower.
// Used for timetable times and lateness only. Real buses slow down much less than the
// timetable allows for, so live travel times are more accurate without it (measured on the feed).
const scaleOf = trip => trip.dur / state.route.duration;

/** Place a GPS fix on the route, using the bus's timetabled trip when the feed names one we know. */
function locate(v, old) {
  const trip = state.timetable.trip(v.tripId), scale = trip ? scaleOf(trip) : 1;
  const tracked = old?.dist != null && old.fix.tripId === v.tripId && v.timestamp - old.fix.timestamp <= TRACK_GAP_S;
  const timing = trip ? { elapsed: clockDiff(klSecsOf(v.timestamp), trip.dep), scale } : null;
  const proj = state.route.project(v.lon, v.lat, v.bearing, v.speed, tracked ? old.dist : null, timing);
  const onRoute = !!proj && proj.off < 120;
  return { fix: v, trip, scale, onRoute, dist: onRoute ? proj.dist : null, eta: null };
}

let pollTimer = null, lastRequest = 0, polling = false;
function schedulePoll(ms) {
  clearTimeout(pollTimer);
  // never closer together than the feed's request limit allows
  pollTimer = setTimeout(poll, Math.max(ms, lastRequest + MIN_POLL_MS - Date.now(), 0));
}

async function poll() {
  if (polling || !state.route) return; // boot() starts polling once the route is loaded
  if (document.hidden && !state.alertOn) return schedulePoll(FEED_PERIOD_MS);
  polling = true; lastRequest = Date.now();
  let wait = MIN_POLL_MS;
  try {
    const res = await fetch(FEED(state.data.category), { cache: 'no-store', signal: AbortSignal.timeout?.(15000) });
    if (res.status === 429) wait = BUSY_WAIT_MS;
    if (!res.ok) throw new Error(res.status);
    const { timestamp, vehicles } = decodeVehicles(await res.arrayBuffer());
    state.feedFailSince = 0;
    // aim just after the next version is due, so positions are as fresh as they can be
    if (timestamp) wait = Math.min(FEED_PERIOD_MS, timestamp * 1000 + FEED_PERIOD_MS + 2000 - Date.now());
    const mine = vehicles.filter(v => (v.routeId === ROUTE || v.routeId === state.data.routeId) && hasPlausibleTime(v, timestamp, LOST_KEEP_S));
    const seen = new Set();
    for (const v of mine) {
      seen.add(v.id);
      const old = state.buses.get(v.id);
      if (old) old.lost = false;
      if (old && old.fix.timestamp === v.timestamp && old.fix.lat === v.lat && old.fix.lon === v.lon && old.fix.tripId === v.tripId) continue; // no new fix yet
      const bus = locate(v, old);
      if (bus.onRoute) observeTrip(old, bus);
      state.buses.set(v.id, { ...bus, render: old?.render, renderDist: bus.onRoute ? old?.renderDist : null });
    }
    // The open feed drops buses that are between trips (e.g. resting at the terminus).
    // Keep them on the map at their last position for a while instead of making them vanish.
    for (const [id, b] of state.buses) {
      if (seen.has(id)) continue;
      if (Math.abs(Date.now() / 1000 - b.fix.timestamp) > LOST_KEEP_S) state.buses.delete(id); else b.lost = true;
    }
    state.lastFetch = Date.now(); state.feedOk = true;
    if ([...state.buses.values()].some(b => !b.lost && b.onRoute)) { state.lastLiveAt = Date.now(); store.set('lastLive.' + ROUTE, state.lastLiveAt); }
    store.set('seen.' + ROUTE, [...state.buses.values()].map(b => b.fix));
  } catch (e) {
    console.warn('feed error', e);
    state.feedFailSince ||= Date.now();
    // "Busy" (429) is brief and the last positions are still good. The browser may hide the status of a
    // refused request, so any failure counts as brief until it persists or the phone itself is offline.
    if (navigator.onLine === false || Date.now() - state.feedFailSince > 60e3) state.feedOk = false;
  } finally {
    polling = false;
    schedulePoll(wait);
  }
  updateEta();
}

// ---------- ETA ----------
const todaysDepartures = () => state.timetable.departures(klDay(0));

/** Seconds from a trip's departure to a stop, at that trip's own timetabled pace. */
const offsetTo = (stop, trip) => stop.t * scaleOf(trip);

function scheduledArrivals(stopIdx, limit = 6) {
  const stop = state.route.stops[stopIdx], out = [];
  const now = klNow().secs;
  for (const off of [0, 1]) {
    for (const trip of state.timetable.departures(klDay(off))) {
      const at = trip.dep + offsetTo(stop, trip) + off * 86400;
      if (at >= now - 30) out.push({ at, dep: trip.dep, day: off });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** Where a bus is now, how late it runs, and when it can next leave the station. */
function busStatus(b) {
  const r = state.route, now = klNow().secs, pos = estDist(b), trip = b.trip;
  const sinceDep = trip ? clockDiff(now, trip.dep) : null;
  // waiting at the start of the loop for its own departure
  const resting = pos < 0.25 && b.fix.speed < 3;
  const lateMin = trip ? (resting ? Math.max(0, sinceDep) : sinceDep - r.timeAt(pos) * b.scale) / 60 : null;
  const loopLeft = Math.max(0, r.duration - r.timeAt(pos));
  return { pos, trip, resting, lateMin, loopLeft };
}

/** The run a bus does after this loop: {dep, trip, wait} with wait = seconds from now, or null if it is finished. */
function nextRun(b, { trip, loopLeft }) {
  const now = klNow().secs;
  if (trip) return trip.next && { dep: trip.next.dep, trip: trip.next, wait: Math.max(clockDiff(trip.next.dep, now), loopLeft + TURNAROUND_S) };
  const guess = todaysDepartures().find(t => t.dep >= now + loopLeft - 60);
  return guess ? { dep: guess.dep, trip: guess, wait: guess.dep - now } : null;
}
const lateText = min => min == null ? '' : min >= 2 ? `running ${Math.round(min)} min late` : min <= -2 ? `running ${Math.round(-min)} min early` : 'on time';
const capital = t => t.charAt(0).toUpperCase() + t.slice(1);

// Days change at 4 am here, after the last bus, so a late trip home keeps its direction past midnight.
const serviceDay = () => klDay(-4 / 24).ymd;
const tripChoice = () => state.tripDay === 'always' || state.tripDay === serviceDay() ? state.trip : 'auto';
function tripDir() {
  if (tripChoice() !== 'auto') return state.trip;
  return klNow().secs < 14 * 3600 ? 'mrt' : 'home';   // mornings to the MRT, afternoons/evenings home
}

function updateEta() {
  const dir = tripDir();
  renderJourney();
  renderAlertUi();
  if (dir === 'home') updateDepartures(); else updateToMrt();
  keepBusInView();
  speakEta();
}

// Tell screen readers when the next bus changes, when it gets close, or when it slips by 5 minutes or more.
const SPEAK_AT = [0, 2, 5, 10, 15, Infinity];
let spoken = {};
function speakEta() {
  if (!$('picker').hidden) return;
  const min = state.etaSec == null ? null : Math.round(state.etaSec / 60);
  const about = `${tripDir()}|${state.stopId}|${min == null ? 'none' : state.nextBusId}`, step = SPEAK_AT.findIndex(m => min <= m);
  if (about === spoken.about && step >= spoken.step && min < spoken.min + 5) return;
  spoken = { about, step, min };
  $('etaSpoken').textContent = min == null ? $('etaTitle').textContent
    : `${$('etaKicker').textContent} ${$('etaNum').textContent.toLowerCase()} ${$('etaUnit').textContent}. ${$('etaStatus').textContent}.`;
}

// ---------- journey card: From -> To, with a swap button ----------
const ICON_HOME = '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 3 2 11.5h3V21h5.5v-6h3v6H19v-9.5h3z"/></svg>';
const ICON_MRT = '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 2c-4 0-8 .5-8 4v9.5A3.5 3.5 0 0 0 7.5 19L6 20.5v.5h2.2l2-2h3.6l2 2H18v-.5L16.5 19a3.5 3.5 0 0 0 3.5-3.5V6c0-3.5-4-4-8-4M7.5 17a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3m3.5-7H6V6h5zm2 0V6h5v4zm3.5 7a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3"/></svg>';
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
    const example = stop.kind === 'home' && !state.stopChosen;
    el.querySelector('.jr-label').textContent = example ? `${label} (example)` : label;
    el.querySelector('.jr-edit').textContent = example ? 'Set your stop' : 'Change';
    el.querySelector('.jr-name').textContent = stop.name;
    el.querySelector('.jr-edit').hidden = stop.kind !== 'home';
    el.disabled = stop.kind !== 'home';
    el.setAttribute('aria-label', `${label} ${stop.name}${example ? ', an example. Tap to set your stop' : stop.kind === 'home' ? '. Tap to change your home stop' : ''}`);
  };
  document.body.classList.toggle('no-stop', !state.stopChosen);
  fill($('jrA'), from, 'Board at'); fill($('jrB'), to, 'Get off at');
  $('segMrt').setAttribute('aria-pressed', dir === 'mrt'); $('segHome').setAttribute('aria-pressed', dir === 'home');
  $('autoDir').checked = tripChoice() === 'auto';
  $('tripHint').textContent = tripChoice() === 'auto'
    ? (dir === 'mrt' ? 'Auto picks this before 2 pm. It flips to Going home at 2 pm.' : 'Auto picks this after 2 pm. It flips to To the MRT tomorrow morning.')
    : state.tripDay === 'always' ? 'Automatic is off. The direction changes only when you tap the other one.'
    : `You chose ${dir === 'mrt' ? 'To the MRT' : 'Going home'} for today. It goes back to automatic tomorrow.`;
  $('etaKicker').textContent = dir === 'mrt' ? `Bus reaches ${homeStop.name} in` : `Next bus leaves ${mrtStop.name} in`;
}

/** Choose a direction for today, or for good once automatic has been turned off in Options. */
function setTrip(trip, always = state.tripDay === 'always') {
  const before = tripDir();
  state.trip = trip; store.set('trip', trip);
  state.tripDay = always ? 'always' : serviceDay(); store.set('tripDay', state.tripDay);
  updateEta(); renderStops();
  if (tripDir() !== before) frameBusAndStop();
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
    const st = busStatus(b), { pos } = st, nowS = klNow().secs;
    const idx = r.stopIndexAfter(state.stopId, pos);
    if (idx >= 0) {
      const target = r.stops[idx];
      let eta = Math.max(0, r.timeAt(target.dist) - r.timeAt(pos));
      if (st.resting) { // it waits for its timetabled departure
        const dep = st.trip ? st.trip.dep : todaysDepartures().find(t => t.dep >= nowS - 60)?.dep;
        if (dep != null) eta += Math.max(0, clockDiff(dep, nowS));
      }
      b.eta = eta;
      live.push({ id, eta, dep: st.trip?.dep, lateMin: st.lateMin ?? undefined, late: lateText(st.lateMin), age: Math.round(Date.now() / 1000 - b.fix.timestamp),
                  stops: r.stopsBetween(pos, target.dist), plate: b.fix.plate, distKm: Math.max(0, target.dist - pos) });
    } else {
      // Already past the stop: it finishes this loop, then starts its next trip.
      const run = nextRun(b, st);
      if (!run) continue;
      const eta = run.wait + offsetTo(stop, run.trip);
      b.eta = eta;
      live.push({ id, eta, nextTrip: true, dep: run.dep, leaves: nowS + run.wait, stops: r.stopsBetween(pos, r.length) + firstIdx, plate: b.fix.plate,
                  distKm: r.length - pos + stop.dist });
    }
  }
  live.sort((a, b) => a.eta - b.eta);
  const sched = scheduledArrivals(firstIdx, 8);
  const now = klNow().secs;
  // Is a live bus already doing this timetabled trip? Without a trip id, assume the nearest in time.
  const covered = s => live.some(l => l.dep != null ? !s.day && l.dep === s.dep : Math.abs(now + l.eta - s.at) < 6 * 60);
  // Buses resting at the station drop out of the feed. If every live bus must finish its loop first,
  // a timetabled trip may well get here before them.
  const nextSched = sched.find(s => s.at >= now && !covered(s));
  const next = live[0]?.nextTrip && nextSched && nextSched.at < now + live[0].eta ? null : live[0];
  state.nextBusId = next?.id ?? null;

  // hero
  if (next) {
    setBigEta(next.eta); setArrival(next.eta, next.lateMin);
    $('etaTitle').textContent = `${next.plate} is ${next.stops === 0 ? 'at the next stop' : next.stops + ' stop' + (next.stops > 1 ? 's' : '') + ' away'}`;
    const hu = relText(usualDelay('h_' + stop.id, next.dep ?? matchDep(now + next.eta - stop.t)));
    const pace = !next.late && hu ? `This trip is ${hu} · ` : '';
    $('etaSub').textContent = pace + (next.nextTrip
      ? `Finishing its loop first, then leaves ${title(r.stops[0].name).replace(/ Pintu \w+$/, "")} at ${hhmm(next.leaves)}`
      : `${next.distKm.toFixed(1)} km away · GPS ${next.age}s ago, position estimated`);
    const total = Math.max(next.distKm, 0.01), span = Math.min(6, Math.max(2, total * 1.2));
    const pct = Math.max(0, Math.min(1, 1 - total / span));
    $('strip').classList.add('has-bus');
    $('stripBus').style.left = `calc(${pct * 100}% * .94)`; $('stripFill').style.width = `${pct * 94}%`;
  } else {
    const s = nextSched;
    $('strip').classList.remove('has-bus'); $('stripFill').style.width = '0';
    if (s) {
      setBigEta(s.at - now); setArrival(s.at - now, null);
      $('etaTitle').textContent = !state.lastFetch ? 'Waiting for live bus data' : state.buses.size ? 'No bus heading to your stop yet' : `No ${ROUTE} bus on the road right now`;
      const su = relText(usualDelay('h_' + stop.id, s.dep));
      $('etaSub').textContent = `Leaves ${title(r.stops[0].name).replace(/ Pintu \w+$/, '')} at ${hhmm(s.dep)}${su ? ` · ${su}` : ''}`;
    } else {
      $('etaNum').textContent = '--'; $('etaUnit').textContent = ''; setArrival(null);
      $('etaTitle').textContent = 'No more buses today'; $('etaSub').textContent = 'Check back in the morning';
    }
  }

  // list
  $('listTitle').textContent = `Buses to ${title(stop.name)}`;
  const ul = $('arrivals'); ul.innerHTML = '';
  const rows = live.map(l => ({ live: true, what: `${l.plate}`, dep: l.dep, sub: l.nextTrip ? `Next loop, leaves ${hhmm(l.leaves)}` : `${l.stops} stop${l.stops === 1 ? '' : 's'} away${l.late ? ` · ${l.late}` : ''}`, late: l.late, mins: Math.round(l.eta / 60), at: now + l.eta }));
  for (const x of rows) { const u = !x.late && relText(usualDelay('h_' + stop.id, x.dep ?? matchDep(x.at - stop.t))); if (u) x.sub += ` · ${u}`; }
  for (const s of sched) {
    if (rows.length >= 6) break;
    if (covered(s)) continue;
    const u = relText(usualDelay('h_' + stop.id, s.dep));
    rows.push({ live: false, what: 'Timetable', sub: `Leaves ${title(r.stops[0].name).replace(/ Pintu \w+$/, '')} ${hhmm(s.dep).replace(' ', '\u00a0')}${u ? ` · ${u}` : ''}`, mins: Math.round((s.at - now) / 60), at: s.at });
  }
  rows.sort((a, b) => a.at - b.at);
  for (const x of rows) ul.appendChild(arrivalRow(x.live, x.what, x.sub, x.mins, x.at));
  if (!rows.length) ul.innerHTML = '<li><div class="what eta-sub">Nothing more scheduled today.</div></li>';

  updateRelNote();
  updateLiveBadge();
  const today = klDay(0).ymd;
  if (next) checkAlert(`${today}|${next.id}|${state.buses.get(next.id)?.fix.tripId}|${state.stopId}`, next.eta,
    'arriving',
    `${next.plate} is ${next.stops} stop${next.stops === 1 ? '' : 's'} from ${title(stop.name)}`, [`min to ${title(stop.name)}`, `at ${title(stop.name)}`], next.plate);
  else if (nextSched) checkAlert(`${today}|sched|${nextSched.dep}|${state.stopId}`, nextSched.at - now,
    'due',
    `By timetable. No live position for this bus yet.`, [`min to ${title(stop.name)} (timetable)`, `at ${title(stop.name)} (timetable)`], ROUTE);
}

// ---------- To Home: departures from the start of the loop (MRT Kwasa Sentral) ----------
function updateDepartures() {
  const r = state.route, origin = r.stops[0];
  const homeIdx = r.stops.findIndex(s => s.id === state.stopId), home = r.stops[homeIdx];
  const now = klNow().secs;
  // where each live bus will be free to start a trip from the station
  const buses = [];
  let leaving = null;
  for (const [id, b] of state.buses) {
    b.eta = null;
    if (!b.onRoute || b.dist == null || b.lost) continue;
    const st = busStatus(b), { pos } = st;
    if (pos < 0.35 && b.fix.speed >= 3) { leaving = { id, plate: b.fix.plate }; continue; }  // pulling out right now
    const atStation = pos < 0.25 || pos > r.length - 0.12;
    // known trip: exactly which departure this bus does next (null = none, undefined = unknown)
    const booked = !st.trip ? undefined : pos < 0.25 ? st.trip : st.trip.next;
    buses.push({ id, plate: b.fix.plate, booked, avail: now + (atStation ? 0 : st.loopLeft), atStation, stopsLeft: r.stopsBetween(pos, r.length), kmLeft: Math.max(0, r.length - pos) });
  }
  buses.sort((a, b) => a.avail - b.avail);
  // departures still to come today, plus overdue ones whose bus has not left yet (fall back to tomorrow's first ones)
  const today = todaysDepartures(), overdue = t => now - t.dep < 45 * 60 && buses.some(b => b.booked === t);
  let deps = today.filter(t => t.dep >= now - 60 || overdue(t)).map(t => ({ dep: t.dep, trip: t, day: 0 }));
  if (deps.length < 4) deps = deps.concat(state.timetable.departures(klDay(1)).slice(0, 4 - deps.length).map(t => ({ dep: t.dep + 86400, trip: t, day: 1 })));
  const rows = deps.slice(0, 6).map(d => {
    let i = d.day ? -1 : buses.findIndex(b => b.booked === d.trip);
    if (i < 0) i = buses.findIndex(b => b.booked === undefined && b.avail <= d.dep + 15 * 60);
    const bus = i >= 0 ? buses.splice(i, 1)[0] : null;
    const pred = bus ? Math.max(d.dep, bus.avail + (bus.atStation ? 0 : TURNAROUND_S)) : d.dep;
    if (bus) state.buses.get(bus.id).eta = pred - now;
    return { ...d, bus, pred, late: Math.round((pred - d.dep) / 60), homeAt: pred + offsetTo(home, d.trip) };
  }).sort((a, b) => a.pred - b.pred);
  const next = rows.find(x => x.pred >= now - 30);
  state.nextBusId = next?.bus?.id ?? null;

  // hero
  $('strip').classList.toggle('has-bus', !!next?.bus && !next.bus.atStation);
  if (next) {
    setBigEta(next.pred - now); setArrival(next.pred - now, next.bus ? next.late : null);
    $('etaTitle').textContent = next.bus
      ? (next.bus.atStation ? `${next.bus.plate} is waiting at the station` : `${next.bus.plate} is ${next.bus.stopsLeft} stop${next.bus.stopsLeft === 1 ? '' : 's'} from the station`)
      : next.day ? 'First bus tomorrow' : state.lastFetch ? 'No live bus for this trip yet' : 'Waiting for live bus data';
    const du = relText(usualDelay('d', next.dep));
    $('etaSub').textContent = `${title(home.name)} about ${hhmm(next.homeAt)}${du && !next.bus ? ` · ${du}` : ''}`
      + (leaving ? ` · ${leaving.plate} is pulling out now` : '');
    if (next.bus && !next.bus.atStation) {
      const span = Math.max(2, Math.min(14.6, next.bus.kmLeft * 1.2)), pct = Math.max(0, Math.min(1, 1 - next.bus.kmLeft / span));
      $('stripBus').style.left = `calc(${pct * 100}% * .94)`; $('stripFill').style.width = `${pct * 94}%`;
    } else $('stripFill').style.width = '0';
  } else {
    $('etaNum').textContent = '--'; $('etaUnit').textContent = ''; setArrival(null);
    $('etaTitle').textContent = 'No more departures today'; $('etaSub').textContent = 'Check back in the morning';
  }

  // list
  $('listTitle').textContent = `Leaving ${title(origin.name).replace(/ Pintu \w+$/, "")}`;
  const ul = $('arrivals'); ul.innerHTML = '';
  for (const x of rows) {
    if (x.pred < now - 30) continue;
    const du = relText(usualDelay('d', x.dep));
    ul.appendChild(arrivalRow(!!x.bus, x.bus ? `${x.bus.plate}${x.bus.atStation ? ' · at station' : ''}` : (x.day ? 'Tomorrow' : 'Timetable'),
      `Home ~${hhmm(x.homeAt)}${x.late > 0 ? ` · ${x.late} min late` : du ? ` · ${du}` : ''}`, Math.round((x.pred - now) / 60), x.pred));
  }
  updateRelNote();
  updateLiveBadge();
  if (next) checkAlert(`dep|${klDay(next.day).ymd}|${next.dep % 86400}`, next.pred - now,
    'leaves',
    `${next.bus ? next.bus.plate : 'The next bus'} leaves ${title(origin.name)} at ${hhmm(next.pred)}`, [`min until it leaves ${title(origin.name)}`, `leaving ${title(origin.name)}`], next.bus?.plate || ROUTE);
}

// The default view: the next bus together with the stop you board at, or just the stop when no live bus is coming.
const nextBusPoint = () => { const b = state.buses.get(state.nextBusId), p = b?.render || b?.fix; return p && [p.lon, p.lat]; };
function frameBusAndStop() {
  const s = boardingStop(), bus = nextBusPoint();
  if (!s || !state.mapReady) return;
  setFollow(false); state.framing = true; state.framedBus = bus ? state.nextBusId : null;
  const pitch = state.view3d ? 55 : 0, had = map.getPadding(), panel = panelPadding() || had;
  if (!bus) { map.flyTo({ center: [s.lon, s.lat], zoom: 15.5, pitch, padding: panel, duration: 1600 }); return; }
  // fitBounds adds this to the padding the map already has, which is out of date if the panel has since grown or shrunk
  map.fitBounds(new maplibregl.LngLatBounds([s.lon, s.lat], [s.lon, s.lat]).extend(bus), {
    padding: { top: 100, bottom: 24 + panel.bottom - had.bottom, left: 60 + panel.left - had.left, right: 100 }, maxZoom: 16.5,
    pitch, bearing: map.getBearing(), duration: 1600 });
}

// Frame them again when another bus becomes the next one, or when either has slipped out of the visible part of the map.
function keepBusInView() {
  const s = boardingStop(), bus = nextBusPoint(), panel = panelPadding();
  if (!state.mapReady || !state.framing || state.follow || !s || !bus || !panel) return;
  const visible = (p, top) => { const { x, y } = map.project(p); return x > panel.left + 20 && x < innerWidth - 60 && y > top && y < innerHeight - panel.bottom - 10; };
  if (state.framedBus !== state.nextBusId || !visible(bus, 95) || !visible([s.lon, s.lat], 70)) frameBusAndStop(); // 95: leaves room for the bus's name tag below the top bar
}

function syncMini() {
  $('miniNum').textContent = $('etaNum').textContent; $('miniUnit').textContent = $('etaUnit').textContent;
  $('miniKicker').textContent = state.route ? `${tripDir() === 'home' ? 'From' : 'To'} ${title(boardingStop().name).replace(/ Pintu \w+$/, '')}` : ''; $('miniTitle').textContent = $('etaTitle').textContent;
  $('miniStatus').textContent = $('etaStatus').textContent; $('miniClock').textContent = $('etaClock').textContent;
  $('miniFill').style.width = $('stripFill').style.width || '0';
}

// ---------- reliability: learn how late each timetabled trip usually runs ----------
// Samples are kept on this device only: { d: {depSecs: [[ymd, delaySec], ...]}, h_<stopId>: {...} }
const REL_KEY = 'rel.' + ROUTE;
let rel = store.get(REL_KEY, {});
const klSecsOf = unix => (((unix + 8 * 3600) % 86400) + 86400) % 86400;
function recordDelay(kind, actualSecs, trip, stop) {
  // Without a trip id, match the timetabled departure this run most likely belongs to (5 min early to 25 min late).
  let best = null;
  for (const t of trip ? [trip] : todaysDepartures()) {
    const delay = clockDiff(actualSecs, t.dep + (stop ? offsetTo(stop, t) : 0));
    if (delay >= -300 && delay <= (trip ? 3600 : 1500) && (best == null || Math.abs(delay) < Math.abs(best.delay))) best = { d: t.dep, delay };
  }
  if (!best) return;
  const day = klDay(0).ymd, bucket = (rel[kind] ||= {}), arr = (bucket[best.d] ||= []);
  if (arr.some(x => x[0] === day)) return;              // one sample per trip per day
  arr.push([day, Math.round(best.delay)]);
  if (arr.length > 12) arr.splice(0, arr.length - 12);
  store.set(REL_KEY, rel);
}
function observeTrip(old, bus) {
  const r = state.route, { fix: v, dist, trip } = bus;
  if (!r || !old?.onRoute || old.dist == null || v.timestamp <= old.fix.timestamp) return;
  const dt = v.timestamp - old.fix.timestamp;
  if (dt > 600 || dist - old.dist > 4 || dist < old.dist) return;   // gap too big or not a forward move
  // left Kwasa Sentral: back-date to when it was at the start of the loop
  if (old.dist < 0.4 && dist >= 0.4 && dist < 2.5) recordDelay('d', klSecsOf(v.timestamp) - r.timeAt(dist) * bus.scale, trip, null);
  // passed the home stop: interpolate the moment it went by
  const home = r.stops.find(x => x.id === state.stopId);
  if (home && old.dist < home.dist && dist >= home.dist) {
    const at = old.fix.timestamp + (home.dist - old.dist) / Math.max(1e-6, dist - old.dist) * dt;
    recordDelay('h_' + home.id, klSecsOf(at), trip, home);
  }
}
function matchDep(secs) {   // nearest timetabled departure to a time
  let best = null; for (const { dep: d } of todaysDepartures()) if (best == null || Math.abs(d - secs) < Math.abs(best - secs)) best = d;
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
    const shouldRun = deps.some(t => now - t.dep >= 180 && now - t.dep <= t.dur);
    const liveNow = [...state.buses.values()].some(b => !b.lost && b.onRoute);
    // silence we actually watched: since the last live bus this session, or since the app opened
    const seenThisVisit = (state.lastLiveAt || 0) >= state.openedAt;
    const silentMin = Math.round((Date.now() - Math.max(state.lastLiveAt || 0, state.openedAt)) / 60e3);
    if (shouldRun && !liveNow && silentMin >= (seenThisVisit ? 15 : 5)) {
      msg = `<b>${ROUTE} service may be disrupted.</b> No bus has shown up in the live feed for ${fmtMin(silentMin)}, though one should be running. Times shown are from the timetable.`;
    }
  }
  el.hidden = !msg; el.className = 'banner glass ' + kind;
  if (msg && msg !== state.bannerMsg) $('bannerText').innerHTML = msg; // this runs every second: unchanged text would be read out again
  state.bannerMsg = msg;
}

function updateLiveBadge() {
  updateBanner();
  syncMini();
  const el = $('liveStatus');
  el.classList.toggle('on', state.feedOk); el.classList.toggle('err', !state.feedOk && state.lastFetch === 0 ? false : !state.feedOk);
  if (!state.lastFetch) { $('liveText').textContent = state.feedOk ? 'Live' : 'Connecting'; return; }
  const ago = Math.round((Date.now() - state.lastFetch) / 1000);
  const n = [...state.buses.values()].filter(b => !b.lost).length, idle = state.buses.size - n;
  $('liveText').textContent = `${state.feedOk ? 'Live' : 'Offline'} · ${n} bus${n === 1 ? '' : 'es'}${idle ? ` + ${idle} resting` : ''} · ${ago < 5 ? 'just now' : ago + 's ago'}`;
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
      const opts = { body, tag: 'bus-arrival', renotify: true, requireInteraction: true, vibrate: [300, 120, 300, 120, 600], icon: 'icons/icon-192.png', badge: 'icons/badge-96.png' };
      if (reg) await reg.showNotification(titleText, opts); else new Notification(titleText, opts);
    }
  } catch (e) { console.warn('notify failed', e); }
  navigator.vibrate?.([300, 120, 300, 120, 600]);
}

let shownAlert = null; // the bus the open pop-up is about
// `verb` starts the notification ("arriving in 3 min"). `units` is the line under the big number: [while counting down, at "Now"].
function checkAlert(key, etaSec, verb, bodyText, units, plate) {
  if (!state.alertOn || etaSec == null) return;
  const min = Math.round(etaSec / 60), now = min < 1;
  const showTime = () => { $('arriveNum').textContent = now ? 'Now' : min; $('arriveUnit').textContent = units[now ? 1 : 0]; };
  if (!$('arrive').hidden) { // already alerted: keep the number current, and leave later buses alone
    if (key === shownAlert) showTime();
    return;
  }
  if (etaSec <= state.alertMin * 60 + 20 && etaSec >= -30 && !state.alerted.has(key)) {
    shownAlert = key;
    state.alerted.add(key); store.set('alerted', [...state.alerted].slice(-30));
    chime();
    notify(`${ROUTE} ${verb} ${now ? 'now' : `in ${min} min`}`, bodyText);
    showTime(); $('arrivePlate').textContent = plate;
    setDialog('arrive', true, 'arriveOk');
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

async function askNotifications() {
  if (!('Notification' in window) || Notification.permission !== 'default') return;
  try { await Notification.requestPermission(); } catch { /* old browsers */ }
}

/** Why a notification can't reach this user, or '' when it can. */
function notifyProblem() {
  if (!('Notification' in window)) {
    return /iPhone|iPad/.test(navigator.userAgent) ? 'No notifications here. Keep the app on screen, or add it to your Home Screen and open it from there.'
      : 'This browser can\'t show notifications. Keep the app on screen.';
  }
  if (Notification.permission === 'denied') return 'Notifications are blocked. Keep the app on screen, or allow them in settings.';
  if (Notification.permission === 'default') return 'Notifications are off. Keep the app on screen, or allow them.';
  return '';
}

function renderAlertUi() {
  const home = state.route && tripDir() === 'home';
  $('btnAlert').setAttribute('aria-pressed', state.alertOn);
  for (const b of $('alertPresets').children) b.setAttribute('aria-pressed', +b.dataset.min === state.alertMin);
  $('alertWhen').hidden = !state.alertOn;
  $('alertTitle').textContent = home ? 'Departure alert' : 'Arrival alert';
  const problem = state.alertOn ? notifyProblem() : '';
  $('alertNote').hidden = !problem;
  const say = (el, text) => { if (el.textContent !== text) el.textContent = text; }; // unchanged text would be read out again
  say($('alertSub'), !state.alertOn ? 'Off' : `${state.alertMin} min before${problem ? '' : '. Keep app open.'}`);
  say($('alertNoteText'), problem);
  $('btnAllow').hidden = !problem || !('Notification' in window) || Notification.permission !== 'default';
}

// ---------- UI ----------
function setStop(id) {
  state.stopId = id; state.stopChosen = true; store.set('stop.' + ROUTE, id);
  renderStops(); updateEta();
}

function buildPicker() {
  const list = $('stopList'), q = $('stopSearch').value.trim().toLowerCase();
  list.innerHTML = '';
  const seen = new Set([state.route.stops[0].id]); // the MRT end of the trip is fixed, so it can't be the home stop
  state.route.stops.forEach(s => {
    if (seen.has(s.id)) return; seen.add(s.id);
    if (q && !s.name.toLowerCase().includes(q)) return;
    const li = document.createElement('li');
    if (s.id === state.stopId && state.stopChosen) li.className = 'sel';
    li.innerHTML = `<button><span class="pin"></span><span class="nm"></span><span class="mins">${Math.round(s.t / 60)} min</span></button>`;
    li.querySelector('.nm').textContent = title(s.name);
    li.querySelector('button').onclick = () => {
      setStop(s.id); closePicker();
      frameBusAndStop();
    };
    list.appendChild(li);
  });
  const none = !list.children.length, note = $('pickerNote');
  list.hidden = none; note.classList.toggle('none', none);
  const text = none ? `No stop matches "${$('stopSearch').value.trim()}". Try a shorter word.`
    : `Times are the ride from ${title(state.route.stops[0].name).replace(/ Pintu \w+$/, '')}.`;
  if (note.textContent !== text) note.textContent = text; // unchanged text would be read out again
}

// While a dialog is open, the page behind it can't be reached by keyboard or screen reader.
let dialogOpener = null;
function setDialog(id, open, focusId) {
  if (open && $('picker').hidden && $('arrive').hidden) dialogOpener = document.activeElement;
  $(id).hidden = !open;
  const alerting = !$('arrive').hidden, picking = !$('picker').hidden; // an alert can go off while the picker is open
  for (const el of document.querySelectorAll('#map, .topbar, #banner, .fab-col, #sheet')) el.inert = alerting || picking;
  $('picker').inert = alerting;
  const target = open ? $(focusId) : picking ? $('closePicker') : dialogOpener;
  target?.focus?.({ preventScroll: true });
}

function openPicker() {
  const first = !state.stopChosen;
  $('pickerIntro').hidden = !first; $('closePicker').textContent = first ? 'Skip' : 'Cancel';
  $('stopSearch').value = ''; buildPicker();
  // Focus the heading, or Cancel, rather than the search box: that would bring up the phone's keyboard over the list.
  setDialog('picker', true, first ? 'pickerTitle' : 'closePicker');
  $('stopList').querySelector('.sel')?.scrollIntoView({ block: 'center' });
}
const closePicker = () => setDialog('picker', false);

function flyToStop() {
  const s = boardingStop();
  setFollow(false); state.framing = false;
  map.flyTo({ center: [s.lon, s.lat], zoom: 16.4, pitch: state.view3d ? 62 : 0, bearing: map.getBearing() + 40, duration: 2200 });
}

// Tablets, desktops and phones held sideways show the panel at the side (same query as in app.css).
const sideLayout = matchMedia('(min-width: 700px), (orientation: landscape) and (max-height: 500px)');

/** The part of the map the panel covers, or null while the open list covers it for a moment. */
function panelPadding() {
  const sheet = $('sheet'), mini = sheet.classList.contains('mini'), side = sideLayout.matches;
  if (!side && sheet.classList.contains('open')) return null;
  const box = sheet.getBoundingClientRect();
  const beside = side && (!mini || innerHeight <= 500);   // on a short screen even the small card is best avoided sideways
  return { top: 0, right: 0, left: beside ? box.right : 0, bottom: beside ? 0 : Math.min(innerHeight - box.top, innerHeight * 0.75) };
}

// Keep stops and buses centred in the part of the map the panel does not cover.
function padMap(duration = 0) {
  const padding = panelPadding();
  if (!padding) return;
  if (duration) map.easeTo({ padding, duration }); else map.setPadding(padding);
}

function fitRoute(animate = true) {
  const b = new maplibregl.LngLatBounds();
  state.route.shape.forEach(p => b.extend([p[0], p[1]]));
  setFollow(false);
  map.fitBounds(b, { padding: { top: 80, bottom: 30, left: 30, right: 70 },
    pitch: state.view3d ? 50 : 0, bearing: state.view3d ? -20 : 0, duration: animate ? 1800 : 0 });
}

function setFollow(on) {
  state.follow = on; if (on) state.framing = false;
  $('btnFollow').classList.toggle('active', on);
  if (on) {
    const b = state.buses.get(state.nextBusId) || [...state.buses.values()][0];
    if (!b?.render) { state.follow = false; $('btnFollow').classList.remove('active'); toast('No bus on the road to follow yet'); return; }
    map.flyTo({ center: [b.render.lon, b.render.lat], zoom: 17.2, pitch: 68, bearing: b.render.bearing, duration: 1800 });
  }
}

let toastTimer;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove('show'); toastTimer = setTimeout(() => el.textContent = '', 300); }, 4000);
}

function wireUi() {
  $('segMrt').onclick = () => { if (tripDir() !== 'mrt') setTrip('mrt'); };
  $('segHome').onclick = () => { if (tripDir() !== 'home') setTrip('home'); };
  $('autoDir').onchange = () => $('autoDir').checked ? setTrip('auto', false) : setTrip(tripDir(), true);
  $('jrA').onclick = $('jrB').onclick = e => { if (e.currentTarget.dataset.kind === 'home') openPicker(); };
  $('closePicker').onclick = closePicker;
  $('picker').onclick = e => { if (e.target === $('picker')) closePicker(); };
  $('picker').onkeydown = e => { if (e.key === 'Escape') closePicker(); };
  $('stopSearch').oninput = buildPicker;
  // Panel has three sizes on phones: mini (full map), normal, open (list).
  const sheet = $('sheet');
  new ResizeObserver(() => document.body.style.setProperty('--panel-h', sheet.offsetHeight + 'px')).observe(sheet); // for the map credit and messages above it
  const mode = () => sheet.classList.contains('mini') ? 'mini' : sheet.classList.contains('open') ? 'open' : 'normal';
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const setSheet = (next, moveMap = true) => {
    const from = sheet.offsetHeight, was = mode();
    sheet.style.height = ''; sheet.classList.remove('dragging');
    sheet.classList.toggle('mini', next === 'mini'); sheet.classList.toggle('open', next === 'open');
    document.body.classList.toggle('mini', next === 'mini');
    $('btnFull').setAttribute('aria-pressed', next === 'mini');
    $('btnFull').title = $('btnFull').ariaLabel = next === 'mini' ? 'Show panel' : 'Full map';
    $('grabber').setAttribute('aria-expanded', next === 'open');
    if (next !== 'open') sheet.scrollTop = 0;
    syncMini();
    const to = sheet.offsetHeight;
    if (next !== was) { // before animating, so it measures the final size
      padMap(moveMap ? 320 : 0);
      if (moveMap) setTimeout(keepBusInView, 400);
    }
    if (!calm.matches) {
      const timing = { duration: 320, easing: 'cubic-bezier(.32, .72, 0, 1)' };
      if (next === 'mini') sheet.animate([{ opacity: 0, transform: 'translateY(24px)' }, { opacity: 1, transform: 'none' }], timing);
      else if (from !== to && !sideLayout.matches) sheet.animate([{ height: from + 'px' }, { height: to + 'px' }], timing);
    }
  };
  $('btnFull').onclick = () => {
    const going = mode() !== 'mini';
    setSheet(going ? 'mini' : 'normal', !going);
    if (going) frameBusAndStop();
  };
  $('miniBar').onclick = () => setSheet('normal');
  $('grabber').onclick = () => setSheet(mode() === 'normal' ? 'open' : 'normal');
  $('grabber').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('grabber').click(); } };

  // Drag the panel: its top edge follows the finger, then settles on the nearest size.
  let drag = null;
  sheet.addEventListener('touchstart', e => {
    drag = sideLayout.matches || e.touches.length > 1 ? null
      : { y: e.touches[0].clientY, x: e.touches[0].clientX, at: e.timeStamp, h: sheet.offsetHeight, mode: mode(), top: sheet.scrollTop <= 0, on: false, dy: 0 };
  }, { passive: true });
  sheet.addEventListener('touchmove', e => {
    if (!drag) return;
    const dy = e.touches[0].clientY - drag.y, dx = e.touches[0].clientX - drag.x;
    if (!drag.on) {
      if (Math.abs(dy) < 8 && Math.abs(dx) < 8) return;
      // sideways, or scrolling the open list: leave it to the browser
      if (Math.abs(dx) > Math.abs(dy) || (drag.mode === 'open' && (dy < 0 || !drag.top))) { drag = null; return; }
      drag.on = true;
      if (drag.mode !== 'mini') sheet.classList.add('dragging');
    }
    if (e.cancelable) e.preventDefault();
    drag.dy = dy;
    if (drag.mode !== 'mini') sheet.style.height = Math.max(110, Math.min(innerHeight * 0.84, drag.h - dy)) + 'px';
  }, { passive: false });
  const endDrag = e => {
    const d = drag; drag = null;
    if (!d?.on) return;
    const flick = Math.abs(d.dy) / Math.max(1, e.timeStamp - d.at) > 0.5 && Math.abs(d.dy) > 24;
    const moved = flick || Math.abs(d.dy) > 60, up = d.dy < 0;
    const far = d.mode === 'open' && !up && d.h - d.dy < innerHeight * 0.25;   // pulled all the way down
    setSheet(e.type === 'touchcancel' || !moved ? d.mode
      : up ? (d.mode === 'mini' ? 'normal' : 'open') : d.mode === 'open' && !far ? 'normal' : 'mini');
  };
  sheet.addEventListener('touchend', endDrag); sheet.addEventListener('touchcancel', endDrag);
  $('btnStop').onclick = flyToStop;
  $('btnRoute').onclick = () => { state.framing = false; fitRoute(); };
  $('btnFollow').onclick = () => setFollow(!state.follow);
  $('btnView').onclick = () => {
    state.view3d = !state.view3d; store.set('view3d', state.view3d);
    $('btnView').textContent = state.view3d ? '3D' : '2D';
    map.easeTo({ pitch: state.view3d ? 60 : 0, bearing: state.view3d ? map.getBearing() || -20 : 0, duration: 1000 });
  };
  $('btnView').textContent = state.view3d ? '3D' : '2D';
  const setAlert = on => { state.alertOn = on; store.set('alertOn', on); renderAlertUi(); syncWakeLock(); };
  $('btnAlert').onclick = async () => {
    if (!state.alertOn && !state.stopChosen && tripDir() === 'mrt') return openPicker(); // never alert for the example stop
    setAlert(!state.alertOn);
    if (state.alertOn) {
      chime(); // unlocks audio on iOS / Chrome with this tap
      await askNotifications();
      renderAlertUi();
    }
    updateEta();
  };
  $('btnAllow').onclick = async () => { await askNotifications(); renderAlertUi(); };
  const setAlertMin = m => { state.alertMin = Math.max(1, Math.min(30, m)); store.set('alertMin', state.alertMin); renderAlertUi(); };
  $('minus').onclick = () => setAlertMin(state.alertMin - 1);
  $('plus').onclick = () => setAlertMin(state.alertMin + 1);
  for (const b of $('alertPresets').children) b.onclick = () => setAlertMin(+b.dataset.min);
  $('arriveOk').onclick = () => { setDialog('arrive', false); setAlert(false); };
  $('arrive').onkeydown = e => { if (e.key === 'Escape') $('arriveOk').click(); };
  $('wakeLock').checked = store.get('wake', true);
  $('wakeLock').onchange = () => { store.set('wake', $('wakeLock').checked); syncWakeLock(); };
  document.addEventListener('visibilitychange', () => { syncWakeLock(); if (!document.hidden) { renderAlertUi(); schedulePoll(0); } });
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
  renderJourney();
  if (!state.stopChosen) openPicker();
  // Bring back buses seen recently (they may be resting and missing from the feed).
  for (const f of store.get('seen.' + ROUTE, [])) {
    if (Math.abs(Date.now() / 1000 - f.timestamp) > LOST_KEEP_S) continue; // too old, or a broken clock
    state.buses.set(f.id, { ...locate(f, null), lost: true });
  }
  const ready = () => {
    addRouteLayers(); renderStops(); setTimeout(() => updateDaylight(true), 0);
    padMap(); map.on('resize', () => { padMap(); keepBusInView(); }); // the map's own event: by then it has its new size
    fitRoute(false);
    state.mapReady = true;
    setTimeout(frameBusAndStop, 400); // from the whole route in to the next bus and your stop
    requestAnimationFrame(frame);
  };
  if (map.isStyleLoaded()) ready(); else map.once('load', ready);
  await poll();
  setInterval(() => { updateLiveBadge(); }, 1000);
  setInterval(updateEta, 10000); // keep counting down between feed versions
}
boot();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('sw', e));
}
