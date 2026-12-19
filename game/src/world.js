// The archipelago: islands, a smoking volcano, the ring course and the runway.
//
// Terrain is an analytic height field — a sum of smooth island bumps plus a
// volcanic cone — so collision, the rendered mesh, tree placement and the
// minimap all agree exactly, with no heightmap asset to download. The course
// runs north over the islands: seven golden rings of shrinking radius, then a
// final approach onto the runway strip on the far island.

import { clamp, lerp, makeRng, hash2, dist2Sq, smoothstep } from './util.js';
import { WORLD } from './config.js';

// Hand-placed islands shape the course; seeded islets fill the horizon.
// x/z in metres (north is -Z), radius is the shoreline radius, height the peak.
const ISLANDS = [
  // The home island behind the start: beach, palms, a low green dome.
  { x: -560, z: 820, radius: 540, height: 88, kind: 'jungle' },
  { x: 680, z: 560, radius: 430, height: 64, kind: 'jungle' },
  // Flanking the first rings, far enough out that the course flies over sea.
  { x: -860, z: 40, radius: 500, height: 120, kind: 'jungle' },
  { x: 900, z: -200, radius: 470, height: 96, kind: 'jungle' },
  // The volcano: the landmark of the middle course, west of ring three.
  { x: -820, z: -840, radius: 640, height: 300, kind: 'volcano' },
  { x: 860, z: -780, radius: 420, height: 78, kind: 'jungle' },
  { x: -760, z: -1440, radius: 460, height: 110, kind: 'jungle' },
  { x: 880, z: -1400, radius: 540, height: 140, kind: 'jungle' },
  // A second, smaller cone far east for the skyline.
  { x: 1500, z: -1050, radius: 640, height: 230, kind: 'volcano' },
  { x: -1450, z: -300, radius: 620, height: 150, kind: 'jungle' },
  { x: 1420, z: 420, radius: 560, height: 104, kind: 'jungle' },
  { x: -1380, z: 900, radius: 540, height: 92, kind: 'jungle' },
  // The runway island: long, low, flat-topped where the strip sits.
  { x: 0, z: -2920, radius: 780, height: 44, kind: 'runway' },
  { x: -1050, z: -2400, radius: 520, height: 126, kind: 'jungle' },
  { x: 1080, z: -2520, radius: 560, height: 118, kind: 'jungle' },
  { x: -900, z: -3450, radius: 640, height: 160, kind: 'jungle' },
  { x: 950, z: -3500, radius: 600, height: 132, kind: 'jungle' },
  { x: 0, z: -3950, radius: 760, height: 190, kind: 'jungle' },
];

// The runway strip, aligned north-south on its island. The threshold (the
// end you aim for on a northerly landing) is the southern end.
export const RUNWAY = {
  x: 0,
  z: -2920,
  length: 560,
  width: 48,
  heading: 0, // strip direction; land heading north or south
  elevation: 30,
};

function runwayFlatten(x, z) {
  // Blend factor 0..1: how strongly the terrain is pressed to strip elevation.
  const dx = Math.abs(x - RUNWAY.x);
  const dz = Math.abs(z - RUNWAY.z);
  const fx = 1 - smoothstep((dx - RUNWAY.width * 1.6) / 150);
  const fz = 1 - smoothstep((dz - RUNWAY.length * 0.62) / 190);
  return clamp(Math.min(fx, fz), 0, 1);
}

