// Nusantara Ring Runner — game state, flight model and main loop.
//
// You are the pilot of a red-and-white propeller plane over a volcanic
// tropical archipelago at golden hour. Thread seven golden rings in order —
// each smaller than the last, laid in an S over the islands so you bank both
// ways — then bring her home onto the runway strip on the far island before
// the fuel runs out. Arcade physics with honest consequences: throttle lag,
// gravity in the climb, a stall that drops the nose, wind that pushes you
// off line, and a landing envelope that rewards a gentle touchdown.
//
// States: title (attract flight) -> playing <-> paused -> over (results).
// A ?shot=ring|runway|title|cockpit query freezes a deterministic pose for
// screenshots; ?seed=n reseeds the scenery.

import { PLANE, SCORE, WORLD, SHOT_POSES, COLORS } from './config.js';
import {
  clamp, lerp, damp, wrapAngle, angleDelta, forwardVector,
  queryParam, distance3,
} from './util.js';
import {
  buildRings, buildTrees, buildClouds, buildBirds, terrainHeight,
  surfaceAt, ringPlaneDistance, ringRadialDistance, RUNWAY, volcanoSummits,
} from './world.js';
import { Renderer } from './render.js';
import { Hud } from './hud.js';
import { Input } from './input.js';
import { GameAudio } from './audio.js';

const canvas = document.getElementById('game');
const renderer = new Renderer(canvas);
const hud = new Hud(canvas);
const input = new Input(canvas);
const audio = new GameAudio();

const seedParam = Number.parseInt(queryParam('seed') || '1', 10);
const SEED = Number.isFinite(seedParam) ? seedParam : 1;
const SHOT = queryParam('shot');

const game = {
  state: 'title',
  time: 0,
  wallTime: 0,
  score: 0,
  best: loadBest(),
  combo: 1,
  ringsDone: 0,
  rings: buildRings(),
  trees: buildTrees(SEED),
  clouds: buildClouds(SEED),
  birds: buildBirds(SEED),
  particles: [],
  plane: freshPlane(),
  view: 'chase',
  muted: false,
  showHelp: false,
  message: null,
  target: null,
  stalled: false,
  terrainWarning: false,
  outOfBounds: false,
  windBearing: 2.25, // from the south-west, pushing you north-east
  windSpeed: 4.5,
  snapCamera: true,
  result: null,
  breakdown: { ringScore: 0, bonusScore: 0, bonusCount: 0 },
  lowPassCooldown: 0,
  stallWarnCooldown: 0,
  lowFuelWarned: false,
  smokeTimer: 0,
  exhaustTimer: 0,
  overAt: 0,
  frozen: false,
};

function freshPlane() {
  return {
    x: PLANE.start.x,
    y: PLANE.start.y,
    z: PLANE.start.z,
    heading: PLANE.startHeading,
    pitch: 0,
    roll: 0,
    speed: PLANE.cruiseSpeed,
    throttle: 0.62,
    fuel: PLANE.fuelCapacity,
    boosting: false,
    engineOn: true,
    verticalSpeed: 0,
  };
}

function loadBest() {
  try {
    return Number(window.localStorage.getItem('nusantara-ring-runner-best')) || 0;
  } catch {
    return 0;
  }
}

function saveBest() {
  try {
    window.localStorage.setItem('nusantara-ring-runner-best', String(game.best));
  } catch {
    // Private mode or file:// — the best score simply does not persist.
  }
}

function setMessage(text, sub = '', seconds = 2.6, color = COLORS.hudAmber) {
  game.message = { text, sub, until: game.time + seconds, color };
}

function activeRing() {
  return game.rings.find((ring) => ring.state === 'active') || null;
}

function updateTarget() {
  const p = game.plane;
  const ring = activeRing();
  const target = ring
    ? { kind: 'ring', index: ring.index, x: ring.x, y: ring.y, z: ring.z }
    : { kind: 'runway', index: -1, x: RUNWAY.x, y: RUNWAY.elevation + 16, z: RUNWAY.z + 150 };
  target.distance = distance3(p, target);
  target.bearing = Math.atan2(target.x - p.x, -(target.z - p.z));
  game.target = target;
}

// --------------------------------------------------------------- particles

