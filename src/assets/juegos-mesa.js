// Board game boxes for a shelf's open cubbies: generic boxes of our own design, no real game, brand or title.
// Each lid is drawn on a canvas from a seed: a solid colour with an abstract board-game motif (a hex map, dice, a
// row of meeples, a fan of cards, a track of squares, islands on a sea) and a blank title band; the sides a darker
// shade with a stripe. One entry fills one cubby (`bahia` picks a stack); the stacks stay under 13 cm, the cubbies'
// clear height. Origin: the cubby floor's centre; front (the openings) faces +z.
import { THREE, mesh, canvasTexture } from './_kit.js';

const PALETTES = [
  ['#c8423a', '#f2e3c6', '#2b2321'], ['#2f6f8f', '#f4d58d', '#13242e'], ['#3e7a4b', '#efe6cf', '#1c2a1f'],
  ['#e0a43a', '#3a2a1c', '#fff4dc'], ['#6a4c93', '#f1e3ff', '#221a2e'], ['#1f2a44', '#e85d4a', '#f3efe6'],
  ['#d9d2c0', '#a8452c', '#2a2a2a'], ['#0f6b63', '#f6c445', '#0b1f1d'],
];
const MOTIFS = ['hex', 'dice', 'meeples', 'cards', 'track', 'islands'];

function seeded(seed) {
  let s = (seed * 9301 + 49297) % 233280 || 1;
  return () => (s = (s * 9301 + 49297) % 233280) / 233280;
}

function meeple(g, x, y, s) {
  g.beginPath();
  g.arc(x, y - s * 0.55, s * 0.22, 0, Math.PI * 2);
  g.moveTo(x - s * 0.5, y + s * 0.5);
  g.lineTo(x - s * 0.18, y - s * 0.05); g.lineTo(x - s * 0.55, y - s * 0.12); g.lineTo(x - s * 0.5, y - s * 0.3);
  g.lineTo(x + s * 0.5, y - s * 0.3); g.lineTo(x + s * 0.55, y - s * 0.12); g.lineTo(x + s * 0.18, y - s * 0.05);
  g.lineTo(x + s * 0.5, y + s * 0.5); g.lineTo(x + s * 0.1, y + s * 0.5); g.lineTo(x, y + s * 0.2); g.lineTo(x - s * 0.1, y + s * 0.5);
  g.closePath(); g.fill();
}

// the lid: w × h px, the box's top in proportion
function drawLid(g, w, h, [bg, fg, ink], motif, rnd) {
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  const m = Math.min(w, h);
  g.save();
  g.fillStyle = fg; g.strokeStyle = fg; g.lineWidth = m * 0.012;
  if (motif === 'hex') {
    const r = m * 0.09;
    for (let row = 0; row < 7; row++) for (let col = 0; col < 7; col++) {
      const cx = w * 0.5 + (col - 3) * r * 1.75 + (row % 2) * r * 0.87, cy = h * 0.55 + (row - 3) * r * 1.5;
      if (Math.hypot(cx - w / 2, cy - h * 0.55) > m * 0.36) continue;
      g.beginPath();
      for (let k = 0; k < 6; k++) { const a = Math.PI / 6 + (k * Math.PI) / 3; g.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a)); }
      g.closePath();
      g.globalAlpha = 0.35 + rnd() * 0.65; g.fill(); g.globalAlpha = 1;
      g.strokeStyle = bg; g.stroke();
    }
  } else if (motif === 'dice') {
    for (let k = 0; k < 2; k++) {
      const s = m * 0.28, x = w * (0.36 + k * 0.28) - s / 2, y = h * (0.5 + (k ? 0.08 : -0.04)) - s / 2;
      g.save(); g.translate(x + s / 2, y + s / 2); g.rotate((k ? 0.3 : -0.2)); g.fillStyle = fg;
      g.beginPath(); g.roundRect(-s / 2, -s / 2, s, s, s * 0.18); g.fill();
      g.fillStyle = ink; const n = k ? 5 : 3, p = s * 0.27, r = s * 0.08;
      const pips = { 3: [[-1, -1], [0, 0], [1, 1]], 5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]] }[n];
      for (const [a, b] of pips) { g.beginPath(); g.arc(a * p, b * p, r, 0, Math.PI * 2); g.fill(); }
      g.restore();
    }
  } else if (motif === 'meeples') {
    const cols = [fg, ink, '#ffffff', fg];
    for (let k = 0; k < 4; k++) { g.fillStyle = cols[k]; meeple(g, w * (0.2 + k * 0.2), h * 0.56, m * 0.17); }
  } else if (motif === 'cards') {
    for (let k = -2; k <= 2; k++) {
      g.save(); g.translate(w / 2, h * 0.82); g.rotate(k * 0.22);
      g.fillStyle = k % 2 ? fg : '#fbf8f0'; g.strokeStyle = ink; g.lineWidth = m * 0.008;
      g.beginPath(); g.roundRect(-m * 0.12, -m * 0.55, m * 0.24, m * 0.36, m * 0.02); g.fill(); g.stroke();
      g.fillStyle = ink; g.beginPath(); g.arc(0, -m * 0.37, m * 0.04, 0, Math.PI * 2); g.fill();
      g.restore();
    }
  } else if (motif === 'track') {
    const s = m * 0.085;
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2, x = w / 2 + Math.cos(a) * w * 0.32, y = h * 0.55 + Math.sin(a) * h * 0.3;
      g.fillStyle = k % 3 === 0 ? ink : fg; g.fillRect(x - s / 2, y - s / 2, s, s);
    }
    g.fillStyle = fg; g.beginPath(); g.arc(w / 2, h * 0.55, m * 0.12, 0, Math.PI * 2); g.fill();
  } else {
    g.fillStyle = fg;
    for (let k = 0; k < 5; k++) {
      const x = w * (0.18 + rnd() * 0.64), y = h * (0.35 + rnd() * 0.45), r = m * (0.05 + rnd() * 0.09);
      g.beginPath();
      for (let a = 0; a < Math.PI * 2; a += 0.5) g.lineTo(x + Math.cos(a) * r * (0.75 + rnd() * 0.4), y + Math.sin(a) * r * (0.75 + rnd() * 0.4));
      g.closePath(); g.fill();
    }
    g.strokeStyle = ink; g.setLineDash([m * 0.02, m * 0.02]); g.beginPath(); g.moveTo(w * 0.15, h * 0.8); g.bezierCurveTo(w * 0.4, h * 0.4, w * 0.6, h * 0.9, w * 0.85, h * 0.4); g.stroke();
  }
  g.restore();
  // the title band: blank blocks, no letters
  g.fillStyle = ink; g.fillRect(w * 0.08, h * 0.07, w * 0.84, h * 0.14);
  g.fillStyle = fg; g.fillRect(w * 0.14, h * 0.115, w * (0.3 + rnd() * 0.3), h * 0.05);
  // a worn edge
  g.strokeStyle = 'rgba(0,0,0,.25)'; g.lineWidth = m * 0.02; g.strokeRect(0, 0, w, h);
}

