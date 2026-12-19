// Black desk mat (felt/PU), stitched edge.
import { THREE, std, mesh, pbr } from './_kit.js';

function roundedRectShape(w, d, r) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -d / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + d - r);
  s.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
  s.lineTo(x + r, y + d);
  s.quadraticCurveTo(x, y + d, x, y + d - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

export default {
  id: 'tapete-escritorio',
  name: 'Tapete de escritorio',
  group: 'muebles',
  dims: { w: 0.9, h: 0.003, d: 0.4 },
  sources: ['Formato estándar de tapete de escritorio: 900 × 400 × 3 mm (fieltro / PU).'],
  notes:
    'Tamaño del formato estándar 900×400×3 mm (cubre el área del teclado y el mouse en un escritorio de ~1.4 m). Color negro mate.',
  params: {
    width: 0.9,
    depth: 0.4,
    thickness: 0.003,
    color: '#111214',
    stitching: true,
  },
  paramMeta: {
    width: { min: 0.6, max: 1.4, step: 0.01 },
    depth: { min: 0.25, max: 0.7, step: 0.01 },
    thickness: { min: 0.001, max: 0.006, step: 0.0005 },
  },

  build(p) {
    const g = new THREE.Group();
    g.name = 'tapete-escritorio';
    const r = 0.012;
    const geo = new THREE.ExtrudeGeometry(roundedRectShape(p.width, p.depth, r), {
      depth: p.thickness,
      bevelEnabled: true,
      bevelThickness: p.thickness * 0.3,
      bevelSize: p.thickness * 0.3,
      bevelSegments: 2,
      curveSegments: 6,
    });
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, p.thickness * 0.3, 0);
    // Felt micro-texture: CC0 ambientCG Fabric034 normal + roughness (ExtrudeGeometry UVs are in metres → 1 / tile)
    const felt = pbr({ normal: 'escritorio/fabric034_nor_gl_1k.jpg', rough: 'escritorio/fabric034_rough_1k.jpg' },
      { repeat: 1 / 0.12, normalScale: 0.8 });
    const mat = mesh(geo, std(p.color, { roughness: 1, ...felt }), 'mat');
    g.add(mat);

    if (p.stitching) {
      const inset = 0.004;
      const sh = roundedRectShape(p.width - inset * 2, p.depth - inset * 2, r - inset);
      const pts = sh.getPoints(8).map((v) => new THREE.Vector3(v.x, p.thickness * 1.3 + 0.0002, -v.y));
      const line = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineBasicMaterial({ color: '#2a2b2e' })
      );
      line.name = 'stitching';
      g.add(line);
    }
    return g;
  },
};