function spawnParticle(particle) {
  if (game.particles.length > 900) game.particles.splice(0, game.particles.length - 900);
  game.particles.push({
    vx: 0, vy: 0, vz: 0, gravity: 0, drag: 0, alpha: 0.8,
    size: 2, color: '#ffffff', fade: 'out', grow: false,
    ...particle,
    life: particle.maxLife,
  });
}

function burst(centre, { count = 60, colors, speed = 26, size = 2.6, life = 1.1, gravity = -9, up = 6 }) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const elevation = (Math.random() - 0.35) * 1.5;
    const v = speed * (0.35 + Math.random() * 0.85);
    spawnParticle({
      x: centre.x, y: centre.y, z: centre.z,
      vx: Math.cos(a) * Math.cos(elevation) * v,
      vy: Math.sin(elevation) * v + up,
      vz: Math.sin(a) * Math.cos(elevation) * v,
      gravity,
      drag: 0.7,
      size: size * (0.6 + Math.random() * 0.9),
      color: colors[i % colors.length],
      alpha: 0.95,
      maxLife: life * (0.6 + Math.random() * 0.8),
    });
  }
}

function updateParticles(dt) {
  for (let i = game.particles.length - 1; i >= 0; i--) {
    const particle = game.particles[i];
    particle.life -= dt;
    if (particle.life <= 0) {
      game.particles.splice(i, 1);
      continue;
    }
    const dragK = Math.exp(-particle.drag * dt);
    particle.vx *= dragK;
    particle.vz *= dragK;
    particle.vy = particle.vy * dragK + particle.gravity * dt;
    particle.x += particle.vx * dt;
    particle.y += particle.vy * dt;
    particle.z += particle.vz * dt;
  }
}

function spawnAmbient(dt) {
  const p = game.plane;
  // Volcano smoke: a lazy column drifting with the wind.
  game.smokeTimer -= dt;
  if (game.smokeTimer <= 0) {
    game.smokeTimer = 0.14;
    for (const summit of volcanoSummits()) {
      if (distance3(p, summit) > 3400) continue;
      spawnParticle({
        x: summit.x + (Math.random() - 0.5) * 26,
        y: summit.y + 4,
        z: summit.z + (Math.random() - 0.5) * 26,
        vx: Math.sin(game.windBearing) * game.windSpeed * 0.9,
        vy: 13 + Math.random() * 7,
        vz: -Math.cos(game.windBearing) * game.windSpeed * 0.9,
        drag: 0.12,
        size: 13 + Math.random() * 12,
        color: 'rgba(240, 236, 230, 0.85)',
        alpha: 0.34,
        fade: 'inout',
        grow: true,
        maxLife: 5.5 + Math.random() * 3,
      });
      // Occasional ember in the plume.
      if (Math.random() < 0.22) {
        spawnParticle({
          x: summit.x, y: summit.y + 8, z: summit.z,
          vx: (Math.random() - 0.5) * 9,
          vy: 17 + Math.random() * 12,
          vz: (Math.random() - 0.5) * 9,
          gravity: -5,
          size: 2.4,
          color: '#ff9a3d',
          alpha: 0.95,
          maxLife: 1.6,
        });
      }
    }
  }

  if (game.state !== 'playing' && game.state !== 'title') return;
  // Exhaust puffs at high throttle, wingtip vapour in a hard bank or boost.
  game.exhaustTimer -= dt;
  if (game.exhaustTimer <= 0) {
    game.exhaustTimer = p.boosting ? 0.016 : 0.045;
    const fwd = forwardVector(p.heading, p.pitch);
    if (p.engineOn && p.throttle > 0.55) {
      spawnParticle({
        x: p.x - fwd.x * 7, y: p.y - 1.1, z: p.z - fwd.z * 7,
        vx: -fwd.x * 9, vy: -1.5, vz: -fwd.z * 9,
        drag: 1.1,
        size: p.boosting ? 3.4 : 2.2,
        color: p.boosting ? 'rgba(255, 214, 150, 0.9)' : 'rgba(235, 240, 244, 0.8)',
        alpha: p.boosting ? 0.5 : 0.3,
        fade: 'inout',
        grow: true,
        maxLife: 0.85,
      });
    }
    if (Math.abs(p.roll) > 0.62 || p.boosting) {
      const right = { x: Math.cos(p.heading), z: Math.sin(p.heading) };
      for (const side of [-1, 1]) {
        spawnParticle({
          x: p.x + right.x * side * 11,
          y: p.y + Math.sin(p.roll) * side * -4.5,
          z: p.z + right.z * side * 11,
          vx: -fwd.x * 6, vy: -0.6, vz: -fwd.z * 6,
          drag: 0.8,
          size: 1.9,
          color: 'rgba(255,255,255,0.9)',
          alpha: 0.42,
          fade: 'inout',
          grow: true,
          maxLife: 1.15,
        });
      }
    }
  }
}

