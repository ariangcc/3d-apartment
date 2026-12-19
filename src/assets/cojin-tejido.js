// Square throw pillow in a chunky "popcorn" chenille knit: rows of soft bobbles stacked in columns (vertical ribs), with a velvety
// sheen. A plump square with pinched corners (the edges pull in between them, like a filled cover). Colour presets:
// camel, cream, olive brown.
// Origin: centre of the bottom edge, on the surface it rests on (the seat). Front faces +z; `lean` tips the top back
// (towards -z) about the bottom edge, as when it leans on the sofa's back cushions.
import { THREE, mesh, phys, canvasTexture } from './_kit.js';

const DEG = Math.PI / 180;
const TILE = 0.12; // one knit tile: 4 bobbles across × 5 rows (bobble ≈ 3 × 2.4 cm)

// Grey-scale knit relief, shared by the colour shading and the bump map. Cached.
let knit = null;
function knitTextures() {
  if (knit) return knit;
  const draw = (bump) => (g, w, h) => {
    g.fillStyle = bump ? '#1a1a1a' : '#b4b4b4';
    g.fillRect(0, 0, w, h);
    const cols = 4, rows = 5, bw = w / cols, bh = h / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = -1; c <= cols; c++) {
        const cx = (c + 0.5 + (r % 2) * 0.12) * bw, cy = (r + 0.5) * bh; // nearly aligned columns: vertical ribs
        const gr = g.createRadialGradient(cx - bw * 0.1, cy - bh * 0.15, 1, cx, cy, bw * 0.5);
        if (bump) { gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.7, '#8a8a8a'); gr.addColorStop(1, 'rgba(26,26,26,0)'); }
        else { gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.6, '#ececec'); gr.addColorStop(1, 'rgba(180,180,180,0)'); }
        g.fillStyle = gr;
        g.beginPath();
        g.ellipse(cx, cy, bw * 0.48, bh * 0.46, 0, 0, Math.PI * 2);
        g.fill();
        // the chenille yarn's twist: a few soft strokes across each bobble
        g.strokeStyle = bump ? 'rgba(0,0,0,0.18)' : 'rgba(0,0,0,0.04)';
        g.lineWidth = 1.5;
        for (let k = -1; k <= 1; k++) {
          g.beginPath();
          g.moveTo(cx - bw * 0.3, cy + k * bh * 0.18 - bh * 0.05);
          g.quadraticCurveTo(cx, cy + k * bh * 0.18 + bh * 0.06, cx + bw * 0.3, cy + k * bh * 0.18 - bh * 0.05);
          g.stroke();
        }
      }
    }
  };
  const map = canvasTexture(256, 256, draw(false));
  const bump = canvasTexture(256, 256, draw(true), { srgb: false });
  for (const t of [map, bump]) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  knit = { map, bump };
  return knit;
}

export default {
  id: 'cojin-tejido',
  name: 'Cojín cuadrado de tejido chenille "popcorn"',
  group: 'objetos',
  dims: { w: 0.45, h: 0.45, d: 0.15 },
  sources: [
    'Cojín de punto chenille "popcorn" genérico (tipo de producto común): cuadrado, tejido grueso de bolitas; en camel, crema y marrón oliva',
  ],
  notes:
    'Medida estándar: cojín de 18" (45 × 45 cm), ~15 cm de grosor lleno, esquinas en ' +
    'punta. Tejido chenille en filas de bolitas (bolita ~3 × 2.4 cm, en columnas), con brillo aterciopelado. Textura procedural (sin archivos). Colores ' +
    'de referencia: camel #b08d6c, crema #ddd0b8, oliva #6a5934.',
  params: {
    size: 0.45,
    thickness: 0.15,
    color: '#b08d6c',
    lean: 15,
    tiltZ: 0,
    pinch: 0.06,
    knitDepth: 1,
  },
  paramMeta: {
    size: { min: 0.3, max: 0.65, step: 0.005 },
    thickness: { min: 0.06, max: 0.25, step: 0.005 },
    lean: { min: 0, max: 40, step: 1 },
    tiltZ: { min: -20, max: 20, step: 1 },
    pinch: { min: 0, max: 0.15, step: 0.005 },
    knitDepth: { min: 0, max: 3, step: 0.05 },
  },

  build(p) {
    const root = new THREE.Group();
    root.name = 'cojin-tejido';
    const S = p.size, hs = S / 2, T = p.thickness;

    // front and back skins on one grid: z = ±T/2 · puff(u, v), corners pinched, edges drawn in between the corners
    const N = 28;
    const front = new THREE.PlaneGeometry(S, S, N, N);
    const back = front.clone();
    const shape = (geo, sgn) => {
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i);
        const u = x / hs, v = y / hs;
        const puff = Math.sqrt(Math.max(0, (1 - u ** 4) * (1 - v ** 4)));
        // pull the edges in towards the middle of each side (corners stay out)
        const px = x * (1 - p.pinch * (1 - v * v)), py = y * (1 - p.pinch * (1 - u * u));
        pos.setXYZ(i, px, py + hs, sgn * (T / 2) * puff);
      }
      if (sgn < 0) geo.scale(-1, 1, 1); // mirror so the back skin faces -z
      geo.computeVertexNormals();
    };
    shape(front, 1);
    shape(back, -1);

    const k = knitTextures();
    const rep = S / TILE;
    const map = k.map.clone(), bump = k.bump.clone();
    for (const t of [map, bump]) { t.repeat.set(rep, rep); t.needsUpdate = true; }
    const base = new THREE.Color(p.color);
    const mat = phys(p.color, {
      map,
      bumpMap: bump,
      bumpScale: 1.6 * p.knitDepth,
      roughness: 0.92,
      sheen: 1,
      sheenRoughness: 0.55,
      sheenColor: base.clone().lerp(new THREE.Color('#ffffff'), 0.35),
    });
    const tilt = new THREE.Group();
    tilt.add(mesh(front, mat, 'cojin-frente'), mesh(back, mat, 'cojin-dorso'));
    // seam: a thin piped edge where the two skins meet (an outline of the pinched square)
    const seamPts = [];
    for (let i = 0; i <= 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      // superellipse square with the same edge pinch
      const u = Math.sign(c) * Math.abs(c) ** 0.25, v = Math.sign(s) * Math.abs(s) ** 0.25;
      seamPts.push(new THREE.Vector3(hs * u * (1 - p.pinch * (1 - v * v)), hs + hs * v * (1 - p.pinch * (1 - u * u)), 0));
    }
    const seam = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(seamPts, true), 96, 0.006, 6, true);
    tilt.add(mesh(seam, mat, 'cojin-costura'));
    // rest on the bottom edge, lean back, then a little sideways tilt
    tilt.rotation.x = -p.lean * DEG;
    tilt.position.z = (T / 2) * Math.sin(p.lean * DEG) * 0.5;
    const side = new THREE.Group(); // sideways tilt about the bottom edge's centre, kept inside the asset
    side.rotation.z = p.tiltZ * DEG;
    side.add(tilt);
    root.add(side);
    return root;
  },
};
