// Keyboard and mouse input, normalised into one control state per frame.
//
// Keys are tracked by physical code (KeyW, ArrowUp, …) so the layout works on
// AZERTY and other keyboards. The mouse steers like a yoke: distance from the
// centre of the stage is pitch and bank, with a dead zone so the aeroplane
// sits still when the pointer is parked in the middle. One-shot actions
// (pause, mute, camera, restart, start) are queued as events the main loop
// drains, so a key press is never lost between frames.

import { clamp } from './util.js';

const PREVENT_DEFAULT = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space',
]);

export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.events = [];
    this.mouse = { x: 0, y: 0, active: false, down: false };
    this.touch = { active: false, x: 0, y: 0, id: null };
    this.anyGesture = false;

    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouse.down = false;
    });

    canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    canvas.addEventListener('pointerdown', (e) => {
      this.anyGesture = true;
      this.mouse.down = true;
      this.onPointerMove(e);
      this.events.push('pointer');
      canvas.setPointerCapture?.(e.pointerId);
    });
    canvas.addEventListener('pointerup', () => {
      this.mouse.down = false;
      this.touch.active = false;
      this.touch.id = null;
    });
    canvas.addEventListener('pointerleave', () => {
      this.mouse.active = false;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  onKeyDown(e) {
    this.anyGesture = true;
    if (PREVENT_DEFAULT.has(e.code)) e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
    switch (e.code) {
      case 'KeyP':
      case 'Escape':
        this.events.push('pause');
        break;
      case 'KeyM':
        this.events.push('mute');
        break;
      case 'KeyC':
        this.events.push('camera');
        break;
      case 'KeyR':
        this.events.push('restart');
        break;
      case 'Enter':
      case 'NumpadEnter':
        this.events.push('start');
        break;
      case 'KeyH':
        this.events.push('help');
        break;
      default:
        break;
    }
  }

  onPointerMove(e) {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    // Normalised -1..1 from the centre of the stage.
    this.mouse.x = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
    this.mouse.y = clamp(((e.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
    this.mouse.active = true;
    if (e.pointerType === 'touch') {
      this.touch.active = true;
      this.touch.x = this.mouse.x;
      this.touch.y = this.mouse.y;
      this.touch.id = e.pointerId;
    }
  }

  has(...codes) {
    return codes.some((code) => this.keys.has(code));
  }

  /** Drain queued one-shot events. */
  drainEvents() {
    const out = this.events;
    this.events = [];
    return out;
  }

  /**
   * The control state for this frame:
   *   pitch  -1 (nose down) .. 1 (nose up)
   *   roll   -1 (bank left) .. 1 (bank right)
   *   throttleDelta  -1..1 while a throttle key is held
   *   boost  boolean
   * Keyboard wins over mouse when both are used; the mouse only steers while
   * it is over the stage and meaningfully away from centre.
   */
  controls() {
    let pitch = 0;
    let roll = 0;
    if (this.has('ArrowUp')) pitch += 1;
    if (this.has('ArrowDown')) pitch -= 1;
    if (this.has('ArrowLeft', 'KeyA')) roll -= 1;
    if (this.has('ArrowRight', 'KeyD')) roll += 1;

    if (pitch === 0 && roll === 0 && this.mouse.active) {
      const dead = 0.12;
      const mx = Math.abs(this.mouse.x) < dead ? 0 : this.mouse.x;
      const my = Math.abs(this.mouse.y) < dead ? 0 : this.mouse.y;
      // Pointer above centre = climb, like pulling a yoke toward you is
      // inverted on a real stick; arcade players expect "point where to go".
      pitch = clamp(-my * 1.25, -1, 1);
      roll = clamp(mx * 1.35, -1, 1);
    }

    let throttleDelta = 0;
    if (this.has('KeyW', 'ShiftLeft', 'ShiftRight')) throttleDelta += 1;
    if (this.has('KeyS', 'ControlLeft', 'ControlRight')) throttleDelta -= 1;

    return {
      pitch,
      roll,
      throttleDelta,
      boost: this.has('Space') || (this.mouse.down && this.mouse.active),
      brake: this.has('KeyB'),
    };
  }
}