// ------------------------------------------------------------------- runs

function resetRun() {
  game.plane = freshPlane();
  game.rings = buildRings();
  game.particles = [];
  game.score = 0;
  game.combo = 1;
  game.ringsDone = 0;
  game.time = 0;
  game.message = null;
  game.result = null;
  game.breakdown = { ringScore: 0, bonusScore: 0, bonusCount: 0 };
  game.lowPassCooldown = 0;
  game.lowFuelWarned = false;
  game.stalled = false;
  game.snapCamera = true;
  updateTarget();
}

function startRun() {
  resetRun();
  game.state = 'playing';
  setMessage('RING 1 AHEAD', 'Thread the gold rings, then land on Runway Island', 3.2);
  audio.ensure();
  audio.click();
}

function finishRun({ landed, inWater, headline, smoothness = 0 }) {
  const p = game.plane;
  const landingScore = landed
    ? Math.round(SCORE.landingBase + SCORE.landingSmooth * smoothness)
    : 0;
  const fuelScore = landed ? Math.round(p.fuel * SCORE.fuelBonusPerUnit) : 0;
  const timeScore = landed && game.ringsDone === game.rings.length
    ? Math.max(0, Math.round((SCORE.timeParSeconds - game.time) * SCORE.timeBonusPerSecond))
    : 0;
  game.score += landingScore + fuelScore + timeScore;
  const newBest = game.score > game.best;
  if (newBest) {
    game.best = game.score;
    saveBest();
  }
  game.result = {
    landed,
    inWater,
    headline,
    landingScore,
    fuelScore,
    timeScore,
    ringScore: game.breakdown.ringScore,
    bonusScore: game.breakdown.bonusScore,
    bonusCount: game.breakdown.bonusCount,
    landingGrade: smoothness > 0.82
      ? 'Greaser!'
      : smoothness > 0.6
        ? 'Smooth'
        : smoothness > 0.38
          ? 'Firm'
          : 'Thumped it on',
    newBest,
  };
  game.state = 'over';
  game.overAt = game.wallTime;
  if (landed) {
    audio.touchdown(smoothness);
    audio.fanfare();
    burst(
      { x: p.x, y: p.y + 6, z: p.z },
      { count: 90, colors: ['#ffd166', '#7be495', '#54e0ff', '#ffffff', '#ff6b5e'], speed: 30, life: 1.7, gravity: -13 },
    );
  } else {
    audio.crash(inWater);
    burst(
      { x: p.x, y: p.y + 3, z: p.z },
      inWater
        ? { count: 110, colors: ['#dff7ef', '#9fd8e8', '#ffffff'], speed: 24, life: 1.5, gravity: -16, up: 15 }
        : { count: 110, colors: ['#ff9a3d', '#ff6b5e', '#5a4638', '#f7f3ea'], speed: 30, life: 1.6, gravity: -14, up: 11 },
    );
  }
}

// ------------------------------------------------------------------ rings

function advanceRing() {
  const next = game.rings.find((ring) => ring.state === 'pending');
  if (next) {
    next.state = 'active';
    return next;
  }
  return null;
}

