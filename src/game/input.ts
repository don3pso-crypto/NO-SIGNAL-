import type { Controls } from "./drone";

const PREV = new Set(["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"]);

/** Keyboard + mouse, gamepad (mode 2) and on-screen sticks merged into one control frame */
export class Input {
  k = new Set<string>(); mx = 0; my = 0; locked = false; active = false; sens = 1;
  /** virtual stick used when pointer lock is unavailable */
  free = false; fx = 0; fy = 0; pad = false; touch = { lx: 0, ly: 0, rx: 0, ry: 0, on: false };
  onKey: (c: string) => void = () => {}; onUnlock: () => void = () => {};
  private off: (() => void)[] = [];
  private btn: boolean[] = [];
  c: Controls = { fwd: 0, side: 0, up: 0, yaw: 0, pitch: 0, roll: 0, thr: 0.5, mx: 0, my: 0, boost: false, analog: false };

  constructor(public el: HTMLElement) {
    const on = <E extends Event>(t: EventTarget, n: string, f: (e: E) => void, o?: AddEventListenerOptions) => { t.addEventListener(n, f as EventListener, o); this.off.push(() => t.removeEventListener(n, f as EventListener, o)); };
    on<KeyboardEvent>(window, "keydown", (e) => {
      if (e.repeat || e.ctrlKey || e.metaKey) return;
      if (this.active && PREV.has(e.code)) e.preventDefault();
      this.k.add(e.code);
      this.onKey(e.code);
    });
    on<KeyboardEvent>(window, "keyup", (e) => this.k.delete(e.code));
    on(window, "blur", () => this.k.clear());
    on<MouseEvent>(document, "mousemove", (e) => {
      if (!this.active) return;
      if (this.locked) { if (Math.abs(e.movementX) < 400 && Math.abs(e.movementY) < 400) { this.mx += e.movementX; this.my += e.movementY; } }
      else if (this.free) { const r = this.el.getBoundingClientRect(); this.fx = ((e.clientX - r.left) / r.width) * 2 - 1; this.fy = ((e.clientY - r.top) / r.height) * 2 - 1; }
    });
    on(document, "pointerlockchange", () => { const l = document.pointerLockElement === this.el; if (this.locked && !l && this.active) this.onUnlock(); this.locked = l; });
    on(document, "pointerlockerror", () => { this.free = true; });
  }
  async lock() {
    if (matchMedia("(pointer: coarse)").matches) return;
    if (!this.el.requestPointerLock) { this.free = true; return; }
    try {
      await (this.el.requestPointerLock() as unknown as Promise<void> | undefined);
      this.free = false;
    } catch { this.free = true; }
  }
  unlock() { if (document.pointerLockElement) document.exitPointerLock(); }

  read(dt: number, cine: boolean): Controls {
    const K = (a: string, b?: string) => (this.k.has(a) || (b !== undefined && this.k.has(b)) ? 1 : 0), c = this.c;
    c.fwd = K("KeyW", cine ? "ArrowUp" : undefined) - K("KeyS", cine ? "ArrowDown" : undefined);
    c.side = K("KeyD") - K("KeyA");
    c.up = K("Space") - K("ControlLeft", "KeyC");
    c.boost = !!K("ShiftLeft", "ShiftRight");
    c.yaw = cine ? K("KeyE", "ArrowRight") - K("KeyQ", "ArrowLeft") : K("KeyD") - K("KeyA");
    c.pitch = cine ? 0 : K("ArrowUp") - K("ArrowDown");
    c.roll = cine ? 0 : K("ArrowRight") - K("ArrowLeft");
    const s = 0.0021 * this.sens;
    c.mx = this.mx * s; c.my = this.my * s;
    this.mx = this.my = 0;
    c.analog = false;
    if (this.free && !this.locked && this.active) {
      const dz = (v: number) => (Math.abs(v) < 0.08 ? 0 : (v - Math.sign(v) * 0.08) / 0.92);
      if (cine) { c.mx += dz(this.fx) * Math.abs(dz(this.fx)) * 2.6 * dt; c.my += dz(this.fy) * Math.abs(dz(this.fy)) * 1.5 * dt; }
      else { c.roll = c.roll || dz(this.fx); c.pitch = c.pitch || -dz(this.fy); }
    }
    // gamepad, mode 2
    const g = navigator.getGamepads?.()?.find((p) => p && p.connected && p.axes.length >= 4);
    let L: [number, number, number, number] | null = null;
    if (g) {
      const d = (v: number) => (Math.abs(v) < 0.09 ? 0 : (v - Math.sign(v) * 0.09) / 0.91), a = g.axes;
      const any = Math.abs(d(a[0])) + Math.abs(d(a[1])) + Math.abs(d(a[2])) + Math.abs(d(a[3])) > 0.02 || g.buttons.some((b) => b.pressed);
      if (any) this.pad = true;
      if (this.pad) L = [d(a[0]), d(a[1]), d(a[2]), d(a[3])];
      c.boost = c.boost || !!g.buttons[5]?.pressed || (g.buttons[7]?.value ?? 0) > 0.4;
      const map: Record<number, string> = { 9: "Escape", 3: "KeyM", 2: "KeyP", 1: "KeyR", 0: "KeyF", 4: "KeyF" };
      for (const i in map) { const p = !!g.buttons[+i]?.pressed; if (p && !this.btn[+i]) this.onKey(map[i]); this.btn[+i] = p; }
    }
    if (this.touch.on) {
      c.analog = true;
      if (cine) { c.fwd = -this.touch.ly; c.side = this.touch.lx; c.yaw = this.touch.rx; c.mx += this.touch.rx * 0.05; c.my += this.touch.ry * 0.03; }
      else { c.roll = this.touch.lx; c.thr = 0.5 - this.touch.ly * 0.45; c.yaw = this.touch.rx; c.pitch = -this.touch.ry; }
      return c;
    }
    if (L) {
      const [lx, ly, rx, ry] = L;
      if (Math.abs(lx) + Math.abs(ly) + Math.abs(rx) + Math.abs(ry) > 0.02 || !cine) {
        c.analog = true;
        if (cine) { c.yaw += lx; c.up += -ly; c.fwd = c.fwd || -ry; c.side = c.side || rx; }
        else { c.yaw = c.yaw || lx; c.thr = 0.5 - ly * 0.5; c.pitch = c.pitch || -ry; c.roll = c.roll || rx; }
      }
    }
    return c;
  }
  dispose() { this.off.forEach((f) => f()); }
}
