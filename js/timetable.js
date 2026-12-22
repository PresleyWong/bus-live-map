// Timetable lookups: which trips run on a day, and which trip a live bus is on.
// Times are seconds after midnight, Malaysia time.

const DAY_S = 86400;

/** Signed difference between two clock times, so 00:05 minus 23:50 is +15 min. */
export function clockDiff(a, b) {
  const d = (((a - b) % DAY_S) + DAY_S) % DAY_S;
  return d > DAY_S / 2 ? d - DAY_S : d;
}

export class Timetable {
  constructor(services, trips) {
    this.services = services;
    this.trips = new Map();   // trip id -> {id, service, dep, dur, next}
    const blocks = new Map();
    for (const [id, [service, dep, dur]] of Object.entries(trips)) {
      const trip = { id, service, dep, dur, next: null };
      this.trips.set(id, trip);
      // Prasarana trip ids end in S<n>: the n-th run of one bus's working day.
      const m = /^(.+)S(\d+)$/.exec(id);
      if (!m) continue;
      if (!blocks.has(m[1])) blocks.set(m[1], []);
      blocks.get(m[1]).push(trip);
    }
    for (const runs of blocks.values()) {
      runs.sort((a, b) => a.dep - b.dep);
      runs.forEach((t, i) => { t.next = runs[i + 1] || null; });
    }
  }

  trip(id) { return this.trips.get(id) || null; }

  /** Does a service run on a day ({ymd, dow}, Monday = 0)? Dated exceptions beat the weekly pattern. */
  runsOn(service, day) {
    const s = this.services[service];
    if (!s || s.removed?.includes(day.ymd)) return false;
    if (s.added?.includes(day.ymd)) return true;
    return !!s.days[day.dow] && day.ymd >= s.start && day.ymd <= s.end;
  }

  /** Trips leaving on a day, in order, one per departure time. */
  departures(day) {
    const byDep = new Map();
    for (const t of this.trips.values()) if (!byDep.has(t.dep) && this.runsOn(t.service, day)) byDep.set(t.dep, t);
    return [...byDep.values()].sort((a, b) => a.dep - b.dep);
  }
}