function checkRingCrossing(prevPos) {
  const ring = activeRing();
  if (!ring) return;
  const p = game.plane;
  const before = ringPlaneDistance(ring, prevPos);
  const after = ringPlaneDistance(ring, p);
  if (!(before < 0 && after >= 0)) return;

  const radial = ringRadialDistance(ring, p);
  if (radial <= ring.radius) {
    ring.state = 'done';
    game.ringsDone++;
    const gained = Math.round(SCORE.ring * game.combo);
    game.score += gained;
    game.breakdown.ringScore += gained;
    burst(ring, {
      count: 70,
      colors: ['#ffd166', '#ffe9a3', '#ffffff', '#7be495'],
      speed: 30, size: 2.8, life: 1.25, gravity: -4,
    });
    audio.ring(game.combo);
    const next = advanceRing();
    if (next) {
      setMessage(
        `RING ${ring.index + 1} CLEAR  +${gained}`,
        game.combo > 1 ? `Combo ×${game.combo.toFixed(1)} — ring ${next.index + 1} is next` : `Ring ${next.index + 1} is next`,
        2.4,
        COLORS.hudGreen,
      );
    } else {
      setMessage(
        'ALL RINGS CLEAR!',
        'Now land on the runway — gentle, aligned, and slow',
        3.6,
        COLORS.hudGreen,
      );
    }
    game.combo = clamp(game.combo + SCORE.comboStep, 1, SCORE.comboMax);
  } else if (radial <= ring.radius * 1.75) {
    ring.state = 'missed';
    game.score += SCORE.nearMiss;
    game.breakdown.bonusScore += SCORE.nearMiss;
    game.breakdown.bonusCount++;
    audio.nearMiss();
    const next = advanceRing();
    setMessage(
      `NEAR MISS  +${SCORE.nearMiss}`,
      next ? `So close — ring ${next.index + 1} is next` : 'So close — bring her home to the runway',
      2.4,
    );
    game.combo = 1;
  } else {
    ring.state = 'missed';
    audio.missed();
    const next = advanceRing();
    setMessage(
      `RING ${ring.index + 1} MISSED`,
      next ? `Combo lost — ring ${next.index + 1} is next` : 'Combo lost — the runway is still yours',
      2.4,
      COLORS.hudRed,
    );
    game.combo = 1;
  }
  updateTarget();
}

// ----------------------------------------------------------------- flight

