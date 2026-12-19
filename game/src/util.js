// Small maths helpers shared by the world, the renderer and the flight model.
//
// The game is fully deterministic for a given seed: island placement, trees,
// clouds and water sparkle all come from a seeded generator, so screenshots
// and replays look identical on every machine and every run.

/** Clamp v into [lo, hi]. */
export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Linear interpolation between a and b by t (t is not clamped). */
export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** Smoothstep easing on [0, 1], flat at both ends. */
export function smoothstep(t) {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/** Frame-rate independent exponential approach: move current toward target. */
export function damp(current, target, rate, dt) {
  return lerp(current, target, 1 - Math.exp(-rate * dt));
}

/** Wrap an angle into [-PI, PI]. */
export function wrapAngle(a) {
  let x = a % (Math.PI * 2);
  if (x > Math.PI) x -= Math.PI * 2;
  if (x < -Math.PI) x += Math.PI * 2;
  return x;
}

/** Smallest signed difference from angle a to angle b, in [-PI, PI]. */
export function angleDelta(a, b) {
  return wrapAngle(b - a);
}

export const DEG = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

/** Heading in degrees, 0 = north, clockwise, always in [0, 360). */
export function headingDeg(heading) {
  const d = (heading * RAD2DEG) % 360;
  return d < 0 ? d + 360 : d;
}

/** Compass point label for a heading, e.g. "NE". */
export function compassPoint(heading) {
  const points = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  return points[Math.round(headingDeg(heading) / 45) % 8];
}

/**
 * mulberry32: a tiny, fast, seedable PRNG with good enough distribution for
 * scenery placement. Same seed, same archipelago, forever.
 */
export function makeRng(seed) {
  let state = (seed >>> 0) || 1;
  return function rng() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic 0..1 hash of two integers — water sparkle, tree jitter. */
export function hash2(x, y) {
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Parse an #rrggbb colour into [r, g, b]. */
export function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Blend two #rrggbb colours, t=0 gives a, t=1 gives b. Returns rgb() text. */
export function mixColor(a, b, t) {
  const ca = hexRgb(a);
  const cb = hexRgb(b);
  const k = clamp(t, 0, 1);
  const r = Math.round(lerp(ca[0], cb[0], k));
  const g = Math.round(lerp(ca[1], cb[1], k));
  const bl = Math.round(lerp(ca[2], cb[2], k));
  return `rgb(${r},${g},${bl})`;
}

/** Apply distance fog to an rgb() colour string toward the horizon colour. */
export function fogged(rgb, distance, fogStart = 900, fogEnd = 4600) {
  const t = smoothstep((distance - fogStart) / (fogEnd - fogStart)) * 0.82;
  if (t <= 0.01) return rgb;
  const m = /rgb\((\d+),(\d+),(\d+)\)/.exec(rgb);
  if (!m) return rgb;
  // Horizon haze: warm pale gold, matching the sunset sky band.
  const fr = 255, fg = 217, fb = 160;
  const r = Math.round(lerp(+m[1], fr, t));
  const g = Math.round(lerp(+m[2], fg, t));
  const b = Math.round(lerp(+m[3], fb, t));
  return `rgb(${r},${g},${b})`;
}

/** Format seconds as m:ss.t for the HUD clock. */
export function formatTime(seconds) {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  const whole = Math.floor(rest);
  const tenth = Math.floor((rest - whole) * 10);
  return `${m}:${String(whole).padStart(2, '0')}.${tenth}`;
}

/** Thousands separators without depending on locale data. */
export function formatScore(n) {
  const s = String(Math.round(Math.abs(n)));
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += ',';
    out += s[i];
  }
  return (n < 0 ? '-' : '') + out;
}

/** Metres per second to knots, the unit pilots actually read. */
export function toKnots(ms) {
  return ms * 1.94384;
}

/** Metres to feet for the altimeter. */
export function toFeet(m) {
  return m * 3.28084;
}

/** Distance between two {x,y,z} points. */
export function distance3(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/** Squared 2D distance, for cheap broad-phase checks. */
export function dist2Sq(ax, az, bx, bz) {
  const dx = ax - bx;
  const dz = az - bz;
  return dx * dx + dz * dz;
}

/**
 * Forward vector for a heading/pitch pair. Heading 0 faces north (-Z),
 * positive heading turns east; positive pitch climbs.
 */
export function forwardVector(heading, pitch) {
  const cp = Math.cos(pitch);
  return {
    x: Math.sin(heading) * cp,
    y: Math.sin(pitch),
    z: -Math.cos(heading) * cp,
  };
}

/** Right vector (starboard) for a heading, ignoring pitch and roll. */
export function rightVector(heading) {
  return { x: Math.cos(heading), y: 0, z: Math.sin(heading) };
}

/** Read a query parameter from the page URL, or null. */
export function queryParam(name) {
  try {
    return new URLSearchParams(window.location.search).get(name);
  } catch {
    return null;
  }
}
