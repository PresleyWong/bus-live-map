// Route geometry and timing helpers. Distances are in km along the shape.

const R = 6371000;
const rad = d => d * Math.PI / 180;

export function metersBetween(aLon, aLat, bLon, bLat) {
  const x = rad(bLon - aLon) * Math.cos(rad((aLat + bLat) / 2));
  const y = rad(bLat - aLat);
  return Math.sqrt(x * x + y * y) * R;
}

export function bearingBetween(aLon, aLat, bLon, bLat) {
  const y = Math.sin(rad(bLon - aLon)) * Math.cos(rad(bLat));
  const x = Math.cos(rad(aLat)) * Math.sin(rad(bLat)) - Math.sin(rad(aLat)) * Math.cos(rad(bLat)) * Math.cos(rad(bLon - aLon));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

const angleDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

export class Route {
  constructor(pattern) {
    this.pattern = pattern;
    this.shape = pattern.shape;            // [lon, lat, dist]
    this.stops = pattern.stops;            // {id,name,lat,lon,dist,t}
    this.length = this.shape[this.shape.length - 1][2];
    this.duration = this.stops[this.stops.length - 1].t;
    this.segBearing = [];
    for (let i = 0; i < this.shape.length - 1; i++) {
      const [a, b] = [this.shape[i], this.shape[i + 1]];
      this.segBearing.push(bearingBetween(a[0], a[1], b[0], b[1]));
    }
  }

  /** Point and heading at a distance along the shape. */
  pointAt(dist) {
    const s = this.shape;
    dist = Math.max(0, Math.min(this.length, dist));
    let lo = 0, hi = s.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m][2] <= dist) lo = m; else hi = m; }
    const a = s[lo], b = s[hi], span = b[2] - a[2] || 1e-9, f = (dist - a[2]) / span;
    return { lon: a[0] + (b[0] - a[0]) * f, lat: a[1] + (b[1] - a[1]) * f, bearing: this.segBearing[Math.min(lo, this.segBearing.length - 1)] };
  }

  /**
   * Project a GPS fix onto the route. Uses heading and the previous position
   * to pick the right pass where the route uses the same road twice.
   * `trip` ({elapsed, scale}: seconds since its timetabled start, and its running time
   * relative to the usual one) decides when there is no previous position on that trip.
   */
  project(lon, lat, bearing, speed, prevDist, trip = null) {
    let best = null;
    const kx = Math.cos(rad(lat)) * R * Math.PI / 180, ky = R * Math.PI / 180;
    for (let i = 0; i < this.shape.length - 1; i++) {
      const [ax, ay, ad] = this.shape[i], [bx, by, bd] = this.shape[i + 1];
      const vx = (bx - ax) * kx, vy = (by - ay) * ky, wx = (lon - ax) * kx, wy = (lat - ay) * ky;
      const L2 = vx * vx + vy * vy;
      const f = L2 ? Math.max(0, Math.min(1, (wx * vx + wy * vy) / L2)) : 0;
      const off = Math.hypot(wx - vx * f, wy - vy * f);
      if (off > 250) continue;
      const dist = ad + (bd - ad) * f;
      let score = off;
      // stopped buses keep reporting a usable heading; exactly 0 then means "unknown"
      if ((speed > 3 || bearing) && angleDiff(bearing, this.segBearing[i]) > 100) score += 120;
      if (prevDist != null) {
        let delta = dist - prevDist;
        if (!trip && delta < -this.length / 2) delta += this.length; // wrapped round the loop (never within one trip)
        if (delta < -0.15 || delta > 3) score += 90;
      }
      if (trip && prevDist == null) {
        // Running late is common, running early is rare, so early costs more.
        const lateMin = (Math.max(0, trip.elapsed) - this.timeAt(dist) * trip.scale) / 60;
        score += Math.min(120, lateMin >= 0 ? lateMin * 4 : -lateMin * 8); // costs tuned on recorded trips
      }
      if (!best || score < best.score) best = { dist, off, score };
    }
    return best;
  }

  /** Scheduled seconds from trip start at a distance along the route. */
  timeAt(dist) {
    const st = this.stops;
    if (dist <= st[0].dist) return 0;
    for (let i = 1; i < st.length; i++) {
      if (dist <= st[i].dist) {
        const a = st[i - 1], b = st[i], span = b.dist - a.dist || 1e-9;
        return a.t + (b.t - a.t) * (dist - a.dist) / span;
      }
    }
    return this.duration;
  }

  /** Timetabled speed (km per second) on the stretch containing a distance. */
  schedSpeedAt(dist) {
    const st = this.stops;
    for (let i = 1; i < st.length; i++) {
      if (dist <= st[i].dist) { const dt = st[i].t - st[i - 1].t; return dt > 0 ? (st[i].dist - st[i - 1].dist) / dt : 0.006; }
    }
    return 0.006;
  }

  /** Index of the next occurrence of a stop at or after a distance. */
  stopIndexAfter(stopId, dist) {
    const idx = this.stops.map((s, i) => [s, i]).filter(([s]) => s.id === stopId);
    const ahead = idx.find(([s]) => s.dist >= dist - 0.03);
    return ahead ? ahead[1] : -1;
  }

  stopsBetween(fromDist, toDist) {
    return this.stops.filter(s => s.dist > fromDist + 0.02 && s.dist <= toDist + 0.001).length;
  }

  geojsonLine() {
    return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: this.shape.map(p => [p[0], p[1]]) } };
  }
}

/** A polygon ring in lon/lat for a footprint given in metres, rotated to a heading. */
export function footprint(lon, lat, bearing, pts) {
  const kx = Math.cos(rad(lat)) * R * Math.PI / 180, ky = R * Math.PI / 180, th = rad(bearing);
  const ring = pts.map(([x, y]) => {
    const rx = x * Math.cos(th) + y * Math.sin(th), ry = -x * Math.sin(th) + y * Math.cos(th);
    return [lon + rx / kx, lat + ry / ky];
  });
  ring.push(ring[0]);
  return ring;
}

export function circle(lon, lat, r, n = 20) {
  const pts = [];
  for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; pts.push([Math.cos(a) * r, Math.sin(a) * r]); }
  return footprint(lon, lat, 0, pts);
}