function stepFlight(dt) {
  const p = game.plane;
  const controls = input.controls();
  const prevPos = { x: p.x, y: p.y, z: p.z };

  // Throttle and engine.
  p.throttle = clamp(p.throttle + controls.throttleDelta * 0.55 * dt, 0, 1);
  p.engineOn = p.fuel > 0;
  p.boosting = controls.boost && p.fuel > 0 && p.speed > 20;
  if (p.fuel > 0) {
    const burn = lerp(PLANE.fuelBurnIdle, PLANE.fuelBurnFull, p.throttle)
      + (p.boosting ? PLANE.fuelBurnBoost : 0);
    p.fuel = Math.max(0, p.fuel - burn * dt);
    if (p.fuel === 0) {
      audio.engineSputter();
      setMessage('ENGINE OUT', 'Glide her home — keep the nose down and the speed up', 3.4, COLORS.hudRed);
    } else if (p.fuel < 16 && !game.lowFuelWarned) {
      game.lowFuelWarned = true;
      audio.lowFuel();
      setMessage('LOW FUEL', 'The runway is north — no more sightseeing', 2.8);
    }
  }

  // Airspeed: engine chases the throttle setting, gravity trades speed for
  // height, boost adds raw thrust, brakes dump speed for the approach.
  const targetSpeed = p.engineOn
    ? lerp(PLANE.throttleIdleSpeed, PLANE.throttleFullSpeed, p.throttle)
    : PLANE.minSpeed + 6;
  p.speed += (targetSpeed - p.speed) * PLANE.accelRate * dt;
  p.speed -= Math.sin(p.pitch) * PLANE.gravity * 1.55 * dt;
  if (p.boosting) p.speed += PLANE.boostAccel * dt;
  if (controls.brake) p.speed -= 17 * dt;
  p.speed = clamp(p.speed, PLANE.minSpeed, p.boosting ? PLANE.boostSpeed : PLANE.maxSpeed);

  // Stall: below flying speed the wing gives up — nose drops, buffet shakes,
  // and the aeroplane sinks until speed returns.
  game.stalled = p.speed < PLANE.stallSpeed && p.y > Math.max(terrainHeight(p.x, p.z), 0) + 14;
  if (game.stalled) {
    game.stallWarnCooldown -= dt;
    if (game.stallWarnCooldown <= 0) {
      game.stallWarnCooldown = 1.15;
      audio.stallWarning();
    }
  }

  // Attitude. Control authority fades a little at very low speed.
  const authority = clamp(p.speed / 46, 0.45, 1.15);
  if (controls.pitch !== 0) {
    p.pitch += controls.pitch * PLANE.pitchRate * authority * dt;
  } else {
    p.pitch = damp(p.pitch, 0, PLANE.pitchStability, dt);
  }
  if (game.stalled) p.pitch -= 0.62 * dt;
  p.pitch = clamp(p.pitch, -PLANE.maxPitch, PLANE.maxPitch);

  if (controls.roll !== 0) {
    p.roll += controls.roll * PLANE.rollRate * authority * dt;
  } else {
    p.roll = damp(p.roll, 0, PLANE.autoLevel, dt);
  }
  if (game.stalled) p.roll += Math.sin(game.time * 23) * 0.55 * dt;
  p.roll = clamp(p.roll, -PLANE.maxRoll, PLANE.maxRoll);

  // Bank turns the aeroplane; slower flight turns tighter.
  const turn = Math.sin(p.roll) * PLANE.turnRate * clamp(56 / Math.max(p.speed, 30), 0.62, 1.35);
  p.heading = wrapAngle(p.heading + turn * dt);

  // Soft boundary: warn, then a gentle nudge back toward the archipelago.
  const centreDist = Math.hypot(p.x, p.z + 1350);
  game.outOfBounds = centreDist > WORLD.boundary;
  if (game.outOfBounds) {
    const home = Math.atan2(-p.x, p.z + 1350);
    p.heading = wrapAngle(p.heading + angleDelta(p.heading, home) * 0.35 * dt);
  }

  // Velocity: forward flight plus wind drift plus stall sink.
  const fwd = forwardVector(p.heading, p.pitch);
  const lift = clamp((p.speed - PLANE.stallSpeed * 0.72) / (PLANE.stallSpeed * 0.6), 0, 1);
  const sink = (1 - lift) * 15;
  const gust = Math.sin(game.time * 0.9) * 1.1 + Math.sin(game.time * 2.7) * 0.5;
  const windX = Math.sin(game.windBearing) * (game.windSpeed + gust);
  const windZ = -Math.cos(game.windBearing) * (game.windSpeed + gust);
  p.x += (fwd.x * p.speed + windX) * dt;
  p.y += (fwd.y * p.speed - sink) * dt;
  p.z += (fwd.z * p.speed + windZ) * dt;
  if (p.y > WORLD.ceiling) {
    p.y = WORLD.ceiling;
    p.pitch = Math.min(p.pitch, -0.04);
  }
  const rawVertical = dt > 0 ? (p.y - prevPos.y) / dt : 0;
  p.verticalSpeed = damp(p.verticalSpeed, rawVertical, 7, dt);

  game.time += dt;
  game.lowPassCooldown = Math.max(0, game.lowPassCooldown - dt);

  checkRingCrossing(prevPos);
  updateTarget();

  // Terrain awareness: what is 280 m ahead, at our height?
  const aheadX = p.x + fwd.x * 300;
  const aheadZ = p.z + fwd.z * 300;
  game.terrainWarning = terrainHeight(aheadX, aheadZ) > p.y - 16
    && terrainHeight(p.x, p.z) < p.y - 30;

  // Low-pass bonus for skimming the scenery at speed.
  const ground = Math.max(terrainHeight(p.x, p.z), 0);
  const agl = p.y - ground;
  if (agl < 27 && agl > 7 && p.speed > 72 && game.lowPassCooldown === 0) {
    game.lowPassCooldown = SCORE.lowPassCooldown;
    game.score += SCORE.lowPass;
    game.breakdown.bonusScore += SCORE.lowPass;
    game.breakdown.bonusCount++;
    setMessage(`LOW PASS  +${SCORE.lowPass}`, 'The palms are impressed. The insurance company is not.', 2.2, COLORS.hudCyan);
    audio.nearMiss();
  }

  // Ground contact: landing, ditching or crashing.
  if (p.y <= ground + 2.3) {
    p.y = ground + 2.3;
    const surface = surfaceAt(p.x, p.z);
    const headingError = Math.min(
      Math.abs(angleDelta(p.heading, RUNWAY.heading)),
      Math.abs(angleDelta(p.heading, RUNWAY.heading + Math.PI)),
    );
    const gentle = p.verticalSpeed > -PLANE.landMaxSink;
    const slowEnough = p.speed <= PLANE.landMaxSpeed;
    const wingsLevel = Math.abs(p.roll) <= PLANE.landMaxBank;
    const aligned = headingError <= PLANE.landMaxHeadingError;
    if (surface === 'runway' && gentle && slowEnough && wingsLevel && aligned) {
      const smoothness = clamp(
        1 - (Math.abs(p.verticalSpeed) / PLANE.landMaxSink) * 0.55
        - (p.speed / PLANE.landMaxSpeed) * 0.25
        - (headingError / PLANE.landMaxHeadingError) * 0.2,
        0.05, 1,
      );
      finishRun({
        landed: true,
        inWater: false,
        smoothness,
        headline: game.ringsDone === game.rings.length
          ? 'Every ring threaded and a landing to finish — textbook flying.'
          : `Down safely with ${game.ringsDone} of ${game.rings.length} rings. The gold ones will wait.`,
      });
    } else if (surface === 'water') {
      finishRun({
        landed: false,
        inWater: true,
        headline: p.speed > 70
          ? 'The lagoon does not forgive that much speed.'
          : 'A splash, a float, and a long swim to the beach.',
      });
    } else if (surface === 'runway') {
      const why = !slowEnough
        ? 'Too fast for the strip — she ran out of island.'
        : !gentle
          ? 'That arrival rearranged the landing gear.'
          : !aligned
            ? 'Runways are long in one direction only.'
            : 'Wingtip first is not a landing technique.';
      finishRun({ landed: false, inWater: false, headline: why });
    } else {
      finishRun({
        landed: false,
        inWater: false,
        headline: 'The jungle is beautiful from above. Less so at ground level.',
      });
    }
  }
}

