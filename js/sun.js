// Sun position (low-precision solar ephemeris, good to ~0.5°) for day/night styling and shadows.
const RAD = Math.PI / 180;
/** @returns {{alt:number, az:number}} radians; az measured clockwise from north */
export function sunPosition(ms, lat, lon) {
  const d = ms / 86400000 - 10957.5;                                   // days since J2000.0
  const g = (357.529 + 0.98560028 * d) * RAD, q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD;
  const e = (23.439 - 0.00000036 * d) * RAD;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)), dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = ((18.697374558 + 24.06570982441908 * d) % 24 + 24) % 24;
  const ha = (gmst * 15 + lon) * RAD - ra, la = lat * RAD;
  const alt = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(la) - Math.sin(la) * Math.cos(ha));
  return { alt, az: (az + 2 * Math.PI) % (2 * Math.PI) };
}
/** 0 = night, 1 = full day, smooth through civil twilight */
export const daylight = alt => Math.max(0, Math.min(1, (alt / RAD + 6) / 12));