/** Height of the land (or sea floor, negative) at a world x/z. */
export function terrainHeight(x, z) {
  let h = -26; // sea floor
  for (const isle of ISLANDS) {
    const dSq = dist2Sq(x, z, isle.x, isle.z);
    const reach = isle.radius * 1.55;
    if (dSq > reach * reach) continue;
    const d = Math.sqrt(dSq) / isle.radius; // 1 at the shoreline
    let bump;
    if (isle.kind === 'volcano') {
      // A cone with a crater dip at the summit and a jungle skirt.
      const cone = Math.max(0, 1 - d * 0.92);
      bump = isle.height * Math.pow(cone, 1.35);
      const crater = Math.exp(-d * d * 90) * isle.height * 0.16;
      bump -= crater;
      bump += isle.height * 0.1 * Math.exp(-d * d * 2.2);
    } else if (isle.kind === 'runway') {
      bump = isle.height * Math.exp(-d * d * 1.15);
    } else {
      // Rolling jungle dome with a shoulder, so ridges catch the light.
      bump = isle.height * (Math.exp(-d * d * 1.7) + 0.32 * Math.exp(-d * d * 5.5));
    }
    // Gentle deterministic relief so slopes are not perfectly smooth.
    bump += Math.sin(x * 0.011 + z * 0.007) * 3.2 * clamp(bump / 60, 0, 1);
    bump += Math.sin(x * 0.033 - z * 0.021) * 1.4 * clamp(bump / 40, 0, 1);
    if (bump - 8 > h) h = bump - 8;
  }
  const flat = runwayFlatten(x, z);
  if (flat > 0) h = lerp(h, RUNWAY.elevation, flat);
  return h;
}

/** True when a point is over land above the waterline. */
export function isLand(x, z) {
  return terrainHeight(x, z) > 0.5;
}

/** Surface description used for colouring and for crash/landing logic. */
export function surfaceAt(x, z) {
  const dx = Math.abs(x - RUNWAY.x);
  const dz = Math.abs(z - RUNWAY.z);
  if (dx <= RUNWAY.width / 2 && dz <= RUNWAY.length / 2) return 'runway';
  const h = terrainHeight(x, z);
  if (h <= 0.5) return 'water';
  if (h < 4) return 'sand';
  return 'land';
}

// ---------------------------------------------------------------- the course

// Seven rings, each smaller and a little lower or higher than the last, laid
// in a lazy S over the islands so the pilot must bank both ways. `dir` is the
// direction of travel through the ring, used for pass detection.
const RING_DEFS = [
  { x: 0, y: 182, z: 210, radius: 36 },
  { x: 300, y: 214, z: -260, radius: 34 },
  { x: -270, y: 196, z: -720, radius: 32 },
  { x: 330, y: 238, z: -1180, radius: 30 },
  { x: -210, y: 205, z: -1640, radius: 28 },
  { x: 170, y: 186, z: -2020, radius: 26 },
  { x: 0, y: 148, z: -2340, radius: 25 },
];

export function buildRings() {
  const rings = RING_DEFS.map((def, i) => {
    const prev = i === 0 ? { x: 0, y: 178, z: 640 } : RING_DEFS[i - 1];
    const next = i === RING_DEFS.length - 1
      ? { x: RUNWAY.x, y: RUNWAY.elevation + 26, z: RUNWAY.z + 180 }
      : RING_DEFS[i + 1];
    // Face the ring along the course direction through it.
    let dx = next.x - prev.x;
    let dy = next.y - prev.y;
    let dz = next.z - prev.z;
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len; dy /= len; dz /= len;
    return {
      index: i,
      x: def.x, y: def.y, z: def.z,
      radius: def.radius,
      dir: { x: dx, y: dy, z: dz },
      state: 'pending', // pending | active | done | missed
      pulse: i * 0.7,
    };
  });
  if (rings.length) rings[0].state = 'active';
  return rings;
}

/** Signed distance of a point from a ring's plane (negative before it). */
export function ringPlaneDistance(ring, p) {
  return (p.x - ring.x) * ring.dir.x
    + (p.y - ring.y) * ring.dir.y
    + (p.z - ring.z) * ring.dir.z;
}

/** Radial distance from a point to the ring's centre line. */
export function ringRadialDistance(ring, p) {
  const along = ringPlaneDistance(ring, p);
  const cx = ring.x + ring.dir.x * along;
  const cy = ring.y + ring.dir.y * along;
  const cz = ring.z + ring.dir.z * along;
  return Math.hypot(p.x - cx, p.y - cy, p.z - cz);
}

// ------------------------------------------------------------------ scenery

