// Pseudo-3D Canvas2D renderer: sky, sea, island mesh, rings, runway, plane.
//
// The world is real 3D (metres, heading/pitch/roll); the renderer projects it
// with a pinhole camera and painter's-algorithm sorting. Terrain is a mesh
// sampled from the analytic height field in world.js, coloured by altitude
// and slope and fogged toward the sunset horizon. The aeroplane itself is a
// hand-drawn vector sprite — fuselage, striped wings, spinning propeller,
// blinking nav lights — banked and pitched with the flight model, with its
// shadow projected onto the sea or land below. No images, no libraries.

import { VIEW, CAMERA, COLORS, WORLD } from './config.js';
import { clamp, lerp, mixColor, fogged, hash2, forwardVector, smoothstep } from './util.js';
import { terrainHeight, RUNWAY, volcanoSummits } from './world.js';

const SUN_DIR = { x: -0.42, y: 0.3, z: -0.86 };

// Where the cockpit gauges sit on the dashboard; hud.js draws into these.
export const COCKPIT_GAUGES = [
  { id: 'speed', x: 470, y: 618, r: 52 },
  { id: 'horizon', x: 640, y: 612, r: 58 },
  { id: 'alt', x: 810, y: 618, r: 52 },
  { id: 'fuel', x: 330, y: 632, r: 38 },
  { id: 'throttle', x: 950, y: 632, r: 38 },
];