// ------------------------------------------------------------ title flight

function stepTitle(dt) {
  const p = game.plane;
  game.time += dt;
  // A lazy scenic circuit over the home lagoon behind the title card.
  p.roll = Math.sin(game.time * 0.24) * 0.34;
  p.pitch = Math.sin(game.time * 0.31) * 0.045;
  p.speed = 56;
  p.throttle = 0.6;
  p.heading = wrapAngle(p.heading + Math.sin(p.roll) * 0.16 * dt);
  const fwd = forwardVector(p.heading, p.pitch);
  p.x += fwd.x * p.speed * dt;
  p.y += fwd.y * p.speed * dt + Math.sin(game.time * 0.5) * 1.6 * dt;
  p.z += fwd.z * p.speed * dt;
  p.y = clamp(p.y, 150, 250);
  // Keep the circuit over the pretty part of the map.
  const dist = Math.hypot(p.x, p.z - 250);
  if (dist > 1050) {
    const home = Math.atan2(-p.x, -(250 - p.z));
    p.heading = wrapAngle(p.heading + angleDelta(p.heading, home) * 0.5 * dt);
  }
  updateTarget();
}

// ------------------------------------------------------------------- input

function handleEvents() {
  for (const event of input.drainEvents()) {
    if (event === 'mute') {
      game.muted = audio.toggleMute();
      if (game.state === 'playing') {
        setMessage(game.muted ? 'SOUND OFF' : 'SOUND ON', '', 1.1, COLORS.hudCyan);
      }
    } else if (event === 'camera') {
      game.view = game.view === 'chase' ? 'cockpit' : 'chase';
      game.snapCamera = true;
      audio.click();
    } else if (event === 'help') {
      game.showHelp = !game.showHelp;
    } else if (event === 'pause') {
      if (game.state === 'playing') game.state = 'paused';
      else if (game.state === 'paused') game.state = 'playing';
      audio.click();
    } else if (event === 'restart') {
      if (game.state !== 'title') startRun();
    } else if (event === 'start') {
      if (game.state === 'title' || game.state === 'over') startRun();
      else if (game.state === 'paused') game.state = 'playing';
    } else if (event === 'pointer') {
      audio.ensure();
      if (game.state === 'title') startRun();
      else if (game.state === 'over' && game.wallTime - game.overAt > 0.9) startRun();
    }
  }
  if (input.anyGesture) audio.ensure();
}

// ------------------------------------------------------------- shot poses

