// Nusantara Ring Runner — shared tuning constants.
//
// Everything gameplay-shaped lives here so the flight model, the renderer and
// the HUD all read the same numbers: world scale, aircraft limits, scoring,
// fuel, camera and the deterministic screenshot poses. Distances are metres,
// speeds are metres per second (the HUD converts to knots), angles radians
// unless a name says Deg.

export const VIEW = {
  width: 1280,
  height: 720,
  // Focal length of the pseudo-3D projection, in pixels. Roughly a 62 degree
  // vertical field of view: wide enough to feel fast, narrow enough that the
  // next ring reads as a target instead of a speck.
  focal: 640,
  near: 2.5,
  far: 5200,
};

export const PLANE = {
  start: { x: 0, y: 178, z: 640 },
  startHeading: 0, // 0 = north (-Z), increasing clockwise seen from above
  cruiseSpeed: 58,
  minSpeed: 16,
  maxSpeed: 118,
  boostSpeed: 138,
  stallSpeed: 27,
  warnSpeed: 34,
  // Throttle maps to a target airspeed; the engine chases it with lag so the
  // aeroplane feels heavy instead of teleporting between speeds.
  throttleIdleSpeed: 24,
  throttleFullSpeed: 104,
  accelRate: 0.32, // fraction of the speed gap closed per second
  boostAccel: 26, // extra m/s^2 while Space is held and fuel remains
  gravity: 9.81,
  pitchRate: 0.85, // rad/s at full elevator
  rollRate: 1.9, // rad/s at full aileron
  maxPitch: 0.72,
  maxRoll: 1.15,
  turnRate: 0.62, // rad/s of heading change at 90 degrees of bank, scaled by sin(roll)
  autoLevel: 0.55, // how eagerly the wings level themselves with no aileron input
  pitchStability: 0.35,
  fuelCapacity: 100,
  fuelBurnIdle: 0.16, // units per second
  fuelBurnFull: 0.95,
  fuelBurnBoost: 1.7,
  // Landing envelope: inside all of these on the runway strip is a landing,
  // outside any of them on solid ground is a crash.
  landMaxSpeed: 52,
  landMaxSink: 7.5, // m/s downward
  landMaxBank: 0.32, // rad
  landMaxHeadingError: 0.42, // rad from runway direction, either way round
};

export const SCORE = {
  ring: 500,
  nearMiss: 120,
  comboStep: 0.5, // each chained ring adds +50% to the next ring's value
  comboMax: 4,
  landingBase: 1500,
  landingSmooth: 900, // scaled by how gentle the touchdown was
  fuelBonusPerUnit: 12,
  timeParSeconds: 150,
  timeBonusPerSecond: 18,
  lowPass: 75, // skimming a ridge or the sea at speed
  lowPassCooldown: 6,
};

export const WORLD = {
  seaLevel: 0,
  ceiling: 620,
  boundary: 3400, // soft wall: the HUD warns, then a gentle turn pushes you back
  terrainStep: 64, // metres between terrain mesh vertices
  terrainExtent: 3584, // metres of mesh drawn around the camera
  treeDrawDistance: 1750,
  cloudCount: 34,
  birdFlocks: 5,
};

export const CAMERA = {
  chaseDistance: 40,
  chaseHeight: 11.5,
  lookAhead: 150,
  rollFollow: 0.38, // fraction of the plane's bank the camera inherits
  smoothing: 4.2, // exponential smoothing rate for the chase position
  cockpitHeight: 2.1,
  fovKickBoost: 46, // extra focal-length pixels at full boost: a speed cue
};

export const COLORS = {
  skyTop: '#2e6fb7',
  skyMid: '#79b7d9',
  skyHorizon: '#ffd9a0',
  sunCore: '#fff3c4',
  sunGlow: 'rgba(255, 190, 92, 0.55)',
  seaShallow: '#23909a',
  seaDeep: '#14607f',
  sand: '#ecd9a4',
  grassLow: '#4da653',
  grassHigh: '#2e7d46',
  jungle: '#1f6b3e',
  rock: '#7a6a5c',
  volcano: '#4c4038',
  lava: '#ff7a33',
  ringGold: '#ffc233',
  ringGoldHot: '#ffe9a3',
  ringDone: 'rgba(140, 230, 170, 0.55)',
  runwayAsphalt: '#3c4148',
  runwayLine: '#f4f6f8',
  hudPanel: 'rgba(5, 26, 40, 0.66)',
  hudPanelEdge: 'rgba(150, 220, 255, 0.35)',
  hudText: '#eaf6ff',
  hudDim: '#9fc6dd',
  hudCyan: '#54e0ff',
  hudAmber: '#ffd166',
  hudRed: '#ff6b5e',
  hudGreen: '#7be495',
  planeRed: '#d7263d',
  planeWhite: '#f7f3ea',
  planeDark: '#26313d',
};

// Deterministic poses for ?shot=… screenshots and for the title-screen
// attract flight. Each pose is a full aircraft state, so a screenshot shows
// exactly the HUD, score and instruments a player would see at that moment.
export const SHOT_POSES = {
  ring: {
    x: 6, y: 186, z: 452, heading: -0.02, pitch: 0.03, roll: -0.14,
    speed: 63, throttle: 0.72, score: 1750, ringsDone: 0, combo: 2,
    fuel: 86, time: 24.6, view: 'chase',
  },
  runway: {
    x: -4, y: 102, z: -2190, heading: 0.015, pitch: -0.055, roll: 0.05,
    speed: 44, throttle: 0.34, score: 6850, ringsDone: 6, combo: 3,
    fuel: 41, time: 118.2, view: 'chase',
  },
  title: {
    x: -30, y: 205, z: 560, heading: 0.1, pitch: 0.02, roll: -0.2,
    speed: 57, throttle: 0.62, score: 0, ringsDone: 0, combo: 1,
    fuel: 100, time: 0, view: 'chase',
  },
  cockpit: {
    x: 228, y: 206, z: 36, heading: 0.21, pitch: 0.015, roll: 0.12,
    speed: 66, throttle: 0.78, score: 2250, ringsDone: 1, combo: 2,
    fuel: 79, time: 41.8, view: 'cockpit',
  },
};

export const HELP_LINES = [
  ['W / S or Shift / Ctrl', 'throttle up / down'],
  ['Arrow keys or A D', 'pitch and bank'],
  ['Space', 'boost — fast, thirsty'],
  ['C', 'chase / cockpit camera'],
  ['P', 'pause        M  mute        R  restart'],
];

export const TIPS = [
  'Thread the gold rings in order — the compass arrow always points at the next one.',
  'Bank to turn. A steep bank at low speed is how stalls happen.',
  'Boost is glorious and drinks fuel. Save some for the landing.',
  'A gentle touchdown on the island runway is worth more than a fast one.',
  'Skim a ridge or the sea at speed for a low-pass bonus — once in a while.',
];
