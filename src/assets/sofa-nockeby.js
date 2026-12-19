// IKEA NOCKEBY 3-seat sofa with chaise longue: low, boxy, broad flat arms, loose seat and back cushions, short wooden legs.
// Origin: centre of the footprint on the floor. Front (seat side) faces +z. The chaise is on +x when chaise = 'derecha'
// (IKEA naming, seen from the front), on -x when 'izquierda'.
import { THREE, roundedBox, std, mesh, pbr } from './_kit.js';
import { fabric } from './_materials.js';

const T = 'escritorio/';
const DEG = Math.PI / 180;
const FABRIC_TILE = 0.27; // one texture tile = the 27 cm scan

// Woven upholstery (CC0 Poly Haven rough_linen scan: slub weave with real relief and yarn occlusion) from the shared
// library (_materials.js fabric 'upholstery'): colour from the param via tintFor, soft sheen at grazing angles like an
// off-white woven cover, and a different weave offset per cushion/panel so the repeat never lines up
// across seams.
function upholstery(color, w, h, seed) {
  return fabric('upholstery', color, { w, h, size: FABRIC_TILE, seed, normalScale: 0.8, sheen: 0.5, sheenRoughness: 0.6 });
}

export default {
  id: 'sofa-nockeby',
  name: 'Sofá IKEA NOCKEBY 3 plazas con chaise longue',
  group: 'muebles',
  dims: { w: 2.77, h: 0.85, d: 1.75 },
  sources: [
    'https://bemz.com/en-eu/products/NOC6 (funda NOCKEBY 3 plazas chaise derecha: ancho 277, fondo 175, alto 85 cm; 3 cojines de asiento y 3 de respaldo)',
    'https://bemz.com/products/NOC7 (versión con chaise a la izquierda)',
    'https://help.kavehome.com/hc/en-gb/articles/17162611888413 (derecha/izquierda = visto de frente)',
  ],
  notes:
    'Medido (fuentes): 277 × 175 × 85 cm, fondo del sofá 97 cm, asiento a 44 cm, fondo de asiento 60 cm, 3 cojines de asiento ' +
    '(2 en el sofá y 1 largo en la chaise) y 3 de respaldo sueltos. Estimado de fotos del producto: brazos anchos y planos (~20 cm) a ~62 cm, ' +
    'marco del respaldo a ~66 cm (los cojines llegan a 85), chaise de ~94 cm de ancho con su brazo, patas de madera de ~10 cm. ' +
    'Color de tela por defecto: blanco roto / crema ' +
    '(funda de tejido liso tipo lino; textura CC0 ambientCG Fabric036 + brillo "sheen").',
  params: {
    chaise: 'derecha',
    width: 2.77,
    depth: 0.97,
    chaiseDepth: 1.75,
    chaiseWidth: 0.94,
    height: 0.85,
    seatHeight: 0.44,
    armWidth: 0.2,
    armHeight: 0.62,
    backFrameHeight: 0.66,
    legHeight: 0.1,
    backTilt: 12,
    fabricColor: '#e9e3d6',
    legColor: '#b88d5f',
  },
  paramMeta: {
    chaise: { options: ['derecha', 'izquierda'] },
    width: { min: 2, max: 3.5, step: 0.01 },
    depth: { min: 0.8, max: 1.2, step: 0.01 },
    chaiseDepth: { min: 1.2, max: 2, step: 0.01 },
    chaiseWidth: { min: 0.7, max: 1.2, step: 0.01 },
    height: { min: 0.7, max: 1, step: 0.01 },
    seatHeight: { min: 0.35, max: 0.55, step: 0.01 },
    armWidth: { min: 0.08, max: 0.35, step: 0.01 },
    armHeight: { min: 0.45, max: 0.8, step: 0.01 },
    backFrameHeight: { min: 0.5, max: 0.85, step: 0.01 },
    legHeight: { min: 0.02, max: 0.2, step: 0.005 },
    backTilt: { min: 0, max: 30, step: 1 },
  },

  build(p) {
    const root = new THREE.Group();
    root.name = 'sofa-nockeby';
    const g = new THREE.Group(); // built with the chaise on +x, mirrored for 'izquierda'
    if (p.chaise === 'izquierda') g.scale.x = -1;
    root.add(g);

    const W = p.width, D = p.depth, Dc = Math.max(p.chaiseDepth, D + 0.2), cw = Math.min(p.chaiseWidth, W / 2);
    const aw = p.armWidth, legH = p.legHeight, seatH = p.seatHeight, H = p.height;
    const zb = -Dc / 2, zf = zb + D, zc = zb + Dc; // back, sofa front, chaise front
    const backT = 0.16, cushT = 0.13;
    const baseTop = Math.max(legH + 0.05, seatH - cushT);
    const wood = std(p.legColor, {
      roughness: 0.5,
      ...pbr({ normal: T + 'white_oak_veneer_nor_gl_1k.jpg' }, { repeat: [0.3, 0.6], normalScale: 0.4 }),
    });

    // a soft block spanning [x0,x1] × [y0,y1] × [z0,z1]
    let nBlock = 0;
    const block = (x0, x1, y0, y1, z0, z1, r, name) => {
      const w = x1 - x0, h = y1 - y0, d = z1 - z0;
      const m = mesh(roundedBox(w, h, d, r, 6), upholstery(p.fabricColor, Math.max(w, d), h, ++nBlock), name);
      m.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      g.add(m);
      return m;
    };

    // frame: base under the seats (sofa part + chaise extension), back, the two arms (the chaise's runs its full length)
    block(-W / 2 + aw - 0.01, W / 2 - aw + 0.01, legH, baseTop, zb + 0.02, zf, 0.02, 'base');
    block(W / 2 - cw, W / 2 - aw + 0.01, legH, baseTop, zf - 0.05, zc, 0.02, 'base-chaise');
    block(-W / 2, W / 2, legH, p.backFrameHeight, zb, zb + backT, 0.04, 'respaldo');
    block(-W / 2, -W / 2 + aw, legH, p.armHeight, zb, zf, 0.045, 'brazo');
    block(W / 2 - aw, W / 2, legH, p.armHeight, zb, zc, 0.045, 'brazo-chaise');

    // seat cushions: two on the sofa part, one long one on the chaise
    const sx0 = -W / 2 + aw, sx1 = W / 2 - cw, half = (sx1 - sx0) / 2;
    for (let i = 0; i < 2; i++) block(sx0 + i * half + 0.004, sx0 + (i + 1) * half - 0.004, baseTop, seatH, zb + backT, zf + 0.01, 0.05, 'cojin-asiento');
    block(sx1 + 0.004, W / 2 - aw - 0.002, baseTop, seatH, zb + backT, zc + 0.01, 0.05, 'cojin-chaise');

    // loose back cushions leaning on the back frame, one per seat
    const bt = 0.2, bh = H - seatH + 0.02;
    const backs = [[sx0, sx0 + half], [sx0 + half, sx1], [sx1, W / 2 - aw]];
    for (const [a, b] of backs) {
      const c = block(a + 0.006, b - 0.006, 0, bh, 0, bt, 0.07, 'cojin-respaldo');
      // pivot at the cushion's bottom-back edge so the tilt keeps it on the seat
      c.geometry.translate(0, bh / 2, bt / 2);
      c.position.set((a + b) / 2, seatH - 0.02, zb + backT - 0.01);
      c.rotation.x = -p.backTilt * DEG;
    }

    // short tapered wooden legs: four under the sofa part, two under the chaise's front
    const legs = [
      [-W / 2 + 0.07, zb + 0.07], [W / 2 - 0.07, zb + 0.07], [-W / 2 + 0.07, zf - 0.07],
      [W / 2 - cw + 0.07, zf - 0.07], [W / 2 - cw + 0.07, zc - 0.07], [W / 2 - 0.07, zc - 0.07],
    ];
    for (const [x, z] of legs) {
      const l = mesh(new THREE.CylinderGeometry(0.022, 0.017, legH, 24), wood, 'pata');
      l.position.set(x, legH / 2, z);
      g.add(l);
    }
    return root;
  },
};