function drawSide(g, w, h, [bg, fg, ink]) {
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(0,0,0,.28)'; g.fillRect(0, 0, w, h);
  g.fillStyle = fg; g.fillRect(0, h * 0.35, w, h * 0.12);
  g.fillStyle = ink; g.fillRect(w * 0.06, h * 0.6, w * 0.25, h * 0.14);
}

function box(dims, seed) {
  const [w, h, d] = dims, rnd = seeded(seed);
  const pal = PALETTES[Math.floor(rnd() * PALETTES.length)];
  const motif = MOTIFS[Math.floor(rnd() * MOTIFS.length)];
  const px = 512, lidH = Math.round((px * d) / w);
  const lid = canvasTexture(px, lidH, (g, cw, ch) => drawLid(g, cw, ch, pal, motif, rnd), { scale: 0.5 }); // small boxes, never close
  const sideX = canvasTexture(256, Math.max(16, Math.round((256 * h) / d)), (g, cw, ch) => drawSide(g, cw, ch, pal));
  const sideZ = canvasTexture(256, Math.max(16, Math.round((256 * h) / w)), (g, cw, ch) => drawSide(g, cw, ch, pal));
  const mat = (map) => new THREE.MeshStandardMaterial({ map, roughness: 0.75 });
  const bottom = new THREE.MeshStandardMaterial({ color: '#cfc6b4', roughness: 0.9 });
  const sx = mat(sideX), sz = mat(sideZ);
  // BoxGeometry face order: +x, -x, +y, -y, +z, -z
  const m = mesh(new THREE.BoxGeometry(w, h, d), [sx, sx, mat(lid), bottom, sz, sz], 'caja-juego');
  return m;
}

// box sizes in metres (w along the cubby, h tall, d deep). Each stack bottom to top, largest first, squared up:
// the boxes share the stack's centre line along the cubby and their backs line up against the cubby's back
// (BACK, metres behind the cubby's centre). A stack entry: [x of its centre line, sizes…]
const SIZES = {
  grande: [0.296, 0.072, 0.296], mediana: [0.27, 0.06, 0.19], larga: [0.32, 0.05, 0.21], chica: [0.2, 0.045, 0.14], cartas: [0.13, 0.04, 0.095],
};
const BACK = 0.17;
// (e.g. a cubby 42 cm wide, 14 cm clear; every stack stays under 13.5 cm and inside the cubby's width)
const STACKS = [
  [[0, 'grande', 'mediana']],
  [[0, 'larga', 'chica', 'cartas']],
  [[0.065, 'mediana', 'chica'], [-0.145, 'cartas', 'cartas']],
];

export default {
  id: 'juegos-mesa',
  name: 'Juegos de mesa (cajas genéricas)',
  group: 'decoracion',
  dims: { w: 0.42, h: 0.13, d: 0.38 },
  sources: ['Diseño propio: cajas de juego genéricas, sin marcas, títulos ni arte de juegos reales.'],
  notes: 'Pilas para nichos abiertos de una repisa (p. ej. 42 × 40 × 14 cm cada uno). Tapas dibujadas en canvas desde una semilla.',
  params: { bahia: 0, semilla: 1 },
  paramMeta: { bahia: { min: 0, max: 2, step: 1 }, semilla: { min: 1, max: 99, step: 1 } },
  build(p) {
    const root = new THREE.Group();
    const stacks = STACKS[Math.round(p.bahia) % STACKS.length];
    let n = 0;
    for (const [x, ...stack] of stacks) {
      let y = 0;
      for (const size of stack) {
        const dims = SIZES[size];
        const b = box(dims, p.semilla * 31 + p.bahia * 7 + n++);
        b.position.set(x, y + dims[1] / 2, -BACK + dims[2] / 2);
        y += dims[1];
        root.add(b);
      }
    }
    return root;
  },
};