function applyShotPose(name) {
  const pose = SHOT_POSES[name];
  if (!pose) return false;
  game.plane = {
    ...freshPlane(),
    x: pose.x, y: pose.y, z: pose.z,
    heading: pose.heading, pitch: pose.pitch, roll: pose.roll,
    speed: pose.speed, throttle: pose.throttle,
    fuel: pose.fuel, boosting: false, engineOn: true,
    verticalSpeed: Math.sin(pose.pitch) * pose.speed,
  };
  game.score = pose.score;
  game.combo = pose.combo;
  game.time = pose.time;
  game.view = pose.view;
  game.rings = buildRings();
  game.rings.forEach((ring, i) => {
    if (i < pose.ringsDone) ring.state = 'done';
    else if (i === pose.ringsDone) ring.state = 'active';
    else ring.state = 'pending';
  });
  game.ringsDone = pose.ringsDone;
  game.state = name === 'title' ? 'title' : 'playing';
  game.frozen = true;
  game.snapCamera = true;
  // A little life in the still: smoke and exhaust already in the air.
  for (let i = 0; i < 26; i++) spawnAmbient(0.12);
  updateTarget();
  return true;
}

// -------------------------------------------------------------------- loop

let lastTimestamp = null;

function frame(timestamp) {
  requestAnimationFrame(frame);
  if (lastTimestamp === null) lastTimestamp = timestamp;
  let dt = Math.min((timestamp - lastTimestamp) / 1000, 0.05);
  lastTimestamp = timestamp;
  game.wallTime += dt;

  if (!game.frozen) {
    handleEvents();
    if (game.state === 'title') {
      stepTitle(dt);
      spawnAmbient(dt);
      updateParticles(dt);
    } else if (game.state === 'playing') {
      // Two physics substeps keep ring-crossing detection honest at boost.
      const sub = dt / 2;
      stepFlight(sub);
      if (game.state === 'playing') stepFlight(sub);
      spawnAmbient(dt);
      updateParticles(dt);
    } else if (game.state === 'over') {
      game.time += dt * 0.25;
      // Landing rollout: after a touchdown the aeroplane keeps rolling down
      // the strip, throttle cut, bleeding speed until she stops — the results
      // card floats over a scene that is still alive.
      if (game.result?.landed && game.plane.speed > 0.4) {
        const p = game.plane;
        p.throttle = damp(p.throttle, 0, 3, dt);
        p.boosting = false;
        p.speed = Math.max(0, p.speed - (4.5 + p.speed * 0.14) * dt);
        p.roll = damp(p.roll, 0, 2.4, dt);
        p.pitch = damp(p.pitch, 0, 2.4, dt);
        const fwd = forwardVector(p.heading, 0);
        p.x += fwd.x * p.speed * dt;
        p.z += fwd.z * p.speed * dt;
        p.y = Math.max(terrainHeight(p.x, p.z), 0) + 2.3;
        if (p.speed > 12 && Math.random() < 0.5) {
          spawnParticle({
            x: p.x - fwd.x * 6, y: p.y - 1.6, z: p.z - fwd.z * 6,
            vx: -fwd.x * 4, vy: 1.6, vz: -fwd.z * 4,
            drag: 1.2, size: 2.6,
            color: 'rgba(240, 238, 232, 0.85)', alpha: 0.4,
            fade: 'inout', grow: true, maxLife: 0.9,
          });
        }
      }
      updateParticles(dt);
      spawnAmbient(dt);
    }
    audio.update({
      throttle: game.plane.throttle,
      speed: game.plane.speed,
      boosting: game.plane.boosting,
      engineOn: game.plane.engineOn && game.state !== 'over',
      stalled: game.stalled,
      time: game.wallTime,
    });
  }

  renderer.draw(game, dt);
  hud.draw(game, renderer);
  game.snapCamera = false;
}

// -------------------------------------------------------------------- boot

canvas.tabIndex = 0;
canvas.focus?.();
updateTarget();
if (SHOT && applyShotPose(SHOT)) {
  // Frozen deterministic pose for screenshots.
} else if (SHOT) {
  game.state = 'title';
}

// Exposed for headless verification and curious pilots in the console.
window.__NRR = {
  game,
  start: startRun,
  version: '1.0.0',
};

requestAnimationFrame(frame);
