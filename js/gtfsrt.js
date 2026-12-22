// Minimal GTFS-Realtime (protobuf) decoder for vehicle positions.
// Only the fields this app uses are read; everything else is skipped.

class Reader {
  constructor(buf) { this.b = buf; this.p = 0; this.v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); }
  varint() {
    let r = 0, s = 0, x;
    do { x = this.b[this.p++]; r += (x & 0x7f) * 2 ** s; s += 7; } while (x & 0x80);
    return r;
  }
  bytes() { const n = this.varint(); const o = this.b.subarray(this.p, this.p + n); this.p += n; return o; }
  str() { return new TextDecoder().decode(this.bytes()); }
  f32() { const x = this.v.getFloat32(this.p, true); this.p += 4; return x; }
  f64() { const x = this.v.getFloat64(this.p, true); this.p += 8; return x; }
  skip(wt) {
    if (wt === 0) this.varint();
    else if (wt === 1) this.p += 8;
    else if (wt === 2) { const n = this.varint(); this.p += n; }
    else if (wt === 5) this.p += 4;
    else throw new Error('bad wire type ' + wt);
  }
}

function msg(buf, handlers, init = {}) {
  const r = new Reader(buf);
  while (r.p < buf.length) {
    const tag = r.varint(), f = Math.floor(tag / 8), wt = tag & 7;
    const h = handlers[f];
    if (h && h.wt === wt) h.fn(r, init); else r.skip(wt);
  }
  return init;
}

const T = {
  trip: { 1: { wt: 2, fn: (r, o) => o.tripId = r.str() }, 2: { wt: 2, fn: (r, o) => o.startTime = r.str() },
          3: { wt: 2, fn: (r, o) => o.startDate = r.str() }, 5: { wt: 2, fn: (r, o) => o.routeId = r.str() } },
  pos: { 1: { wt: 5, fn: (r, o) => o.lat = r.f32() }, 2: { wt: 5, fn: (r, o) => o.lon = r.f32() },
         3: { wt: 5, fn: (r, o) => o.bearing = r.f32() }, 5: { wt: 5, fn: (r, o) => o.speed = r.f32() } },
  veh: { 1: { wt: 2, fn: (r, o) => o.id = r.str() }, 2: { wt: 2, fn: (r, o) => o.label = r.str() },
         3: { wt: 2, fn: (r, o) => o.plate = r.str() } },
};
T.vp = {
  1: { wt: 2, fn: (r, o) => o.trip = msg(r.bytes(), T.trip) },
  2: { wt: 2, fn: (r, o) => Object.assign(o, msg(r.bytes(), T.pos)) },
  5: { wt: 0, fn: (r, o) => o.timestamp = r.varint() },
  8: { wt: 2, fn: (r, o) => o.vehicle = msg(r.bytes(), T.veh) },
};
T.entity = { 1: { wt: 2, fn: (r, o) => o.id = r.str() }, 4: { wt: 2, fn: (r, o) => o.vp = msg(r.bytes(), T.vp) } };
T.header = { 3: { wt: 0, fn: (r, o) => o.timestamp = r.varint() } };
T.feed = {
  1: { wt: 2, fn: (r, o) => o.header = msg(r.bytes(), T.header) },
  2: { wt: 2, fn: (r, o) => o.entities.push(msg(r.bytes(), T.entity)) },
};

/** Decode a FeedMessage into a flat list of vehicles. */
export function decodeVehicles(arrayBuffer) {
  const feed = msg(new Uint8Array(arrayBuffer), T.feed, { entities: [] });
  const vehicles = feed.entities.filter(e => e.vp && e.vp.lat != null).map(e => {
    const v = e.vp;
    return {
      id: v.vehicle?.id || v.vehicle?.plate || e.id,
      plate: v.vehicle?.plate || v.vehicle?.id || '',
      routeId: v.trip?.routeId || '', tripId: v.trip?.tripId || '',
      lat: v.lat, lon: v.lon, bearing: v.bearing ?? 0, speed: v.speed ?? 0,
      timestamp: v.timestamp || feed.header?.timestamp || 0,
    };
  });
  return { timestamp: feed.header?.timestamp || 0, vehicles };
}

/**
 * Some buses report a broken clock (a fix dated years ahead, or long ago).
 * Compare with the feed's own clock, not the phone's, which may be wrong too.
 */
export function hasPlausibleTime(vehicle, feedTimestamp, maxAgeS) {
  if (!feedTimestamp) return true;
  const age = feedTimestamp - vehicle.timestamp;
  return age >= -60 && age <= maxAgeS;
}
