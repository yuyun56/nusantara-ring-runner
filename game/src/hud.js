// Heads-up display: instruments, compass, minimap, messages and screens.
//
// Everything a pilot needs is drawn as glass-cockpit style panels over the
// 3D view: airspeed and altimeter dials, an artificial horizon, fuel and
// throttle bars, a heading tape, a circular minimap of the archipelago with
// the ring course, and an edge arrow that always points at the next target.
// Title, pause, help and results screens live here too, so main.js only owns
// the simulation.

import { VIEW, COLORS, HELP_LINES, TIPS, PLANE } from './config.js';
import {
  clamp, lerp, headingDeg, compassPoint, formatTime, formatScore,
  toKnots, toFeet, wrapAngle,
} from './util.js';
import { islands, RUNWAY, nearestPlace } from './world.js';
import { COCKPIT_GAUGES } from './render.js';

const FONT = '"Segoe UI", system-ui, -apple-system, Arial, sans-serif';

export class Hud {
  constructor(canvas) {
    this.ctx = canvas.getContext('2d');
    this.w = VIEW.width;
    this.h = VIEW.height;
  }

  // ------------------------------------------------------------ primitives

  panel(x, y, w, h, radius = 14) {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fillStyle = COLORS.hudPanel;
    ctx.fill();
    ctx.strokeStyle = COLORS.hudPanelEdge;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
  }

  text(str, x, y, { size = 16, weight = 600, color = COLORS.hudText, align = 'left', baseline = 'middle', spacing = 0 } = {}) {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.textAlign = align;
    ctx.textBaseline = baseline;
    ctx.fillStyle = color;
    if (spacing && 'letterSpacing' in ctx) ctx.letterSpacing = `${spacing}px`;
    ctx.shadowColor = 'rgba(0, 20, 34, 0.55)';
    ctx.shadowBlur = 3;
    ctx.shadowOffsetY = 1;
    ctx.fillText(str, x, y);
    ctx.restore();
  }

  bar(x, y, w, h, fraction, color, track = 'rgba(255,255,255,0.16)') {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, h / 2);
    ctx.fillStyle = track;
    ctx.fill();
    const filled = clamp(fraction, 0, 1) * w;
    if (filled > 2) {
      ctx.beginPath();
      ctx.roundRect(x, y, filled, h, h / 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
    ctx.restore();
  }

  // ---------------------------------------------------------------- gauges

  dial(cx, cy, r, { label, valueText, fraction, ticks, redFrom = null, color = COLORS.hudCyan }) {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(6, 24, 38, 0.82)';
    ctx.fill();
    ctx.strokeStyle = COLORS.hudPanelEdge;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, r - 4, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const start = Math.PI * 0.75;
    const sweep = Math.PI * 1.5;
    if (redFrom !== null) {
      ctx.beginPath();
      ctx.arc(cx, cy, r - 9, start + sweep * redFrom, start + sweep);
      ctx.strokeStyle = COLORS.hudRed;
      ctx.lineWidth = 4;
      ctx.stroke();
    }
    for (let i = 0; i < ticks; i++) {
      const t = i / (ticks - 1);
      const a = start + sweep * t;
      const inner = r - (i % 2 === 0 ? 15 : 11);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
      ctx.lineTo(cx + Math.cos(a) * (r - 7), cy + Math.sin(a) * (r - 7));
      ctx.strokeStyle = 'rgba(234, 246, 255, 0.75)';
      ctx.lineWidth = i % 2 === 0 ? 2 : 1.2;
      ctx.stroke();
    }
    // Needle.
    const na = start + sweep * clamp(fraction, 0, 1);
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(na) * r * 0.18, cy - Math.sin(na) * r * 0.18);
    ctx.lineTo(cx + Math.cos(na) * (r - 14), cy + Math.sin(na) * (r - 14));
    ctx.strokeStyle = color;
    ctx.lineWidth = 3.4;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#eaf6ff';
    ctx.fill();

    this.text(label, cx, cy + r * 0.46, { size: Math.max(10, r * 0.24), color: COLORS.hudDim, align: 'center', weight: 700 });
    this.text(valueText, cx, cy + r * 0.72, { size: Math.max(12, r * 0.3), align: 'center', weight: 800 });
    ctx.restore();
  }

