// Scale references for the dark room: a 1.70 m person and a vertical ruler with cm ticks.
import * as THREE from 'three';

const MODEL_H = 1.63; // the height the figure's proportions below are written for

export function humanFigure(height = 1.7) {
  const g = new THREE.Group();
  g.name = 'persona';
  const k = height / MODEL_H;
  const mat = new THREE.MeshStandardMaterial({ color: '#3a3e46', roughness: 0.8 });
  const cap = (r, len, x, y, z = 0, rz = 0) => {
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(r * k, len * k, 6, 14), mat);
    m.position.set(x * k, y * k, z * k);
    m.rotation.z = rz;
    m.castShadow = true;
    g.add(m);
  };
  cap(0.06, 0.66, -0.085, 0.39);           // legs
  cap(0.06, 0.66, 0.085, 0.39);
  cap(0.15, 0.36, 0, 1.12, 0);             // torso
  cap(0.042, 0.56, -0.21, 1.06, 0, 0.06);  // arms
  cap(0.042, 0.56, 0.21, 1.06, 0, -0.06);
  cap(0.05, 0.05, 0, 1.43);                // neck
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.1 * k, 20, 14), mat);
  head.scale.y = 1.15;
  head.position.y = (MODEL_H - 0.115) * k;
  head.castShadow = true;
  g.add(head);
  return g;
}

export function ruler(h = 1) {
  const g = new THREE.Group();
  g.name = 'regla';
  const c = document.createElement('canvas');
  c.width = 64; c.height = 1024;
  const x = c.getContext('2d');
  x.fillStyle = '#e9c46a'; x.fillRect(0, 0, 64, 1024);
  x.fillStyle = '#1b1b1b';
  const cmCount = Math.round(h * 100);
  x.font = 'bold 18px sans-serif';
  for (let i = 0; i <= cmCount; i++) {
    const y = 1024 - (i / cmCount) * 1024;
    const len = i % 10 === 0 ? 40 : i % 5 === 0 ? 26 : 14;
    x.fillRect(0, y - 1, len, 2);
    if (i % 10 === 0 && i > 0 && i < cmCount && cmCount <= 300) x.fillText(String(i), 34, y + 7);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.03, h, 0.004), new THREE.MeshStandardMaterial({ map: t, roughness: 0.6 }));
  m.position.y = h / 2;
  g.add(m);
  return g;
}