function cross(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalise(v) {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.w = VIEW.width;
    this.h = VIEW.height;
    this.cam = null;
    this.camPos = null; // smoothed chase position
    this.summits = volcanoSummits();
    this.frame = 0;
  }

  // -------------------------------------------------------------- camera

  updateCamera(game, dt) {
    const p = game.plane;
    const fwd = forwardVector(p.heading, p.pitch * 0.72);
    let pos;
    if (game.view === 'cockpit') {
      pos = {
        x: p.x + fwd.x * 1.5,
        y: p.y + CAMERA.cockpitHeight,
        z: p.z + fwd.z * 1.5,
      };
      this.camPos = pos;
    } else {
      const desired = {
        x: p.x - fwd.x * CAMERA.chaseDistance,
        y: p.y - fwd.y * CAMERA.chaseDistance + CAMERA.chaseHeight,
        z: p.z - fwd.z * CAMERA.chaseDistance,
      };
      if (!this.camPos || game.snapCamera) {
        this.camPos = { ...desired };
      } else {
        const k = 1 - Math.exp(-CAMERA.smoothing * Math.max(dt, 0.001));
        this.camPos.x = lerp(this.camPos.x, desired.x, k);
        this.camPos.y = lerp(this.camPos.y, desired.y, k);
        this.camPos.z = lerp(this.camPos.z, desired.z, k);
      }
      pos = this.camPos;
      // Never let the chase camera dip under the terrain or the sea.
      const floor = Math.max(terrainHeight(pos.x, pos.z), 0) + 4;
      if (pos.y < floor) pos.y = floor;
    }

    const look = game.view === 'cockpit'
      ? { x: pos.x + fwd.x * 200, y: pos.y + fwd.y * 200, z: pos.z + fwd.z * 200 }
      : {
          x: p.x + fwd.x * CAMERA.lookAhead,
          y: p.y + fwd.y * CAMERA.lookAhead * 0.55 - 4,
          z: p.z + fwd.z * CAMERA.lookAhead,
        };
    const camFwd = normalise({ x: look.x - pos.x, y: look.y - pos.y, z: look.z - pos.z });
    // Roll the camera a fraction of the plane's bank for feel without nausea.
    const roll = p.roll * (game.view === 'cockpit' ? 0.85 : CAMERA.rollFollow);
    const worldUp = { x: Math.sin(roll), y: Math.cos(roll), z: 0 };
    // Rotate worldUp around the view axis approximately via basis mixing:
    let right = normalise(cross(camFwd, { x: 0, y: 1, z: 0 }));
    let up = cross(right, camFwd);
    const cr = Math.cos(roll);
    const sr = Math.sin(roll);
    const rolledRight = {
      x: right.x * cr + up.x * sr,
      y: right.y * cr + up.y * sr,
      z: right.z * cr + up.z * sr,
    };
    const rolledUp = {
      x: up.x * cr - right.x * sr,
      y: up.y * cr - right.y * sr,
      z: up.z * cr - right.z * sr,
    };
    right = rolledRight;
    up = rolledUp;
    void worldUp;

    const boostKick = game.plane.boosting ? CAMERA.fovKickBoost : 0;
    this.cam = {
      pos,
      fwd: camFwd,
      right,
      up,
      focal: VIEW.focal + boostKick,
      cx: this.w / 2,
      cy: this.h / 2,
    };
  }

  /** Project a world point; null when behind the near plane. */
  project(p) {
    const cam = this.cam;
    const dx = p.x - cam.pos.x;
    const dy = p.y - cam.pos.y;
    const dz = p.z - cam.pos.z;
    const depth = dx * cam.fwd.x + dy * cam.fwd.y + dz * cam.fwd.z;
    if (depth < VIEW.near) return null;
    const x = dx * cam.right.x + dy * cam.right.y + dz * cam.right.z;
    const y = dx * cam.up.x + dy * cam.up.y + dz * cam.up.z;
    return {
      x: cam.cx + (x / depth) * cam.focal,
      y: cam.cy - (y / depth) * cam.focal,
      depth,
      scale: cam.focal / depth,
    };
  }

  /** Screen position of a direction (for sun, compass targets), depth-free. */
  projectDirection(dir) {
    const cam = this.cam;
    const depth = dir.x * cam.fwd.x + dir.y * cam.fwd.y + dir.z * cam.fwd.z;
    if (depth < 0.08) return null;
    const x = dir.x * cam.right.x + dir.y * cam.right.y + dir.z * cam.right.z;
    const y = dir.x * cam.up.x + dir.y * cam.up.y + dir.z * cam.up.z;
    return {
      x: cam.cx + (x / depth) * cam.focal,
      y: cam.cy - (y / depth) * cam.focal,
    };
  }

  // ---------------------------------------------------------------- draw

  draw(game, dt) {
    this.frame++;
    this.updateCamera(game, dt);
    const ctx = this.ctx;
    this.drawSky(game);
    this.drawTerrain(game);
    this.drawPlaneShadow(game);
    this.drawRunway(game);
    this.drawBuildings(game);
    this.drawWaterSparkle(game);
    this.drawTrees(game);
    this.drawRings(game);
    this.drawClouds(game);
    this.drawBirds(game);
    this.drawParticles(game);
    if (game.view === 'cockpit') {
      this.drawCockpit(game);
    } else {
      this.drawPlane(game);
    }
    this.drawVignette(game);
    void ctx;
  }

  drawSky(game) {
    const ctx = this.ctx;
    const grad = ctx.createLinearGradient(0, 0, 0, this.h);
    grad.addColorStop(0, COLORS.skyTop);
    grad.addColorStop(0.42, COLORS.skyMid);
    grad.addColorStop(0.68, '#cfe3d8');
    grad.addColorStop(0.8, COLORS.skyHorizon);
    grad.addColorStop(1, '#f7c98b');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.w, this.h);

    // Sun: a warm disc with a halo, low over the north-west sea.
    const sun = this.projectDirection(SUN_DIR);
    if (sun) {
      const halo = ctx.createRadialGradient(sun.x, sun.y, 8, sun.x, sun.y, 260);
      halo.addColorStop(0, 'rgba(255, 236, 180, 0.95)');
      halo.addColorStop(0.25, COLORS.sunGlow);
      halo.addColorStop(1, 'rgba(255, 190, 92, 0)');
      ctx.fillStyle = halo;
      ctx.fillRect(sun.x - 260, sun.y - 260, 520, 520);
      ctx.beginPath();
      ctx.arc(sun.x, sun.y, 34, 0, Math.PI * 2);
      ctx.fillStyle = COLORS.sunCore;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(sun.x, sun.y, 34, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 205, 110, 0.8)';
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // High cirrus streaks, fixed to the sky so they parallax slowly.
    ctx.save();
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = '#ffffff';
    const drift = (game.time * 1.6) % 900;
    for (let i = 0; i < 7; i++) {
      const y = 42 + i * 34 + Math.sin(i * 2.3) * 9;
      const x = ((i * 263 + drift * (0.4 + i * 0.07)) % (this.w + 420)) - 210;
      ctx.beginPath();
      ctx.ellipse(x, y, 190 + (i % 3) * 70, 7 + (i % 2) * 4, -0.03, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Sea base under everything, so gaps at the mesh edge read as water.
    const horizon = this.projectDirection({ x: 0, y: 0.004, z: -1 });
    const seaTop = horizon ? clamp(horizon.y, 0, this.h) : this.h * 0.55;
    const sea = ctx.createLinearGradient(0, seaTop, 0, this.h);
    sea.addColorStop(0, '#7fb6ad');
    sea.addColorStop(0.25, COLORS.seaShallow);
    sea.addColorStop(1, COLORS.seaDeep);
    ctx.fillStyle = sea;
    ctx.fillRect(0, seaTop, this.w, this.h - seaTop);
  }

  terrainColor(h, slope, x, z) {
    let color;
    if (h < -14) color = mixColor(COLORS.seaDeep, '#0f5574', clamp((-h - 14) / 26, 0, 1));
    else if (h < 0.4) color = mixColor('#1d7f96', '#3aa79b', clamp((h + 14) / 14.4, 0, 1));
    else if (h < 1.7) color = mixColor('#e6d29c', '#d9c184', hash2(Math.round(x / 60), Math.round(z / 60)) * 0.6);
    else if (h < 26) color = mixColor('#57a85a', '#7cc46a', hash2(Math.round(x / 64), Math.round(z / 64)) * 0.8);
    else if (h < 95) color = mixColor(COLORS.grassHigh, '#1c5c36', clamp((h - 26) / 69, 0, 1) * 0.7 + hash2(Math.round(x / 64), Math.round(z / 64)) * 0.3);
    else if (h < 165) color = mixColor(COLORS.jungle, '#57684a', clamp((h - 95) / 70, 0, 1));
    else color = mixColor(COLORS.volcano, '#6b5a4c', clamp((h - 165) / 120, 0, 1));
    if (slope > 0.55 && h > 6) {
      color = mixColor('#8a7a66', COLORS.rock, clamp(slope - 0.55, 0, 1));
    }
    // Warm lava tint right at a volcano crater rim.
    for (const summit of this.summits) {
      const d = Math.hypot(x - summit.x, z - summit.z);
      if (d < 95 && h > summit.height * 0.62) {
        color = mixColor('#5a4638', COLORS.lava, clamp(1 - d / 95, 0, 1) * 0.55);
      }
    }
    return color;
  }

  drawTerrain(game) {
    const ctx = this.ctx;
    const step = WORLD.terrainStep;
    const extent = WORLD.terrainExtent;
    const cam = this.cam.pos;
    const originX = Math.floor((cam.x - extent / 2) / step) * step;
    const originZ = Math.floor((cam.z - extent / 2) / step) * step;
    const n = Math.ceil(extent / step);

    // Sample and project the vertex grid once, then paint cells far to near.
    const verts = new Array((n + 1) * (n + 1));
    for (let iz = 0; iz <= n; iz++) {
      for (let ix = 0; ix <= n; ix++) {
        const x = originX + ix * step;
        const z = originZ + iz * step;
        const h = terrainHeight(x, z);
        const y = Math.max(h, 0);
        verts[iz * (n + 1) + ix] = { x, z, h, screen: this.project({ x, y, z }) };
      }
    }

    const cells = [];
    for (let iz = 0; iz < n; iz++) {
      for (let ix = 0; ix < n; ix++) {
        const a = verts[iz * (n + 1) + ix];
        const b = verts[iz * (n + 1) + ix + 1];
        const c = verts[(iz + 1) * (n + 1) + ix + 1];
        const d = verts[(iz + 1) * (n + 1) + ix];
        if (!a.screen || !b.screen || !c.screen || !d.screen) continue;
        const depth = (a.screen.depth + b.screen.depth + c.screen.depth + d.screen.depth) / 4;
        if (depth > VIEW.far) continue;
        // Cheap off-screen cull.
        const minX = Math.min(a.screen.x, b.screen.x, c.screen.x, d.screen.x);
        const maxX = Math.max(a.screen.x, b.screen.x, c.screen.x, d.screen.x);
        const minY = Math.min(a.screen.y, b.screen.y, c.screen.y, d.screen.y);
        const maxY = Math.max(a.screen.y, b.screen.y, c.screen.y, d.screen.y);
        if (maxX < -40 || minX > this.w + 40 || maxY < -40 || minY > this.h + 40) continue;
        cells.push({ a, b, c, d, depth });
      }
    }
    cells.sort((p, q) => q.depth - p.depth);

    for (const cell of cells) {
      const { a, b, c, d, depth } = cell;
      const hAvg = (a.h + b.h + c.h + d.h) / 4;
      const slope = Math.max(
        Math.abs(a.h - c.h), Math.abs(b.h - d.h),
      ) / (step * 1.414);
      const cx = (a.x + c.x) / 2;
      const cz = (a.z + c.z) / 2;
      let fill = this.terrainColor(hAvg, slope, cx, cz);
      // Sun shading: slopes facing the sun (north-west) read brighter.
      const shade = clamp(0.88 + (a.h - c.h) / step * 0.16 + (b.h - d.h) / step * 0.05, 0.72, 1.14);
      if (shade !== 1) {
        const m = /rgb\((\d+),(\d+),(\d+)\)/.exec(fill);
        if (m) {
          fill = `rgb(${Math.min(255, Math.round(m[1] * shade))},${Math.min(255, Math.round(m[2] * shade))},${Math.min(255, Math.round(m[3] * shade))})`;
        }
      }
      ctx.beginPath();
      ctx.moveTo(a.screen.x, a.screen.y);
      ctx.lineTo(b.screen.x, b.screen.y);
      ctx.lineTo(c.screen.x, c.screen.y);
      ctx.lineTo(d.screen.x, d.screen.y);
      ctx.closePath();
      ctx.fillStyle = fogged(fill, depth);
      ctx.fill();
      // A hairline stroke in the same colour hides mesh seams.
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    void game;
  }

  drawWaterSparkle(game) {
    const ctx = this.ctx;
    const cam = this.cam.pos;
    const step = 120;
    const originX = Math.floor((cam.x - 1900) / step) * step;
    const originZ = Math.floor((cam.z - 1900) / step) * step;
    ctx.save();
    ctx.lineCap = 'round';
    for (let iz = 0; iz < 32; iz++) {
      for (let ix = 0; ix < 32; ix++) {
        const gx = originX + ix * step;
        const gz = originZ + iz * step;
        const jx = hash2(gx, gz) * step;
        const jz = hash2(gz, gx) * step;
        const x = gx + jx;
        const z = gz + jz;
        if (terrainHeight(x, z) > 0.4) continue;
        const twinkle = 0.5 + 0.5 * Math.sin(game.time * 2.4 + hash2(gx, gz + 7) * 40);
        if (twinkle < 0.62) continue;
        const s = this.project({ x, y: 0.6, z });
        if (!s || s.depth > 2600) continue;
        const len = clamp(26 * s.scale, 2, 30);
        ctx.globalAlpha = clamp((twinkle - 0.62) * 1.5, 0, 0.5) * clamp(1 - s.depth / 2600, 0, 1);
        ctx.strokeStyle = '#dff7ef';
        ctx.lineWidth = clamp(1.6 * s.scale, 0.6, 2.4);
        ctx.beginPath();
        ctx.moveTo(s.x - len / 2, s.y);
        ctx.lineTo(s.x + len / 2, s.y - len * 0.08);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // ------------------------------------------------------- runway & town

  runwayPoint(along, across) {
    // along: -length/2 (south threshold) .. +length/2; across: metres east.
    return {
      x: RUNWAY.x + across,
      y: RUNWAY.elevation + 0.35,
      z: RUNWAY.z - along,
    };
  }

  quad(points, fill, stroke = null, lineWidth = 1) {
    const ctx = this.ctx;
    const projected = points.map((p) => this.project(p));
    if (projected.some((p) => !p)) return null;
    ctx.beginPath();
    ctx.moveTo(projected[0].x, projected[0].y);
    for (let i = 1; i < projected.length; i++) ctx.lineTo(projected[i].x, projected[i].y);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    }
    return projected;
  }

  drawRunway(game) {
    const ctx = this.ctx;
    const L = RUNWAY.length / 2;
    const W = RUNWAY.width / 2;
    const centre = this.project({ x: RUNWAY.x, y: RUNWAY.elevation, z: RUNWAY.z });
    if (!centre || centre.depth > 4200) return;

    // Apron of pale concrete, then the asphalt strip itself.
    this.quad([
      this.runwayPoint(-L - 26, -W - 18), this.runwayPoint(-L - 26, W + 18),
      this.runwayPoint(L + 26, W + 18), this.runwayPoint(L + 26, -W - 18),
    ], fogged('rgb(168,164,150)', centre.depth));
    this.quad([
      this.runwayPoint(-L, -W), this.runwayPoint(-L, W),
      this.runwayPoint(L, W), this.runwayPoint(L, -W),
    ], fogged('rgb(60,65,72)', centre.depth));

    // Threshold piano keys at both ends.
    for (const end of [-1, 1]) {
      for (let i = 0; i < 6; i++) {
        const across = -W + 5 + i * ((RUNWAY.width - 10) / 5);
        const a0 = end * (L - 34);
        const a1 = end * (L - 6);
        this.quad([
          this.runwayPoint(a0, across - 2.2), this.runwayPoint(a0, across + 2.2),
          this.runwayPoint(a1, across + 2.2), this.runwayPoint(a1, across - 2.2),
        ], 'rgba(244,246,248,0.92)');
      }
    }
    // Centreline dashes.
    for (let along = -L + 52; along < L - 52; along += 56) {
      this.quad([
        this.runwayPoint(along, -1.1), this.runwayPoint(along, 1.1),
        this.runwayPoint(along + 30, 1.1), this.runwayPoint(along + 30, -1.1),
      ], 'rgba(244,246,248,0.9)');
    }
    // Edge lines.
    for (const side of [-1, 1]) {
      this.quad([
        this.runwayPoint(-L, side * (W - 1.6)), this.runwayPoint(-L, side * (W - 0.4)),
        this.runwayPoint(L, side * (W - 0.4)), this.runwayPoint(L, side * (W - 1.6)),
      ], 'rgba(255,209,102,0.95)');
    }

    // Runway number at the southern threshold, lying on the asphalt.
    const numPos = this.project(this.runwayPoint(-L + 78, 0));
    const farPos = this.project(this.runwayPoint(-L + 150, 0));
    if (numPos && farPos && numPos.depth < 1600) {
      const angle = Math.atan2(farPos.y - numPos.y, farPos.x - numPos.x) + Math.PI / 2;
      ctx.save();
      ctx.translate(numPos.x, numPos.y);
      ctx.rotate(angle);
      ctx.scale(1, 0.62);
      ctx.font = `700 ${clamp(44 * numPos.scale, 8, 72)}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(244,246,248,0.92)';
      ctx.fillText('36', 0, 0);
      ctx.restore();
    }

    // Edge lights, blinking in sequence toward the threshold.
    for (let i = 0; i <= 14; i++) {
      const along = -L + (i / 14) * RUNWAY.length;
      for (const side of [-1, 1]) {
        const s = this.project(this.runwayPoint(along, side * (W + 4)));
        if (!s) continue;
        const phase = (game.time * 1.4 + i * 0.12) % 1;
        const glow = phase < 0.25 ? 1 : 0.35;
        ctx.beginPath();
        ctx.arc(s.x, s.y, clamp(2.6 * s.scale, 1, 5), 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 196, 64, ${glow})`;
        ctx.fill();
      }
    }
    // PAPI glidepath lights beside the threshold: two red, two white = on slope.
    for (let i = 0; i < 4; i++) {
      const s = this.project(this.runwayPoint(-L + 120, -W - 16 - i * 7));
      if (!s) continue;
      ctx.beginPath();
      ctx.arc(s.x, s.y, clamp(3 * s.scale, 1.2, 6), 0, Math.PI * 2);
      ctx.fillStyle = i < 2 ? '#ff5040' : '#ffffff';
      ctx.fill();
      ctx.strokeStyle = 'rgba(20,30,40,0.6)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Windsock: an orange cone swinging with the same wind that pushes you.
    const sockBase = { x: RUNWAY.x + W + 34, y: RUNWAY.elevation, z: RUNWAY.z + L - 90 };
    const poleTop = this.project({ ...sockBase, y: sockBase.y + 13 });
    const poleFoot = this.project(sockBase);
    if (poleTop && poleFoot) {
      ctx.strokeStyle = '#e8edf0';
      ctx.lineWidth = clamp(1.4 * poleTop.scale, 0.7, 3);
      ctx.beginPath();
      ctx.moveTo(poleFoot.x, poleFoot.y);
      ctx.lineTo(poleTop.x, poleTop.y);
      ctx.stroke();
      const windAngle = Math.sin(game.time * 0.7) * 0.5 + 0.9;
      const tip = this.project({
        x: sockBase.x + Math.sin(windAngle) * 11,
        y: sockBase.y + 12 - Math.abs(Math.sin(game.time * 2.1)) * 1.4,
        z: sockBase.z - Math.cos(windAngle) * 11,
      });
      if (tip) {
        ctx.strokeStyle = '#ff7a33';
        ctx.lineWidth = clamp(4.4 * poleTop.scale, 1.4, 8);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(poleTop.x, poleTop.y);
        ctx.lineTo(tip.x, tip.y);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = clamp(2.2 * poleTop.scale, 0.8, 4);
        ctx.beginPath();
        ctx.moveTo(lerp(poleTop.x, tip.x, 0.45), lerp(poleTop.y, tip.y, 0.45));
        ctx.lineTo(lerp(poleTop.x, tip.x, 0.72), lerp(poleTop.y, tip.y, 0.72));
        ctx.stroke();
      }
    }
  }

  drawBox(x, z, w, d, h, wallColor, roofColor) {
    const base = terrainHeight(x, z);
    const y0 = base - 1;
    const y1 = base + h;
    const corners = [
      { x: x - w / 2, z: z - d / 2 }, { x: x + w / 2, z: z - d / 2 },
      { x: x + w / 2, z: z + d / 2 }, { x: x - w / 2, z: z + d / 2 },
    ];
    const depthOf = (p) => Math.hypot(p.x - this.cam.pos.x, p.z - this.cam.pos.z);
    // Two visible walls (south and east/west depending on viewpoint) + roof.
    const walls = [
      [3, 2], [2, 1], [1, 0], [0, 3],
    ].sort((a, b) => {
      const da = (depthOf(corners[a[0]]) + depthOf(corners[a[1]])) / 2;
      const db = (depthOf(corners[b[0]]) + depthOf(corners[b[1]])) / 2;
      return db - da;
    });
    for (const [i, j] of walls.slice(0, 2)) {
      this.quad([
        { x: corners[i].x, y: y0, z: corners[i].z },
        { x: corners[j].x, y: y0, z: corners[j].z },
        { x: corners[j].x, y: y1, z: corners[j].z },
        { x: corners[i].x, y: y1, z: corners[i].z },
      ], wallColor);
    }
    this.quad(corners.map((c) => ({ x: c.x, y: y1, z: c.z })), roofColor);
  }

  drawBuildings(game) {
    const centre = this.project({ x: RUNWAY.x, y: RUNWAY.elevation, z: RUNWAY.z });
    if (!centre || centre.depth > 3400) return;
    // A tiny airfield: hangar, tower, clubhouse and fuel drums.
    this.drawBox(RUNWAY.x + 120, RUNWAY.z + 60, 64, 44, 17, 'rgb(214,220,224)', 'rgb(178,52,52)');
    this.drawBox(RUNWAY.x + 118, RUNWAY.z - 70, 30, 30, 12, 'rgb(240,236,224)', 'rgb(84,110,124)');
    this.drawBox(RUNWAY.x - 118, RUNWAY.z + 130, 16, 16, 34, 'rgb(226,232,236)', 'rgb(38,49,61)');
    this.drawBox(RUNWAY.x - 118, RUNWAY.z + 130, 24, 24, 7, 'rgb(70,150,180)', 'rgb(38,49,61)');
    // The tower cab sits on top of its shaft; nudge by drawing a glass band.
    const cab = this.project({
      x: RUNWAY.x - 118,
      y: terrainHeight(RUNWAY.x - 118, RUNWAY.z + 130) + 38,
      z: RUNWAY.z + 130,
    });
    if (cab) {
      const ctx = this.ctx;
      const r = clamp(9 * cab.scale, 2, 26);
      ctx.fillStyle = 'rgba(120, 210, 240, 0.85)';
      ctx.fillRect(cab.x - r, cab.y - r * 0.55, r * 2, r * 1.1);
      ctx.strokeStyle = 'rgba(20,34,46,0.7)';
      ctx.lineWidth = 1;
      ctx.strokeRect(cab.x - r, cab.y - r * 0.55, r * 2, r * 1.1);
      // Beacon on the tower roof.
      if ((game.time % 1.6) < 0.18) {
        ctx.beginPath();
        ctx.arc(cab.x, cab.y - r * 0.9, clamp(3.4 * cab.scale, 1.4, 7), 0, Math.PI * 2);
        ctx.fillStyle = '#7be495';
        ctx.fill();
      }
    }
  }

  // ------------------------------------------------------------- scenery

  drawTrees(game) {
    const ctx = this.ctx;
    const cam = this.cam.pos;
    const visible = [];
    for (const tree of game.trees) {
      const dx = tree.x - cam.x;
      const dz = tree.z - cam.z;
      const distSq = dx * dx + dz * dz;
      if (distSq > WORLD.treeDrawDistance * WORLD.treeDrawDistance) continue;
      const s = this.project({ x: tree.x, y: tree.y, z: tree.z });
      if (!s) continue;
      if (s.x < -70 || s.x > this.w + 70 || s.y < -90 || s.y > this.h + 40) continue;
      visible.push({ tree, s });
    }
    visible.sort((a, b) => b.s.depth - a.s.depth);

    for (const { tree, s } of visible) {
      const unit = s.scale * tree.scale;
      if (unit < 0.16) continue;
      const sway = Math.sin(game.time * 1.3 + tree.x * 0.05 + tree.z * 0.03) * unit * 0.7;
      if (tree.palm) {
        const trunkH = 13 * unit;
        const topX = s.x + tree.lean * trunkH + sway;
        const topY = s.y - trunkH;
        ctx.strokeStyle = '#7a5c3e';
        ctx.lineWidth = clamp(1.15 * unit, 0.7, 4.5);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.quadraticCurveTo(s.x + tree.lean * trunkH * 0.4, s.y - trunkH * 0.62, topX, topY);
        ctx.stroke();
        // Fronds: seven arcs drooping from the crown.
        ctx.strokeStyle = mixColor('#2e9e57', '#57c46a', tree.tint);
        ctx.lineWidth = clamp(1.5 * unit, 0.7, 5);
        for (let i = 0; i < 7; i++) {
          const a = (i / 7) * Math.PI * 2 + tree.tint * 2;
          const len = (7.5 + (i % 3)) * unit;
          const ex = topX + Math.cos(a) * len;
          const ey = topY + Math.sin(a) * len * 0.32 + len * 0.34;
          ctx.beginPath();
          ctx.moveTo(topX, topY);
          ctx.quadraticCurveTo(
            topX + Math.cos(a) * len * 0.6,
            topY - len * 0.3 + Math.sin(a) * len * 0.18,
            ex, ey,
          );
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(topX, topY + unit * 0.8, clamp(1.5 * unit, 0.6, 4), 0, Math.PI * 2);
        ctx.fillStyle = '#6b4f2a';
        ctx.fill();
      } else {
        const trunkH = 6.5 * unit;
        ctx.strokeStyle = '#5d4630';
        ctx.lineWidth = clamp(1.3 * unit, 0.7, 5);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.x + sway * 0.4, s.y - trunkH);
        ctx.stroke();
        const canopy = mixColor('#1f6b3e', '#3f9e57', tree.tint);
        const cy = s.y - trunkH - 4.6 * unit;
        ctx.fillStyle = canopy;
        for (const [ox, oy, r] of [[-3.6, 1.4, 4.6], [3.6, 1.2, 4.4], [0, -1.8, 5.6]]) {
          ctx.beginPath();
          ctx.arc(s.x + ox * unit + sway, cy + oy * unit, Math.max(1.2, r * unit), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = 'rgba(255, 230, 170, 0.18)';
        ctx.beginPath();
        ctx.arc(s.x - 1.6 * unit + sway, cy - 3 * unit, Math.max(1, 3.4 * unit), 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  drawClouds(game) {
    const ctx = this.ctx;
    const drawn = [];
    for (const cloud of game.clouds) {
      const x = ((cloud.x + game.time * cloud.drift + 3200) % 6400) - 3200;
      const s = this.project({ x, y: cloud.y, z: cloud.z });
      if (!s || s.depth > 5200) continue;
      drawn.push({ cloud, s });
    }
    drawn.sort((a, b) => b.s.depth - a.s.depth);
    for (const { cloud, s } of drawn) {
      const unit = s.scale * cloud.scale;
      if (unit < 0.05) continue;
      ctx.save();
      for (const puff of cloud.puffs) {
        const px = s.x + puff.dx * unit;
        const py = s.y + puff.dy * unit;
        const r = puff.r * unit;
        const grad = ctx.createRadialGradient(px, py - r * 0.35, r * 0.15, px, py, r);
        grad.addColorStop(0, 'rgba(255, 252, 246, 0.92)');
        grad.addColorStop(0.7, 'rgba(252, 238, 222, 0.72)');
        grad.addColorStop(1, 'rgba(250, 226, 205, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(px, py, r * 1.35, r * 0.72, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      // Warm under-shadow so clouds sit in the sunset instead of on it.
      ctx.globalAlpha = 0.13;
      ctx.fillStyle = '#c97e5a';
      ctx.beginPath();
      ctx.ellipse(s.x, s.y + 20 * unit, 120 * unit, 17 * unit, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  drawBirds(game) {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = 'rgba(28, 44, 58, 0.85)';
    ctx.lineCap = 'round';
    for (const flock of game.birds) {
      for (let i = 0; i < flock.count; i++) {
        const a = flock.phase + game.time * flock.speed + i * 0.34;
        const r = flock.radius * (0.72 + (i % 3) * 0.22);
        const pos = {
          x: flock.cx + Math.cos(a) * r,
          y: flock.cy + Math.sin(game.time * 0.9 + i) * 5,
          z: flock.cz + Math.sin(a) * r,
        };
        const s = this.project(pos);
        if (!s || s.depth > 1500) continue;
        const wing = clamp(3.4 * s.scale, 1.6, 13);
        const flap = Math.sin(game.time * 9 + i * 1.7) * wing * 0.55;
        ctx.lineWidth = clamp(1.15 * s.scale, 0.7, 2.6);
        ctx.beginPath();
        ctx.moveTo(s.x - wing, s.y - flap);
        ctx.quadraticCurveTo(s.x - wing * 0.35, s.y + wing * 0.22, s.x, s.y);
        ctx.quadraticCurveTo(s.x + wing * 0.35, s.y + wing * 0.22, s.x + wing, s.y - flap);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------- rings

  ringBasis(ring) {
    const up = Math.abs(ring.dir.y) > 0.92 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
    const u = normalise(cross(up, ring.dir));
    const v = cross(ring.dir, u);
    return { u, v };
  }

  drawRings(game) {
    const ctx = this.ctx;
    const ordered = [...game.rings]
      .map((ring) => ({ ring, s: this.project(ring) }))
      .filter((entry) => entry.s)
      .sort((a, b) => b.s.depth - a.s.depth);

    for (const { ring, s } of ordered) {
      const { u, v } = this.ringBasis(ring);
      const active = ring.state === 'active';
      const done = ring.state === 'done';
      const missed = ring.state === 'missed';
      const pulse = active ? 1 + Math.sin(game.time * 3.4 + ring.pulse) * 0.035 : 1;
      const radius = ring.radius * pulse;

      // A soft pillar of light under the active ring: visible across the bay.
      if (active) {
        const groundY = Math.max(terrainHeight(ring.x, ring.z), 0);
        const top = this.project({ x: ring.x, y: ring.y + radius, z: ring.z });
        const bottom = this.project({ x: ring.x, y: groundY, z: ring.z });
        if (top && bottom) {
          const width = clamp(radius * 0.55 * s.scale, 3, 90);
          const grad = ctx.createLinearGradient(0, top.y, 0, bottom.y);
          grad.addColorStop(0, 'rgba(255, 205, 80, 0.20)');
          grad.addColorStop(1, 'rgba(255, 205, 80, 0.02)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.moveTo(top.x - width, top.y);
          ctx.lineTo(top.x + width, top.y);
          ctx.lineTo(bottom.x + width * 1.7, bottom.y);
          ctx.lineTo(bottom.x - width * 1.7, bottom.y);
          ctx.closePath();
          ctx.fill();
        }
      }

      const points = [];
      const segments = 44;
      for (let i = 0; i <= segments; i++) {
        const a = (i / segments) * Math.PI * 2;
        const p = {
          x: ring.x + (u.x * Math.cos(a) + v.x * Math.sin(a)) * radius,
          y: ring.y + (u.y * Math.cos(a) + v.y * Math.sin(a)) * radius,
          z: ring.z + (u.z * Math.cos(a) + v.z * Math.sin(a)) * radius,
        };
        points.push(this.project(p));
      }
      if (points.some((p) => !p)) continue;

      const tube = clamp(2.1 * s.scale, 1.6, 15);
      const trace = () => {
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
        ctx.closePath();
      };

      ctx.save();
      ctx.lineJoin = 'round';
      if (active) {
        ctx.shadowColor = 'rgba(255, 190, 50, 0.95)';
        ctx.shadowBlur = clamp(22 * s.scale, 6, 42);
      }
      trace();
      ctx.strokeStyle = done
        ? COLORS.ringDone
        : missed
          ? 'rgba(255, 110, 90, 0.5)'
          : active
            ? COLORS.ringGold
            : 'rgba(255, 214, 120, 0.72)';
      ctx.lineWidth = tube;
      ctx.stroke();
      ctx.shadowBlur = 0;
      // Hot inner highlight, offset toward the sun side of the tube.
      trace();
      ctx.strokeStyle = active ? COLORS.ringGoldHot : 'rgba(255,255,255,0.35)';
      ctx.lineWidth = Math.max(1, tube * 0.38);
      ctx.stroke();

      // Chaser lights around the active ring, marching in flight direction.
      if (active || done) {
        for (let i = 0; i < 12; i++) {
          const a = (i / 12) * Math.PI * 2 - game.time * 1.7;
          const p = this.project({
            x: ring.x + (u.x * Math.cos(a) + v.x * Math.sin(a)) * radius,
            y: ring.y + (u.y * Math.cos(a) + v.y * Math.sin(a)) * radius,
            z: ring.z + (u.z * Math.cos(a) + v.z * Math.sin(a)) * radius,
          });
          if (!p) continue;
          ctx.beginPath();
          ctx.arc(p.x, p.y, clamp(1.7 * s.scale, 1.1, 6), 0, Math.PI * 2);
          ctx.fillStyle = done ? '#a9f2c0' : '#fff6d8';
          ctx.fill();
        }
      }

      // Number badge at the top of the ring.
      const topPoint = points[Math.floor(segments * 0.25)];
      if (s.depth < 1500 && topPoint) {
        const badgeR = clamp(6.4 * s.scale, 7, 26);
        ctx.beginPath();
        ctx.arc(topPoint.x, topPoint.y, badgeR, 0, Math.PI * 2);
        ctx.fillStyle = active ? '#b97a08' : 'rgba(70, 80, 90, 0.85)';
        ctx.fill();
        ctx.strokeStyle = '#ffe9a3';
        ctx.lineWidth = Math.max(1, badgeR * 0.12);
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = `800 ${badgeR * 1.15}px "Segoe UI", system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(ring.index + 1), topPoint.x, topPoint.y + 1);
      }
      ctx.restore();
    }
  }

  // ------------------------------------------------------------- particles

  drawParticles(game) {
    const ctx = this.ctx;
    const ordered = [...game.particles]
      .map((particle) => ({ particle, s: this.project(particle) }))
      .filter((entry) => entry.s)
      .sort((a, b) => b.s.depth - a.s.depth);
    ctx.save();
    for (const { particle, s } of ordered) {
      const lifeT = clamp(particle.life / particle.maxLife, 0, 1);
      const r = Math.max(0.7, particle.size * s.scale * (particle.grow ? (1.7 - lifeT) : 1));
      ctx.globalAlpha = particle.alpha * (particle.fade === 'inout'
        ? Math.sin(lifeT * Math.PI)
        : lifeT);
      ctx.fillStyle = particle.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawPlaneShadow(game) {
    if (game.view === 'cockpit') return;
    const p = game.plane;
    const groundY = Math.max(terrainHeight(p.x, p.z), 0);
    const altitude = p.y - groundY;
    if (altitude > 420) return;
    // Sun from the north-west throws the shadow south-east of the plane.
    const offset = altitude * 0.42;
    const s = this.project({
      x: p.x + offset * 0.55,
      y: groundY + 0.8,
      z: p.z + offset * 0.84,
    });
    if (!s) return;
    const ctx = this.ctx;
    const rx = clamp(15 * s.scale, 6, 150);
    const alpha = clamp(0.34 - altitude / 1400, 0.05, 0.34);
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(-p.heading * 0.7);
    ctx.fillStyle = `rgba(8, 34, 46, ${alpha})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, rx * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(0, rx * 0.1, rx * 0.18, rx * 0.52, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ----------------------------------------------------------------- plane

  drawPlane(game) {
    const ctx = this.ctx;
    const p = game.plane;
    const centre = this.project(p);
    if (!centre) return;
    // The chase camera keeps the plane near centre; pin it slightly low so
    // the horizon and the next ring stay in frame above it.
    const cx = clamp(centre.x, this.w * 0.3, this.w * 0.7);
    const cy = clamp(centre.y + 74 - p.pitch * 120, this.h * 0.42, this.h * 0.82);
    const span = 392; // wingspan in pixels at chase distance
    const u = span / 2;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(p.roll * 0.92);
    // Pitch foreshortening: nose-up shows more belly, nose-down more back.
    const squash = 1 - Math.abs(p.pitch) * 0.24;
    ctx.scale(1, squash);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const red = COLORS.planeRed;
    const white = COLORS.planeWhite;
    const dark = COLORS.planeDark;

    // ---- tailplane (closest to camera, drawn first)
    ctx.beginPath();
    ctx.moveTo(-u * 0.34, u * 0.34);
    ctx.lineTo(-u * 0.4, u * 0.22);
    ctx.lineTo(u * 0.4, u * 0.22);
    ctx.lineTo(u * 0.34, u * 0.34);
    ctx.lineTo(u * 0.12, u * 0.4);
    ctx.lineTo(-u * 0.12, u * 0.4);
    ctx.closePath();
    ctx.fillStyle = red;
    ctx.fill();
    ctx.strokeStyle = 'rgba(90, 10, 20, 0.55)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = white;
    ctx.fillRect(-u * 0.4, u * 0.265, u * 0.8, u * 0.045);

    // ---- main wing, slight dihedral and sweep, red tips
    const wingY = -u * 0.02;
    const tipY = wingY - u * 0.13;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(side * u * 0.1, wingY + u * 0.16);
      ctx.lineTo(side * u * 0.98, tipY + u * 0.1);
      ctx.quadraticCurveTo(side * u * 1.02, tipY + u * 0.02, side * u * 0.94, tipY - u * 0.05);
      ctx.lineTo(side * u * 0.12, wingY - u * 0.17);
      ctx.closePath();
      const wingGrad = ctx.createLinearGradient(0, tipY - u * 0.1, 0, wingY + u * 0.2);
      wingGrad.addColorStop(0, '#ffffff');
      wingGrad.addColorStop(0.55, white);
      wingGrad.addColorStop(1, '#ddd5c4');
      ctx.fillStyle = wingGrad;
      ctx.fill();
      ctx.strokeStyle = 'rgba(70, 60, 50, 0.5)';
      ctx.lineWidth = 2;
      ctx.stroke();
      // Red tip cap.
      ctx.beginPath();
      ctx.moveTo(side * u * 0.76, lerp(wingY + u * 0.16, tipY + u * 0.1, 0.75));
      ctx.lineTo(side * u * 0.98, tipY + u * 0.1);
      ctx.quadraticCurveTo(side * u * 1.02, tipY + u * 0.02, side * u * 0.94, tipY - u * 0.05);
      ctx.lineTo(side * u * 0.76, lerp(wingY - u * 0.17, tipY - u * 0.05, 0.75));
      ctx.closePath();
      ctx.fillStyle = red;
      ctx.fill();
      // Aileron hinge line.
      ctx.beginPath();
      ctx.moveTo(side * u * 0.42, lerp(wingY + u * 0.13, tipY + u * 0.08, 0.38));
      ctx.lineTo(side * u * 0.9, tipY + u * 0.055);
      ctx.strokeStyle = 'rgba(90, 80, 70, 0.45)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    // Registration letters on the right wing.
    ctx.save();
    ctx.translate(u * 0.52, wingY - u * 0.045);
    ctx.rotate(-0.1);
    ctx.font = `800 ${u * 0.11}px "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(38, 49, 61, 0.78)';
    ctx.fillText('PK-NRR', 0, 0);
    ctx.restore();

    // ---- landing gear, tucked under the wing
    for (const side of [-1, 1]) {
      ctx.strokeStyle = dark;
      ctx.lineWidth = u * 0.035;
      ctx.beginPath();
      ctx.moveTo(side * u * 0.2, wingY + u * 0.12);
      ctx.lineTo(side * u * 0.26, wingY + u * 0.3);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(side * u * 0.26, wingY + u * 0.34, u * 0.045, u * 0.075, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#1c232c';
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(side * u * 0.26, wingY + u * 0.34, u * 0.02, u * 0.038, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#c8cfd6';
      ctx.fill();
    }

    // ---- fuselage: tapered body from tail to nose
    ctx.beginPath();
    ctx.moveTo(0, u * 0.46);
    ctx.quadraticCurveTo(u * 0.13, u * 0.3, u * 0.15, u * 0.05);
    ctx.quadraticCurveTo(u * 0.16, -u * 0.28, u * 0.1, -u * 0.52);
    ctx.quadraticCurveTo(u * 0.05, -u * 0.62, 0, -u * 0.62);
    ctx.quadraticCurveTo(-u * 0.05, -u * 0.62, -u * 0.1, -u * 0.52);
    ctx.quadraticCurveTo(-u * 0.16, -u * 0.28, -u * 0.15, u * 0.05);
    ctx.quadraticCurveTo(-u * 0.13, u * 0.3, 0, u * 0.46);
    ctx.closePath();
    const bodyGrad = ctx.createLinearGradient(-u * 0.16, 0, u * 0.16, 0);
    bodyGrad.addColorStop(0, '#e3dccb');
    bodyGrad.addColorStop(0.38, '#ffffff');
    bodyGrad.addColorStop(0.72, white);
    bodyGrad.addColorStop(1, '#cfc6b2');
    ctx.fillStyle = bodyGrad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(70, 60, 50, 0.55)';
    ctx.lineWidth = 2;
    ctx.stroke();
    // Red cheatline along the spine.
    ctx.beginPath();
    ctx.moveTo(0, u * 0.44);
    ctx.quadraticCurveTo(u * 0.045, u * 0.1, u * 0.04, -u * 0.3);
    ctx.lineTo(-u * 0.04, -u * 0.3);
    ctx.quadraticCurveTo(-u * 0.045, u * 0.1, 0, u * 0.44);
    ctx.closePath();
    ctx.fillStyle = red;
    ctx.fill();

    // ---- vertical fin with a white flash
    ctx.beginPath();
    ctx.moveTo(0, u * 0.1);
    ctx.quadraticCurveTo(u * 0.02, u * 0.34, u * 0.015, u * 0.5);
    ctx.lineTo(-u * 0.015, u * 0.5);
    ctx.quadraticCurveTo(-u * 0.02, u * 0.34, 0, u * 0.1);
    ctx.closePath();
    ctx.fillStyle = '#b01a30';
    ctx.fill();

    // ---- canopy bubble with pilot silhouette and sun glint
    ctx.beginPath();
    ctx.ellipse(0, -u * 0.16, u * 0.105, u * 0.21, 0, 0, Math.PI * 2);
    const canopyGrad = ctx.createLinearGradient(-u * 0.1, -u * 0.36, u * 0.1, u * 0.04);
    canopyGrad.addColorStop(0, '#bfe9ff');
    canopyGrad.addColorStop(0.45, '#3d7ea6');
    canopyGrad.addColorStop(1, '#17384e');
    ctx.fillStyle = canopyGrad;
    ctx.fill();
    ctx.strokeStyle = 'rgba(20, 40, 56, 0.8)';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    // Pilot: helmet and shoulders.
    ctx.beginPath();
    ctx.arc(0, -u * 0.1, u * 0.052, 0, Math.PI * 2);
    ctx.fillStyle = '#f2c14e';
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(0, u * 0.015, u * 0.075, u * 0.055, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#28455c';
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(-u * 0.04, -u * 0.27, u * 0.028, u * 0.085, 0.35, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.fill();
    // Canopy frame hoop.
    ctx.beginPath();
    ctx.ellipse(0, -u * 0.16, u * 0.105, u * 0.21, 0, Math.PI * 0.08, Math.PI * 0.92);
    ctx.strokeStyle = 'rgba(247, 243, 234, 0.9)';
    ctx.lineWidth = u * 0.018;
    ctx.stroke();

    // ---- engine cowling and exhaust stubs
    ctx.beginPath();
    ctx.ellipse(0, -u * 0.55, u * 0.105, u * 0.1, 0, 0, Math.PI * 2);
    ctx.fillStyle = red;
    ctx.fill();
    ctx.strokeStyle = 'rgba(90, 10, 20, 0.6)';
    ctx.lineWidth = 2;
    ctx.stroke();
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(side * u * 0.11, -u * 0.47, u * 0.02, u * 0.045, side * 0.4, 0, Math.PI * 2);
      ctx.fillStyle = '#3a3f45';
      ctx.fill();
    }

    // ---- propeller: blurred disc, two blades, spinner
    const propY = -u * 0.63;
    const propR = u * 0.34;
    const rpm = game.plane.engineOn ? 0.35 + p.throttle * 0.85 : 0.06;
    ctx.beginPath();
    ctx.ellipse(0, propY, propR, propR * 0.3, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(30, 38, 46, ${0.1 + rpm * 0.13})`;
    ctx.fill();
    ctx.strokeStyle = `rgba(30, 38, 46, ${0.25 + rpm * 0.3})`;
    ctx.lineWidth = 2.4;
    ctx.stroke();
    const bladeAngle = game.time * (14 + rpm * 46);
    for (const flip of [0, Math.PI]) {
      const a = bladeAngle + flip;
      const bx = Math.cos(a) * propR;
      const by = propY + Math.sin(a) * propR * 0.3;
      ctx.beginPath();
      ctx.moveTo(0, propY);
      ctx.quadraticCurveTo(bx * 0.55, propY + (by - propY) * 0.55 - u * 0.02, bx, by);
      ctx.strokeStyle = 'rgba(24, 30, 38, 0.88)';
      ctx.lineWidth = u * 0.045;
      ctx.stroke();
      // Yellow blade tip.
      ctx.beginPath();
      ctx.arc(bx, by, u * 0.028, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd166';
      ctx.fill();
    }
    ctx.beginPath();
    ctx.ellipse(0, propY, u * 0.045, u * 0.06, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#f7f3ea';
    ctx.fill();
    ctx.strokeStyle = 'rgba(70,60,50,0.6)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // ---- navigation lights: red port, green starboard, white tail strobe
    const blink = (game.time % 1.1) < 0.55;
    const lights = [
      { x: -u * 0.99, y: tipY + u * 0.02, color: '#ff3b30', on: true },
      { x: u * 0.99, y: tipY + u * 0.02, color: '#2ee66b', on: true },
      { x: 0, y: u * 0.5, color: '#ffffff', on: blink },
    ];
    for (const light of lights) {
      if (!light.on) continue;
      const glow = ctx.createRadialGradient(light.x, light.y, 0, light.x, light.y, u * 0.09);
      glow.addColorStop(0, light.color);
      glow.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(light.x, light.y, u * 0.09, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(light.x, light.y, u * 0.02, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    }

    // Boost speed streaks past the wingtips.
    if (p.boosting) {
      ctx.strokeStyle = 'rgba(255,255,255,0.55)';
      for (let i = 0; i < 6; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const y = -u * 0.5 + (i >> 1) * u * 0.42 + Math.sin(game.time * 40 + i) * 3;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(side * u * 1.08, y);
        ctx.lineTo(side * u * 1.08, y + u * 0.34);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawCockpit(game) {
    const ctx = this.ctx;
    const p = game.plane;
    ctx.save();
    // The dashboard is drawn by hud.js; here: nose, prop arc and frame.
    // Engine cowling sweeping up from the bottom centre.
    const cowling = ctx.createLinearGradient(0, this.h * 0.62, 0, this.h);
    cowling.addColorStop(0, '#e0344c');
    cowling.addColorStop(0.5, COLORS.planeRed);
    cowling.addColorStop(1, '#8f1428');
    ctx.beginPath();
    ctx.moveTo(this.w * 0.34, this.h);
    ctx.quadraticCurveTo(this.w * 0.4, this.h * 0.7, this.w * 0.465, this.h * 0.645);
    ctx.quadraticCurveTo(this.w * 0.5, this.h * 0.625, this.w * 0.535, this.h * 0.645);
    ctx.quadraticCurveTo(this.w * 0.6, this.h * 0.7, this.w * 0.66, this.h);
    ctx.closePath();
    ctx.fillStyle = cowling;
    ctx.fill();
    // White spine stripe and panel lines on the cowling.
    ctx.beginPath();
    ctx.moveTo(this.w * 0.487, this.h * 0.645);
    ctx.lineTo(this.w * 0.513, this.h * 0.645);
    ctx.lineTo(this.w * 0.545, this.h);
    ctx.lineTo(this.w * 0.455, this.h);
    ctx.closePath();
    ctx.fillStyle = 'rgba(247, 243, 234, 0.92)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(90, 10, 20, 0.5)';
    ctx.lineWidth = 2;
    for (const t of [0.72, 0.82, 0.92]) {
      ctx.beginPath();
      ctx.moveTo(this.w * (0.5 - 0.16 * (t - 0.6)), this.h * t);
      ctx.quadraticCurveTo(this.w * 0.5, this.h * (t - 0.035), this.w * (0.5 + 0.16 * (t - 0.6)), this.h * t);
      ctx.stroke();
    }

    // Propeller arc above the cowling.
    const propCx = this.w / 2;
    const propCy = this.h * 0.63;
    const propR = this.w * 0.175;
    const rpm = p.engineOn ? 0.35 + p.throttle * 0.85 : 0.06;
    ctx.beginPath();
    ctx.ellipse(propCx, propCy, propR, propR * 0.94, 0, Math.PI * 1.02, Math.PI * 1.98);
    ctx.strokeStyle = `rgba(30, 38, 46, ${0.2 + rpm * 0.28})`;
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(propCx, propCy, propR, propR * 0.94, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(30, 38, 46, ${0.04 + rpm * 0.05})`;
    ctx.fill();
    const bladeAngle = game.time * (14 + rpm * 46);
    for (const flip of [0, Math.PI]) {
      const a = bladeAngle + flip;
      ctx.beginPath();
      ctx.moveTo(propCx, propCy);
      ctx.lineTo(propCx + Math.cos(a) * propR, propCy + Math.sin(a) * propR * 0.94);
      ctx.strokeStyle = 'rgba(24, 30, 38, 0.55)';
      ctx.lineWidth = 8;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(propCx, propCy, 17, 0, Math.PI * 2);
    ctx.fillStyle = '#f7f3ea';
    ctx.fill();
    ctx.strokeStyle = 'rgba(70,60,50,0.7)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Windshield frame: A-pillars and header, dark and solid.
    ctx.fillStyle = '#1d2833';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(96, 0);
    ctx.lineTo(216, this.h);
    ctx.lineTo(0, this.h);
    ctx.closePath();
    ctx.globalAlpha = 0.92;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(this.w, 0);
    ctx.lineTo(this.w - 96, 0);
    ctx.lineTo(this.w - 216, this.h);
    ctx.lineTo(this.w, this.h);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillRect(0, 0, this.w, 34);
    // Glass glints.
    ctx.strokeStyle = 'rgba(190, 235, 255, 0.28)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(300, 90);
    ctx.lineTo(470, 430);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(360, 80);
    ctx.lineTo(500, 360);
    ctx.stroke();
    ctx.restore();
  }

  drawVignette(game) {
    const ctx = this.ctx;
    const grad = ctx.createRadialGradient(
      this.w / 2, this.h / 2, this.h * 0.52,
      this.w / 2, this.h / 2, this.h * 0.98,
    );
    grad.addColorStop(0, 'rgba(4, 20, 32, 0)');
    grad.addColorStop(1, 'rgba(4, 20, 32, 0.26)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.w, this.h);
    // Red pulse at the edges when the stall horn is sounding.
    if (game.stalled && game.state === 'playing') {
      const pulse = 0.1 + 0.08 * Math.sin(game.time * 10);
      const edge = ctx.createRadialGradient(
        this.w / 2, this.h / 2, this.h * 0.42,
        this.w / 2, this.h / 2, this.h * 0.95,
      );
      edge.addColorStop(0, 'rgba(255, 60, 40, 0)');
      edge.addColorStop(1, `rgba(255, 60, 40, ${pulse})`);
      ctx.fillStyle = edge;
      ctx.fillRect(0, 0, this.w, this.h);
    }
    void smoothstep;
  }
}
