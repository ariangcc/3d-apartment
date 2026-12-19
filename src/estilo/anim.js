// Tiny animation kit: easings, a damped spring and squash & stretch with volume preservation.
// Cartoon timing lives here: fast anticipation, snappy action, springy overshoot on settle.

export const clamp01 = (x) => Math.min(Math.max(x, 0), 1);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

export const ease = {
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inQuad: (t) => t * t,
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  // overshoots past 1 then settles: the "pop" of most Nintendo UI and props
  outBack: (t, s = 1.9) => 1 + (s + 1) * Math.pow(t - 1, 3) + s * Math.pow(t - 1, 2),
  outElastic: (t) => (t <= 0 ? 0 : t >= 1 ? 1 : Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * (2 * Math.PI) / 3) + 1),
};

// Damped spring (semi-implicit Euler, sub-stepped so big frame gaps stay stable).
// Underdamped by default: it overshoots and wobbles, which reads as "elastic" and alive.
export class Spring {
  constructor(stiffness = 220, damping = 11, x = 0) {
    this.k = stiffness; this.d = damping; this.x = x; this.v = 0; this.target = x;
  }
  kick(v) { this.v += v; return this; }
  step(dt) {
    const n = Math.ceil(dt / (1 / 240));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (-this.k * (this.x - this.target) - this.d * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

// s > 0 stretches along Y, s < 0 squashes; X/Z compensate so the volume stays constant.
export function squash(obj, s, base = 1) {
  const y = Math.max(1 + s, 0.2);
  const xz = 1 / Math.sqrt(y);
  obj.scale.set(base * xz, base * y, base * xz);
}

// Quadratic bezier for flight arcs.
export function bezier(out, a, b, c, t) {
  const u = 1 - t;
  return out.set(
    u * u * a.x + 2 * u * t * b.x + t * t * c.x,
    u * u * a.y + 2 * u * t * b.y + t * t * c.y,
    u * u * a.z + 2 * u * t * b.z + t * t * c.z,
  );
}