/** Palm/jungle trees scattered on the islands, deterministic by seed. */
export function buildTrees(seed) {
  const rng = makeRng(seed ^ 0x51ab);
  const trees = [];
  for (const isle of ISLANDS) {
    if (isle.kind === 'runway') continue;
    const count = Math.round(isle.radius * 0.55);
    for (let i = 0; i < count; i++) {
      const angle = rng() * Math.PI * 2;
      const dist = Math.sqrt(rng()) * isle.radius * 0.94;
      const x = isle.x + Math.cos(angle) * dist;
      const z = isle.z + Math.sin(angle) * dist;
      const h = terrainHeight(x, z);
      if (h < 3 || h > 150) continue;
      if (surfaceAt(x, z) === 'runway') continue;
      trees.push({
        x, z, y: h,
        scale: 0.75 + rng() * 0.9,
        palm: h < 16 && rng() < 0.75,
        tint: rng(),
        lean: (rng() - 0.5) * 0.35,
      });
    }
  }
  // A neat avenue of palms either side of the runway strip.
  for (let i = 0; i < 16; i++) {
    const z = RUNWAY.z - RUNWAY.length / 2 + (i / 15) * RUNWAY.length;
    for (const side of [-1, 1]) {
      const x = RUNWAY.x + side * (RUNWAY.width / 2 + 26);
      trees.push({
        x, z, y: terrainHeight(x, z),
        scale: 1.05, palm: true, tint: hash2(i, side), lean: side * -0.12,
      });
    }
  }
  return trees;
}

/** Puffy trade-wind clouds drifting slowly east, deterministic by seed. */
export function buildClouds(seed) {
  const rng = makeRng(seed ^ 0x9e37);
  const clouds = [];
  for (let i = 0; i < WORLD.cloudCount; i++) {
    const puffs = [];
    const puffCount = 4 + Math.floor(rng() * 4);
    for (let p = 0; p < puffCount; p++) {
      puffs.push({
        dx: (rng() - 0.5) * 130,
        dy: (rng() - 0.5) * 18,
        r: 26 + rng() * 40,
      });
    }
    clouds.push({
      x: (rng() - 0.5) * 5600,
      y: 400 + rng() * 260,
      z: 900 - rng() * 5600,
      scale: 0.7 + rng() * 1.1,
      drift: 2.2 + rng() * 2.6,
      puffs,
      shade: rng(),
    });
  }
  return clouds;
}

/** Flocks of seabirds wheeling over the water between islands. */
export function buildBirds(seed) {
  const rng = makeRng(seed ^ 0x77c1);
  const flocks = [];
  for (let i = 0; i < WORLD.birdFlocks; i++) {
    flocks.push({
      cx: (rng() - 0.5) * 1800,
      cy: 120 + rng() * 130,
      cz: 300 - rng() * 3000,
      radius: 90 + rng() * 160,
      speed: (0.05 + rng() * 0.06) * (rng() < 0.5 ? -1 : 1),
      phase: rng() * Math.PI * 2,
      count: 5 + Math.floor(rng() * 5),
    });
  }
  return flocks;
}

/** Volcano summits, for smoke emitters and the lava glow. */
export function volcanoSummits() {
  return ISLANDS
    .filter((isle) => isle.kind === 'volcano')
    .map((isle) => ({
      x: isle.x,
      y: terrainHeight(isle.x, isle.z) + 6,
      z: isle.z,
      height: isle.height,
    }));
}

export function islands() {
  return ISLANDS;
}

/** A few named places for the HUD's "over …" readout. */
const PLACES = [
  { x: 0, z: 640, name: 'Home Lagoon' },
  { x: -760, z: -820, name: 'Mount Api' },
  { x: 1500, z: -1050, name: 'Mount Bara' },
  { x: 0, z: -2920, name: 'Runway Island' },
  { x: 720, z: -180, name: 'Turtle Bay' },
  { x: -680, z: 60, name: 'Palm Strait' },
];

export function nearestPlace(x, z) {
  let best = PLACES[0];
  let bestD = Infinity;
  for (const place of PLACES) {
    const d = dist2Sq(x, z, place.x, place.z);
    if (d < bestD) {
      bestD = d;
      best = place;
    }
  }
  return best.name;
}