  horizon(cx, cy, r, pitch, roll) {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.translate(cx, cy);
    ctx.rotate(-roll);
    const pitchPx = clamp(pitch, -0.8, 0.8) * r * 1.15;
    // Sky and ground halves slide with pitch, tilt with roll.
    ctx.fillStyle = '#3f8fc4';
    ctx.fillRect(-r * 1.6, -r * 1.6 + pitchPx, r * 3.2, r * 1.6);
    ctx.fillStyle = '#8a6a44';
    ctx.fillRect(-r * 1.6, pitchPx, r * 3.2, r * 1.6);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-r * 1.6, pitchPx - 1.2, r * 3.2, 2.4);
    // Pitch ladder.
    ctx.strokeStyle = 'rgba(255,255,255,0.8)';
    ctx.lineWidth = 1.6;
    for (const step of [-2, -1, 1, 2]) {
      const y = pitchPx + step * r * 0.34;
      const half = step % 2 === 0 ? r * 0.34 : r * 0.22;
      ctx.beginPath();
      ctx.moveTo(-half, y);
      ctx.lineTo(half, y);
      ctx.stroke();
    }
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = COLORS.hudPanelEdge;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    // Fixed aircraft symbol.
    ctx.strokeStyle = COLORS.hudAmber;
    ctx.lineWidth = 3.4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.62, cy);
    ctx.lineTo(cx - r * 0.2, cy);
    ctx.lineTo(cx - r * 0.2, cy + r * 0.14);
    ctx.moveTo(cx + r * 0.62, cy);
    ctx.lineTo(cx + r * 0.2, cy);
    ctx.lineTo(cx + r * 0.2, cy + r * 0.14);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 3.4, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.hudAmber;
    ctx.fill();
    // Bank pointer at the top.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-roll);
    ctx.beginPath();
    ctx.moveTo(0, -r + 3);
    ctx.lineTo(-6, -r + 14);
    ctx.lineTo(6, -r + 14);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.restore();
    ctx.restore();
  }

  // --------------------------------------------------------------- compass

  compass(game) {
    const ctx = this.ctx;
    const w = 430;
    const x = (this.w - w) / 2;
    const y = 16;
    this.panel(x, y, w, 52, 12);
    const heading = headingDeg(game.plane.heading);
    const pxPerDeg = 3.4;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x + 8, y + 4, w - 16, 44, 9);
    ctx.clip();
    for (let offset = -70; offset <= 70; offset += 5) {
      const deg = ((Math.round(heading / 5) * 5 + offset) % 360 + 360) % 360;
      const delta = ((deg - heading + 540) % 360) - 180;
      const tx = x + w / 2 + delta * pxPerDeg;
      if (tx < x + 10 || tx > x + w - 10) continue;
      const major = deg % 45 === 0;
      const mid = deg % 15 === 0;
      ctx.beginPath();
      ctx.moveTo(tx, y + (major ? 12 : mid ? 16 : 20));
      ctx.lineTo(tx, y + 27);
      ctx.strokeStyle = major ? '#ffffff' : 'rgba(234,246,255,0.55)';
      ctx.lineWidth = major ? 2.2 : 1.2;
      ctx.stroke();
      if (major) {
        const label = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' }[deg];
        this.text(label, tx, y + 40, {
          size: 14, weight: 800, align: 'center',
          color: deg === 0 ? COLORS.hudRed : COLORS.hudText,
        });
      }
    }
    // Target bug: where the next ring (or the runway) sits on the tape.
    const target = game.target;
    if (target) {
      const deltaDeg = wrapAngle(target.bearing - game.plane.heading) * 180 / Math.PI;
      const tx = x + w / 2 + clamp(deltaDeg, -58, 58) * pxPerDeg;
      ctx.beginPath();
      ctx.moveTo(tx, y + 6);
      ctx.lineTo(tx - 7, y + 16);
      ctx.lineTo(tx + 7, y + 16);
      ctx.closePath();
      ctx.fillStyle = COLORS.hudAmber;
      ctx.fill();
    }
    ctx.restore();
    // Centre caret and digital readout.
    ctx.beginPath();
    ctx.moveTo(x + w / 2, y + 4);
    ctx.lineTo(x + w / 2 - 7, y - 4 + 4);
    ctx.lineTo(x + w / 2 + 7, y - 4 + 4);
    ctx.closePath();
    ctx.fillStyle = COLORS.hudCyan;
    ctx.fill();
    this.text(`${String(Math.round(heading)).padStart(3, '0')}° ${compassPoint(game.plane.heading)}`,
      x + w / 2, y + 64, { size: 15, weight: 800, align: 'center', color: COLORS.hudCyan });
  }

  // --------------------------------------------------------------- minimap

  minimap(game, cx, cy, r) {
    const ctx = this.ctx;
    const worldToMap = (x, z) => {
      // North up; the course spans z 900 .. -3600, x -1900 .. 1900.
      const scale = r / 2050;
      return {
        x: cx + x * scale,
        y: cy + (z + 1350) * scale,
      };
    };
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(8, 52, 78, 0.88)';
    ctx.fill();
    ctx.strokeStyle = COLORS.hudPanelEdge;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.clip();

    // Islands as soft blobs; volcanoes get a warm heart.
    for (const isle of islands()) {
      const p = worldToMap(isle.x, isle.z);
      const ir = isle.radius * (r / 2050);
      ctx.beginPath();
      ctx.arc(p.x, p.y, ir, 0, Math.PI * 2);
      ctx.fillStyle = isle.kind === 'runway' ? '#7fae62' : '#3f9e57';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(p.x, p.y, ir * 0.62, 0, Math.PI * 2);
      ctx.fillStyle = isle.kind === 'volcano' ? '#6b5a4c' : '#2e7d46';
      ctx.fill();
      if (isle.kind === 'volcano') {
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(2.4, ir * 0.14), 0, Math.PI * 2);
        ctx.fillStyle = '#ff7a33';
        ctx.fill();
      }
    }

    // Runway strip.
    const rwA = worldToMap(RUNWAY.x, RUNWAY.z + RUNWAY.length / 2);
    const rwB = worldToMap(RUNWAY.x, RUNWAY.z - RUNWAY.length / 2);
    ctx.strokeStyle = '#f4f6f8';
    ctx.lineWidth = 3.4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(rwA.x, rwA.y);
    ctx.lineTo(rwB.x, rwB.y);
    ctx.stroke();

    // Course line through the rings.
    ctx.strokeStyle = 'rgba(255, 209, 102, 0.55)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    game.rings.forEach((ring, i) => {
      const p = worldToMap(ring.x, ring.z);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    const rw = worldToMap(RUNWAY.x, RUNWAY.z);
    ctx.lineTo(rw.x, rw.y);
    ctx.stroke();
    ctx.setLineDash([]);

    for (const ring of game.rings) {
      const p = worldToMap(ring.x, ring.z);
      ctx.beginPath();
      ctx.arc(p.x, p.y, ring.state === 'active' ? 6 + Math.sin(game.time * 4) * 1.4 : 4.4, 0, Math.PI * 2);
      ctx.fillStyle = ring.state === 'done'
        ? COLORS.hudGreen
        : ring.state === 'missed'
          ? COLORS.hudRed
          : ring.state === 'active'
            ? COLORS.hudAmber
            : 'rgba(234,246,255,0.75)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(4, 24, 38, 0.8)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    // The aeroplane: a little dart rotated to heading.
    const plane = worldToMap(game.plane.x, game.plane.z);
    ctx.save();
    ctx.translate(plane.x, plane.y);
    ctx.rotate(game.plane.heading);
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(6.5, 7);
    ctx.lineTo(0, 3.6);
    ctx.lineTo(-6.5, 7);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = COLORS.planeRed;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();

    ctx.restore();
    this.text('N', cx, cy - r - 11, { size: 13, weight: 800, align: 'center', color: COLORS.hudRed });
    this.text(nearestPlace(game.plane.x, game.plane.z), cx, cy + r + 13,
      { size: 13, weight: 700, align: 'center', color: COLORS.hudDim });
  }

  // ------------------------------------------------------------ target cue

  targetArrow(game, renderer) {
    const target = game.target;
    if (!target || game.state !== 'playing') return;
    const ctx = this.ctx;
    const screen = renderer.project(target);
    const margin = 74;
    const onScreen = screen
      && screen.x > margin && screen.x < this.w - margin
      && screen.y > margin && screen.y < this.h - margin;
    const label = target.kind === 'ring'
      ? `RING ${target.index + 1} · ${Math.round(target.distance)} m`
      : `RUNWAY · ${Math.round(target.distance)} m`;
    if (onScreen) {
      // A gentle bracket around the target itself — but a nearby ring is its
      // own marker, so it only gets the label.
      const r = target.kind === 'ring' ? clamp(34 * screen.scale, 20, 110) : 34;
      if (target.kind === 'ring' && target.distance < 520) {
        this.text(label, screen.x, Math.max(screen.y - r - 36, 106),
          { size: 15, weight: 800, align: 'center', color: COLORS.hudAmber });
        return;
      }
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 209, 102, 0.9)';
      ctx.lineWidth = 2.4;
      const gap = r * 0.42;
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        ctx.beginPath();
        ctx.moveTo(screen.x + sx * r, screen.y + sy * r - sy * gap);
        ctx.lineTo(screen.x + sx * r, screen.y + sy * r);
        ctx.lineTo(screen.x + sx * r - sx * gap, screen.y + sy * r);
        ctx.stroke();
      }
      ctx.restore();
      this.text(label, screen.x, screen.y - r - 16,
        { size: 15, weight: 800, align: 'center', color: COLORS.hudAmber });
      return;
    }
    // Off-screen: clamp an arrow to the edge, pointing the way to turn.
    const bearingDelta = wrapAngle(target.bearing - game.plane.heading);
    const angle = bearingDelta - Math.PI / 2;
    const cx = this.w / 2;
    const cy = this.h / 2;
    const ex = clamp(cx + Math.cos(angle) * (this.w * 0.42), margin, this.w - margin);
    const ey = clamp(cy + Math.sin(angle) * (this.h * 0.38), margin + 30, this.h - margin);
    ctx.save();
    ctx.translate(ex, ey);
    ctx.rotate(angle + Math.PI / 2);
    ctx.beginPath();
    ctx.moveTo(0, -17);
    ctx.lineTo(12, 12);
    ctx.lineTo(0, 5);
    ctx.lineTo(-12, 12);
    ctx.closePath();
    ctx.fillStyle = COLORS.hudAmber;
    ctx.fill();
    ctx.strokeStyle = 'rgba(90, 55, 0, 0.7)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();
    this.text(label, ex, ey + 32, { size: 14, weight: 800, align: 'center', color: COLORS.hudAmber });
  }

  // ----------------------------------------------------------------- draw

  draw(game, renderer) {
    if (game.state === 'title') {
      this.drawTitle(game);
      return;
    }
    this.drawFlightHud(game, renderer);
    if (game.state === 'paused') this.drawPaused(game);
    if (game.state === 'over') this.drawResults(game);
    if (game.showHelp && game.state === 'playing') this.drawHelp();
  }

  drawFlightHud(game, renderer) {
    const ctx = this.ctx;
    const p = game.plane;
    const cockpit = game.view === 'cockpit';

    // ---- top-left: score, rings, combo
    this.panel(18, 16, 252, 104);
    this.text('SCORE', 36, 38, { size: 13, weight: 800, color: COLORS.hudDim, spacing: 2 });
    this.text(formatScore(game.score), 36, 68, { size: 34, weight: 800 });
    const total = game.rings.length;
    this.text(`RINGS ${game.ringsDone}/${total}`, 36, 98, { size: 15, weight: 800, color: COLORS.hudAmber });
    if (game.combo > 1) {
      this.text(`COMBO ×${game.combo.toFixed(1)}`, 150, 98, { size: 15, weight: 800, color: COLORS.hudGreen });
    }
    // Ring pips.
    game.rings.forEach((ring, i) => {
      const x = 160 + i * 15;
      ctx.beginPath();
      ctx.arc(x, 40, 5.4, 0, Math.PI * 2);
      ctx.fillStyle = ring.state === 'done'
        ? COLORS.hudGreen
        : ring.state === 'missed'
          ? COLORS.hudRed
          : ring.state === 'active'
            ? COLORS.hudAmber
            : 'rgba(234,246,255,0.35)';
      ctx.fill();
    });

    // ---- top-right: clock, fuel, wind
    this.panel(this.w - 270, 16, 252, 104);
    this.text('TIME', this.w - 252, 38, { size: 13, weight: 800, color: COLORS.hudDim, spacing: 2 });
    this.text(formatTime(game.time), this.w - 252, 68, { size: 32, weight: 800 });
    const fuelFraction = p.fuel / PLANE.fuelCapacity;
    this.text('FUEL', this.w - 252, 96, { size: 12, weight: 800, color: COLORS.hudDim });
    this.bar(this.w - 202, 90, 150, 11, fuelFraction,
      fuelFraction < 0.16 ? COLORS.hudRed : fuelFraction < 0.32 ? COLORS.hudAmber : COLORS.hudGreen);
    const windDeg = Math.round(headingDeg(game.windBearing));
    this.text(`WIND ${String(windDeg).padStart(3, '0')}° ${Math.round(game.windSpeed * 1.94)} kt`,
      this.w - 36, 38, { size: 13, weight: 700, align: 'right', color: COLORS.hudDim });
    if (game.muted) {
      this.text('MUTED (M)', this.w - 36, 60, { size: 12, weight: 700, align: 'right', color: COLORS.hudAmber });
    }

    this.compass(game);

    if (cockpit) {
      this.drawDashboard(game);
    } else {
      // ---- bottom-left instrument cluster
      this.panel(18, this.h - 168, 356, 150);
      this.dial(88, this.h - 92, 58, {
        label: 'KNOTS',
        valueText: String(Math.round(toKnots(p.speed))),
        fraction: toKnots(p.speed) / 280,
        ticks: 15,
        redFrom: 0.86,
        color: p.speed < PLANE.warnSpeed ? COLORS.hudRed : COLORS.hudCyan,
      });
      this.horizon(196, this.h - 92, 54, p.pitch, p.roll);
      this.dial(304, this.h - 92, 58, {
        label: 'ALT FT',
        valueText: formatScore(toFeet(Math.max(0, p.y))),
        fraction: (p.y % 300) / 300,
        ticks: 11,
        color: COLORS.hudAmber,
      });
      // Throttle + vertical speed strip under the dials.
      this.text('THR', 36, this.h - 22, { size: 11, weight: 800, color: COLORS.hudDim });
      this.bar(74, this.h - 28, 170, 10, p.throttle, p.boosting ? COLORS.hudAmber : COLORS.hudCyan);
      const vs = Math.round(p.verticalSpeed * 196.85);
      this.text(`VS ${vs > 0 ? '+' : ''}${vs}`, 358, this.h - 22,
        { size: 13, weight: 800, align: 'right', color: vs < -700 ? COLORS.hudRed : COLORS.hudText });
    }

    // ---- bottom-right minimap (lifted clear of the dashboard in cockpit view)
    if (cockpit) this.minimap(game, this.w - 104, this.h - 318, 70);
    else this.minimap(game, this.w - 118, this.h - 128, 92);

    // ---- centre message (ring scored, warnings with priority)
    if (game.message && game.time < game.message.until) {
      const fade = clamp((game.message.until - game.time) / 0.5, 0, 1);
      ctx.save();
      ctx.globalAlpha = fade;
      this.text(game.message.text, this.w / 2, 138,
        { size: 34, weight: 800, align: 'center', color: game.message.color || COLORS.hudAmber });
      if (game.message.sub) {
        this.text(game.message.sub, this.w / 2, 168,
          { size: 17, weight: 700, align: 'center', color: COLORS.hudText });
      }
      ctx.restore();
    }

    // ---- warnings stack, centre-low where the eye already is
    const warnings = [];
    if (game.stalled) warnings.push(['STALL — nose down, add power!', COLORS.hudRed]);
    else if (p.speed < PLANE.warnSpeed && p.y > 40) warnings.push(['LOW SPEED', COLORS.hudAmber]);
    if (p.fuel <= 0) warnings.push(['ENGINE OUT — glide to the runway!', COLORS.hudRed]);
    else if (fuelFraction < 0.16) warnings.push(['LOW FUEL', COLORS.hudAmber]);
    if (game.outOfBounds) warnings.push(['TURN BACK — edge of the archipelago', COLORS.hudAmber]);
    if (game.terrainWarning) warnings.push(['TERRAIN AHEAD — CLIMB!', COLORS.hudRed]);
    warnings.slice(0, 2).forEach(([label, color], i) => {
      if (Math.sin(game.time * 7) > -0.55 || i > 0) {
        this.text(label, this.w / 2, this.h - 196 + i * 30,
          { size: 21, weight: 800, align: 'center', color });
      }
    });

    this.targetArrow(game, renderer);

    // Small control reminder, bottom centre, fades after the first minute.
    if (game.time < 55 && game.state === 'playing' && !cockpit) {
      ctx.save();
      ctx.globalAlpha = clamp((55 - game.time) / 12, 0, 0.85);
      this.text('W/S throttle · arrows / mouse steer · Space boost · C camera · P pause',
        this.w / 2, this.h - 24, { size: 14, weight: 600, align: 'center', color: COLORS.hudDim });
      ctx.restore();
    }
    void lerp;
  }

  drawDashboard(game) {
    const ctx = this.ctx;
    const p = game.plane;
    // Dashboard slab across the bottom, under the windshield frame.
    const grad = ctx.createLinearGradient(0, this.h - 196, 0, this.h);
    grad.addColorStop(0, '#2b3947');
    grad.addColorStop(0.12, '#1d2833');
    grad.addColorStop(1, '#121b24');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(120, this.h);
    ctx.lineTo(210, this.h - 178);
    ctx.quadraticCurveTo(this.w / 2, this.h - 214, this.w - 210, this.h - 178);
    ctx.lineTo(this.w - 120, this.h);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(150, 220, 255, 0.28)';
    ctx.lineWidth = 2;
    ctx.stroke();
    // Glareshield lip.
    ctx.fillStyle = '#0e151d';
    ctx.beginPath();
    ctx.ellipse(this.w / 2, this.h - 186, 430, 26, 0, Math.PI, Math.PI * 2);
    ctx.fill();

    const gauge = (id) => COCKPIT_GAUGES.find((g) => g.id === id);
    const speed = gauge('speed');
    const horizon = gauge('horizon');
    const alt = gauge('alt');
    const fuel = gauge('fuel');
    const throttle = gauge('throttle');
    this.dial(speed.x, speed.y, speed.r, {
      label: 'KNOTS',
      valueText: String(Math.round(toKnots(p.speed))),
      fraction: toKnots(p.speed) / 280,
      ticks: 15,
      redFrom: 0.86,
      color: p.speed < PLANE.warnSpeed ? COLORS.hudRed : COLORS.hudCyan,
    });
    this.horizon(horizon.x, horizon.y, horizon.r, p.pitch, p.roll);
    this.dial(alt.x, alt.y, alt.r, {
      label: 'ALT FT',
      valueText: formatScore(toFeet(Math.max(0, p.y))),
      fraction: (p.y % 300) / 300,
      ticks: 11,
      color: COLORS.hudAmber,
    });
    this.dial(fuel.x, fuel.y, fuel.r, {
      label: 'FUEL',
      valueText: `${Math.round(p.fuel)}%`,
      fraction: p.fuel / PLANE.fuelCapacity,
      ticks: 9,
      redFrom: null,
      color: p.fuel < 16 ? COLORS.hudRed : COLORS.hudGreen,
    });
    this.dial(throttle.x, throttle.y, throttle.r, {
      label: 'THR',
      valueText: `${Math.round(p.throttle * 100)}%`,
      fraction: p.throttle,
      ticks: 9,
      color: p.boosting ? COLORS.hudAmber : COLORS.hudCyan,
    });
    // Warning lamps row.
    const lamps = [
      ['STALL', game.stalled, COLORS.hudRed],
      ['FUEL', p.fuel < 16, COLORS.hudAmber],
      ['BOOST', p.boosting, COLORS.hudCyan],
      ['GEAR', true, COLORS.hudGreen],
    ];
    lamps.forEach(([label, on, color], i) => {
      const x = this.w / 2 - 132 + i * 88;
      const y = this.h - 34;
      ctx.beginPath();
      ctx.roundRect(x - 38, y - 13, 76, 26, 7);
      ctx.fillStyle = on ? color : 'rgba(255,255,255,0.08)';
      ctx.fill();
      this.text(label, x, y + 1, {
        size: 13, weight: 800, align: 'center',
        color: on ? '#10222f' : COLORS.hudDim,
      });
    });
  }

  // ---------------------------------------------------------------- screens

  drawTitle(game) {
    const ctx = this.ctx;
    // Title block, top-left, leaving the aeroplane and ring in full view.
    ctx.save();
    const grad = ctx.createLinearGradient(0, 0, 760, 0);
    grad.addColorStop(0, 'rgba(4, 26, 40, 0.72)');
    grad.addColorStop(1, 'rgba(4, 26, 40, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 780, 300);
    ctx.restore();

    this.text('NUSANTARA', 44, 74, { size: 62, weight: 900, color: '#ffffff', spacing: 3 });
    this.text('RING RUNNER', 44, 138, { size: 62, weight: 900, color: COLORS.hudAmber, spacing: 3 });
    // Red-white ribbon under the title.
    ctx.fillStyle = COLORS.planeRed;
    ctx.fillRect(46, 172, 210, 9);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(256, 172, 210, 9);
    this.text('Thread seven golden rings over a volcanic archipelago,',
      46, 208, { size: 19, weight: 600, color: COLORS.hudText });
    this.text('then land on the island runway. Mind the fuel.',
      46, 234, { size: 19, weight: 600, color: COLORS.hudText });

    // Controls card, bottom-left.
    this.panel(36, this.h - 288, 430, 252, 16);
    this.text('HOW TO FLY', 60, this.h - 256, { size: 15, weight: 800, color: COLORS.hudAmber, spacing: 2 });
    HELP_LINES.forEach(([keys, action], i) => {
      const y = this.h - 220 + i * 32;
      this.text(keys, 60, y, { size: 15.5, weight: 800, color: COLORS.hudCyan });
      this.text(action, 262, y, { size: 15.5, weight: 600, color: COLORS.hudText });
    });
    this.text('Mouse steers like a yoke. Hold mouse / Space to boost.',
      60, this.h - 58, { size: 13.5, weight: 600, color: COLORS.hudDim });

    // Start prompt, bottom-right, pulsing.
    const pulse = 0.72 + 0.28 * Math.sin(game.time * 3.2);
    ctx.save();
    ctx.globalAlpha = pulse;
    this.panel(this.w - 452, this.h - 132, 416, 92, 16);
    this.text('PRESS ENTER OR CLICK TO FLY', this.w - 244, this.h - 98,
      { size: 22, weight: 900, align: 'center', color: COLORS.hudAmber });
    this.text(game.best > 0 ? `Best score so far: ${formatScore(game.best)}` : 'Seven rings · one runway · one tank of fuel',
      this.w - 244, this.h - 64, { size: 15, weight: 600, align: 'center', color: COLORS.hudText });
    ctx.restore();

    // Rotating tip, top-right.
    const tip = TIPS[Math.floor(game.time / 6) % TIPS.length];
    this.panel(this.w - 472, 30, 436, 74, 14);
    this.text('PILOT TIP', this.w - 448, 52, { size: 12, weight: 800, color: COLORS.hudAmber, spacing: 2 });
    this.wrapText(tip, this.w - 448, 78, 392, 17, COLORS.hudText);
  }

  wrapText(str, x, y, maxWidth, size, color) {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = `600 ${size}px ${FONT}`;
    const words = str.split(' ');
    let line = '';
    let lineY = y;
    for (const word of words) {
      const trial = line ? `${line} ${word}` : word;
      if (ctx.measureText(trial).width > maxWidth && line) {
        this.text(line, x, lineY, { size, weight: 600, color });
        line = word;
        lineY += size + 5;
      } else {
        line = trial;
      }
    }
    if (line) this.text(line, x, lineY, { size, weight: 600, color });
    ctx.restore();
  }

  drawPaused(game) {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(4, 20, 32, 0.52)';
    ctx.fillRect(0, 0, this.w, this.h);
    this.panel(this.w / 2 - 230, this.h / 2 - 150, 460, 300, 20);
    this.text('PAUSED', this.w / 2, this.h / 2 - 104,
      { size: 42, weight: 900, align: 'center', color: COLORS.hudAmber, spacing: 4 });
    this.text(`Score ${formatScore(game.score)} · Rings ${game.ringsDone}/${game.rings.length} · ${formatTime(game.time)}`,
      this.w / 2, this.h / 2 - 58, { size: 17, weight: 700, align: 'center' });
    const lines = [
      ['P / Esc', 'resume'],
      ['R', 'restart the course'],
      ['C', 'chase / cockpit camera'],
      ['M', game.muted ? 'unmute' : 'mute'],
    ];
    lines.forEach(([keys, action], i) => {
      const y = this.h / 2 - 14 + i * 34;
      this.text(keys, this.w / 2 - 120, y, { size: 16, weight: 800, color: COLORS.hudCyan, align: 'right' });
      this.text(action, this.w / 2 - 96, y, { size: 16, weight: 600 });
    });
  }

  drawHelp() {
    this.panel(this.w / 2 - 300, 120, 600, 252, 18);
    this.text('CONTROLS', this.w / 2, 156, { size: 22, weight: 900, align: 'center', color: COLORS.hudAmber, spacing: 3 });
    HELP_LINES.forEach(([keys, action], i) => {
      const y = 198 + i * 32;
      this.text(keys, this.w / 2 - 40, y, { size: 16, weight: 800, color: COLORS.hudCyan, align: 'right' });
      this.text(action, this.w / 2 - 14, y, { size: 16, weight: 600 });
    });
    this.text('Press H to hide', this.w / 2, 352, { size: 13, weight: 600, align: 'center', color: COLORS.hudDim });
  }

  drawResults(game) {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(4, 20, 32, 0.45)';
    ctx.fillRect(0, 0, this.w, this.h);
    const r = game.result;
    const w = 560;
    const h = 452;
    const x = (this.w - w) / 2;
    const y = (this.h - h) / 2;
    this.panel(x, y, w, h, 22);
    const title = r.landed ? 'TOUCHDOWN!' : r.inWater ? 'DITCHED!' : 'CRASHED!';
    this.text(title, this.w / 2, y + 58,
      { size: 46, weight: 900, align: 'center', color: r.landed ? COLORS.hudGreen : COLORS.hudRed, spacing: 2 });
    this.text(r.headline, this.w / 2, y + 100, { size: 17, weight: 600, align: 'center', color: COLORS.hudText });

    const rows = [
      ['Rings threaded', `${game.ringsDone} / ${game.rings.length}`, formatScore(r.ringScore)],
      ['Near misses & low passes', `${r.bonusCount}`, formatScore(r.bonusScore)],
      ['Landing', r.landed ? r.landingGrade : '—', formatScore(r.landingScore)],
      ['Fuel remaining', `${Math.round(game.plane.fuel)}%`, formatScore(r.fuelScore)],
      ['Time bonus', formatTime(game.time), formatScore(r.timeScore)],
    ];
    rows.forEach(([label, detail, value], i) => {
      const ry = y + 150 + i * 40;
      this.text(label, x + 48, ry, { size: 16.5, weight: 700, color: COLORS.hudDim });
      this.text(detail, x + 330, ry, { size: 16.5, weight: 700, align: 'center' });
      this.text(value, x + w - 48, ry, { size: 16.5, weight: 800, align: 'right', color: COLORS.hudAmber });
      ctx.strokeStyle = 'rgba(255,255,255,0.09)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + 48, ry + 19);
      ctx.lineTo(x + w - 48, ry + 19);
      ctx.stroke();
    });

    this.text('TOTAL', x + 48, y + 368, { size: 20, weight: 900, color: COLORS.hudText, spacing: 2 });
    this.text(formatScore(game.score), x + w - 48, y + 368,
      { size: 36, weight: 900, align: 'right', color: COLORS.hudAmber });
    if (r.newBest) {
      this.text('NEW BEST SCORE!', this.w / 2, y + 402,
        { size: 17, weight: 900, align: 'center', color: COLORS.hudGreen });
    } else if (game.best > 0) {
      this.text(`Best: ${formatScore(game.best)}`, this.w / 2, y + 402,
        { size: 15, weight: 700, align: 'center', color: COLORS.hudDim });
    }
    const pulse = 0.75 + 0.25 * Math.sin(game.time * 3.4);
    ctx.save();
    ctx.globalAlpha = pulse;
    this.text('PRESS R OR ENTER TO FLY AGAIN', this.w / 2, y + h - 26,
      { size: 18, weight: 900, align: 'center', color: COLORS.hudCyan });
    ctx.restore();
  }
}
