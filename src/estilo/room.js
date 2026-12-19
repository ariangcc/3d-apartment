import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { toon, part } from './toon.js';
import { Spring, squash, ease, clamp01, lerp } from './anim.js';

// The cozy corner: a thick wall with a chunky window, curtains, and a sill with a lamp, a plant and a mug on books.
// Every prop is built from a handful of fat, bevelled primitives (shape language: round, soft, slightly oversized).

export const OPENING = { x0: -1, x1: 1, y0: 0.95, y1: 2.35, wall: 0.3 };
export const SILL_Y = 0.95; // top of the inside sill
export const LEDGE = { y: 1.0, z: -0.55 }; // top of the outside ledge, where the bird and the rain land

const PALETTE = {
  wall: 0xffd99a, panel: 0xe9a15b, trim: 0xfff4e0, frame: 0x2f7cf0, sill: 0xd98545,
  curtain: 0xff5a5f, brass: 0xffc23d, lampBase: 0x1fa58f, shade: 0xffd23f,
  mug: 0xf2443a, mugBand: 0xfff3dc, coffee: 0x6b3a1f, bookA: 0x4cc35a, bookB: 0xffc93c, bookC: 0x8f6bf0,
  pot: 0xf07a3a, potBand: 0x2f7cf0, soil: 0x5a3420, leaf: 0x55c94a, petal: 0xff7eb9, pistil: 0xffd23f,
};

const rbox = (w, h, d, r = 0.02, seg = 3) => new RoundedBoxGeometry(w, h, d, seg, Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3));
const lathe = (pts, seg = 40) => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), seg);

export function createRoom() {
  const group = new THREE.Group();
  const pickables = [];
  const { x0, x1, y0, y1, wall } = OPENING;

  // ---- wall: four blocks around the opening; wallpaper stripes and a wainscot are painted in the shader ----
  const wallMat = toon(PALETTE.wall, {
    rim: 0,
    patchKey: 'wall',
    patch(s) {
      s.vertexShader = 'varying vec3 vWPos;\n' + s.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.)).xyz;');
      s.fragmentShader = 'varying vec3 vWPos;\n' + s.fragmentShader.replace('#include <color_fragment>', /* glsl */ `
        #include <color_fragment>
        {
          float stripe = smoothstep(.47, .5, abs(fract(vWPos.x * 4.) - .5));
          float dots = smoothstep(.07, .055, length(fract(vWPos.xy * vec2(4., 4.) + vec2(.25, .5)) - .5));
          diffuseColor.rgb *= 1. - .05 * stripe;
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1., .93, .78), dots * .55);
          float panel = step(vWPos.y, .62) * step(-.01, vWPos.z);
          float groove = smoothstep(.46, .5, abs(fract(vWPos.x * 3.) - .5));
          vec3 wood = vec3(.82, .45, .2) * (1. - .25 * groove);
          diffuseColor.rgb = mix(diffuseColor.rgb, wood, panel);
          float rail = smoothstep(.6, .61, vWPos.y) * smoothstep(.68, .67, vWPos.y) * step(-.01, vWPos.z);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1., .96, .88), rail);
        }`);
    },
  });
  const block = (xa, xb, ya, yb) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(xb - xa, yb - ya, wall), wallMat);
    m.position.set((xa + xb) / 2, (ya + yb) / 2, -wall / 2);
    m.receiveShadow = true;
    group.add(m);
  };
  block(-6, x0, -2, 6); block(x1, 6, -2, 6); block(x0, x1, y1, 6); block(x0, x1, -2, y0);

  // ---- casing (chunky trim around the opening) ----
  const trimMat = toon(PALETTE.trim, { rim: 0.6 });
  const add = (mesh, x, y, z) => { mesh.position.set(x, y, z); group.add(mesh); return mesh; };
  const tw = 0.13;
  add(part(rbox(tw, y1 - y0 + tw * 2, 0.07, 0.03), trimMat), x0 - tw / 2 + 0.01, (y0 + y1) / 2, 0.03);
  add(part(rbox(tw, y1 - y0 + tw * 2, 0.07, 0.03), trimMat), x1 + tw / 2 - 0.01, (y0 + y1) / 2, 0.03);
  add(part(rbox(x1 - x0 + tw * 2 + 0.06, tw, 0.08, 0.035), trimMat), 0, y1 + tw / 2 - 0.01, 0.035);

  // ---- sash: fat rails, set back in the opening ----
  const frameMat = toon(PALETTE.frame, { spec: 0.6 });
  const fz = -0.17, ft = 0.075, fd = 0.08;
  const rail = (w, h, x, y) => add(part(rbox(w, h, fd, 0.025), frameMat, { outline: 0.003 }), x, y, fz);
  rail(x1 - x0, ft, 0, y0 + ft / 2);
  rail(x1 - x0, ft, 0, y1 - ft / 2);
  rail(ft, y1 - y0, x0 + ft / 2, (y0 + y1) / 2);
  rail(ft, y1 - y0, x1 - ft / 2, (y0 + y1) / 2);
  rail(ft * 0.8, y1 - y0, 0, (y0 + y1) / 2);
  rail(x1 - x0, ft * 0.8, 0, y0 + (y1 - y0) * 0.5);

  // glass: barely tinted, with the two cartoon highlight streaks every kid draws on a window
  const glassMat = new THREE.MeshBasicMaterial({ color: 0xbfe9ff, transparent: true, opacity: 0.07, depthWrite: false });
  add(new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, y1 - y0), glassMat), 0, (y0 + y1) / 2, fz - 0.005);
  const shineMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, depthWrite: false });
  const streak = (w, x, y) => {
    const s = new THREE.Shape();
    s.moveTo(-w / 2, -0.25); s.lineTo(w / 2, -0.25); s.lineTo(w / 2 + 0.22, 0.25); s.lineTo(-w / 2 + 0.22, 0.25);
    return add(new THREE.Mesh(new THREE.ShapeGeometry(s), shineMat), x, y, fz + 0.001);
  };
  for (const [px, py] of [[-0.55, 2.0], [0.45, 2.0], [-0.55, 1.3], [0.45, 1.3]]) {
    streak(0.07, px, py); streak(0.025, px + 0.11, py);
  }

  // ---- sill ----
  const sillMat = toon(PALETTE.sill, { spec: 0.25 });
  add(part(rbox(2.5, 0.07, 0.46, 0.03), sillMat), 0, SILL_Y - 0.035, 0.06);
  add(part(rbox(2.2, 0.09, 0.05, 0.02), sillMat), 0, SILL_Y - 0.115, 0.06);
  // outside ledge (seen through the glass)
  const ledgeMat = toon(0xd8d2c6, { rim: 0.5 });
  add(part(rbox(2.3, 0.06, 0.5, 0.025), ledgeMat, { outline: 0.002 }), 0, LEDGE.y - 0.03, -0.48);

  // ---- curtains: rows of fat capsules read as soft folds ----
  const curtainMat = toon(PALETTE.curtain, { rim: 1 });
  const curtainMat2 = toon(0xe94550, { rim: 1 });
  const curtains = [];
  for (const side of [-1, 1]) {
    const g = new THREE.Group();
    g.position.set(side * 1.3, 2.62, 0.16);
    for (let i = 0; i < 4; i++) {
      const len = 1.75 - i * 0.03 - (side < 0 ? 0 : 0.02);
      const c = part(new THREE.CapsuleGeometry(0.075, len, 6, 14), i % 2 ? curtainMat2 : curtainMat, { outline: 0.003 });
      c.position.set(side * (i * 0.105 - 0.16), -len / 2 - 0.02, (i % 2) * 0.03);
      g.add(c);
    }
    // tie-back band
    const band = part(new THREE.TorusGeometry(0.2, 0.025, 8, 24), toon(PALETTE.brass, { spec: 0.8 }), { outline: 0.002 });
    band.rotation.x = Math.PI / 2; band.scale.set(1, 0.45, 1); band.position.set(0, -1.15, 0.01);
    g.add(band);
    group.add(g);
    curtains.push(g);
  }
  const rod = add(part(new THREE.CylinderGeometry(0.025, 0.025, 3.1, 14), toon(PALETTE.brass, { spec: 0.9 }), { outline: 0.002 }), 0, 2.64, 0.17);
  rod.rotation.z = Math.PI / 2;
  for (const s of [-1, 1]) add(part(new THREE.SphereGeometry(0.055, 18, 12), toon(PALETTE.brass, { spec: 0.9 }), { outline: 0.002 }), s * 1.58, 2.64, 0.17);

  // ---- props ----
  const lamp = createLamp(); lamp.group.position.set(-0.8, SILL_Y, 0.1); group.add(lamp.group);
  pickables.push({ object: lamp.group, onPick: () => lamp.poke() });

  const plant = createPlant(); plant.group.position.set(-0.32, SILL_Y, 0.12); group.add(plant.group);
  pickables.push({ object: plant.group, onPick: () => plant.poke() });

  const books = new THREE.Group();
  books.position.set(0.62, SILL_Y, 0.1);
  const bA = part(rbox(0.3, 0.05, 0.21, 0.015), toon(PALETTE.bookA)); bA.position.y = 0.025; bA.rotation.y = 0.12;
  const bB = part(rbox(0.26, 0.045, 0.19, 0.015), toon(PALETTE.bookB)); bB.position.y = 0.072; bB.rotation.y = -0.1;
  const bC = part(rbox(0.22, 0.04, 0.17, 0.014), toon(PALETTE.bookC)); bC.position.y = 0.114; bC.rotation.y = 0.05;
  books.add(bA, bB, bC);
  group.add(books);

  const mug = createMug(); mug.group.position.set(0.62, SILL_Y + 0.134, 0.1); mug.group.rotation.y = -0.5; group.add(mug.group);
  pickables.push({ object: mug.group, onPick: () => mug.poke() });

  return {
    group,
    pickables,
    lamp,
    update(dt, t, env) {
      lamp.update(dt, t, env);
      plant.update(dt, t);
      mug.update(dt, t);
      // curtains sway a touch, as if there were a draught
      curtains.forEach((c, i) => { c.rotation.z = Math.sin(t * 0.9 + i * 2) * 0.012; });
    },
  };
}

// A mushroom lamp. Click it: it hops, squashes, and toggles.
function createLamp() {
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const base = part(lathe([[0, 0], [0.08, 0], [0.09, 0.012], [0.088, 0.03], [0.05, 0.045], [0, 0.048]], 32), toon(PALETTE.lampBase, { spec: 0.6 }));
  const stem = part(new THREE.CylinderGeometry(0.014, 0.018, 0.2, 12), toon(PALETTE.trim));
  stem.position.y = 0.14;
  const shadeMat = toon(PALETTE.shade, { emissive: 0xffb03a, emissiveIntensity: 0, rim: 0.8 });
  const shade = part(lathe([[0.15, 0], [0.155, 0.012], [0.13, 0.06], [0.085, 0.1], [0.03, 0.118], [0, 0.12]], 40), shadeMat);
  shade.position.y = 0.2;
  const bulbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.85, 0.55) });
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.045, 20, 14), bulbMat);
  bulb.position.y = 0.205;
  // polka dots on the shade
  const dotMat = toon(0xfff4e0, { rim: 0 });
  for (let i = 0; i < 7; i++) {
    const a = i / 7 * Math.PI * 2 + 0.3, r = 0.118, y = 0.255;
    const d = new THREE.Mesh(new THREE.SphereGeometry(0.016, 10, 8), dotMat);
    d.scale.set(1, 1, 0.35);
    d.position.set(Math.cos(a) * r, y, Math.sin(a) * r);
    d.lookAt(Math.cos(a) * 2, y + 0.9, Math.sin(a) * 2);
    body.add(d);
  }
  body.add(base, stem, shade, bulb);
  const light = new THREE.PointLight(0xffa64d, 0, 3.2, 1.6);
  light.position.set(0, 0.17, 0.06);
  group.add(light);

  const sq = new Spring(260, 9);
  let on = null, manual = null, glow = 0, hopT = -1;
  const api = {
    group,
    get on() { return on; },
    poke() { manual = !on; on = manual; hopT = 0; },
    setAuto(night) { // the lamp follows the night unless the user has flipped it
      const want = manual ?? night > 0.5;
      if (on === null) { on = want; glow = on ? 1 : 0; return; }
      if (want !== on && hopT < 0) { on = want; hopT = 0; }
    },
    update(dt, t, env) {
      api.setAuto(env.night);
      if (hopT >= 0) {
        hopT += dt;
        // anticipation squash, pop up, then the spring takes over on landing
        if (hopT < 0.1) sq.target = -0.22 * ease.outCubic(hopT / 0.1);
        else if (hopT < 0.36) { sq.target = 0.12; const k = (hopT - 0.1) / 0.26; body.position.y = Math.sin(k * Math.PI) * 0.05; }
        else { body.position.y = 0; sq.target = 0; sq.kick(-4.5); hopT = -1; }
      }
      squash(body, sq.step(dt));
      glow += ((on ? 1 : 0) - glow) * Math.min(1, dt * 7);
      const flick = on && glow < 0.95 ? 0.75 + 0.25 * Math.sin(t * 60) : 1;
      bulbMat.color.setRGB(0.55 + 1.6 * glow * flick, 0.5 + 1.15 * glow * flick, 0.42 + 0.5 * glow * flick);
      shadeMat.emissiveIntensity = 0.3 * glow;
      light.intensity = 1.1 * glow * flick;
    },
  };
  return api;
}

// A round-leafed plant in a terracotta pot. Click it: anticipation, a jump with a happy twirl,
// a squashy landing, leaves lagging behind (overlapping action), and the flower blooms petal by petal.
function createPlant() {
  const group = new THREE.Group();
  const body = new THREE.Group(); // squashes from its base
  group.add(body);
  const potMat = toon(PALETTE.pot, { spec: 0.15 });
  const pot = part(lathe([[0, 0], [0.06, 0], [0.068, 0.006], [0.082, 0.11], [0.097, 0.112], [0.1, 0.122], [0.097, 0.15], [0.085, 0.152], [0.08, 0.13], [0, 0.13]], 40), potMat);
  const band = part(new THREE.CylinderGeometry(0.1, 0.1, 0.022, 40, 1, true), toon(PALETTE.potBand, { spec: 0.4 }), { outline: 0 });
  band.position.y = 0.128; band.scale.set(1.012, 1, 1.012);
  const soil = new THREE.Mesh(new THREE.CylinderGeometry(0.084, 0.084, 0.01, 30), toon(PALETTE.soil, { rim: 0 }));
  soil.position.y = 0.14;
  body.add(pot, band, soil);

  const leafMat = toon(PALETTE.leaf, { spec: 0.35 });
  const leafGeo = new THREE.SphereGeometry(1, 22, 14);
  leafGeo.translate(0, 0, 1);
  leafGeo.scale(0.05, 0.016, 0.085);
  const stem = part(new THREE.CapsuleGeometry(0.012, 0.17, 4, 10), toon(0x3fae3a));
  stem.position.y = 0.22;
  body.add(stem);
  const leaves = [];
  const LEAVES = [[0, 0.17, 0.55], [2.2, 0.19, 0.5], [4.2, 0.18, 0.6], [1.1, 0.23, 0.9], [3.3, 0.24, 0.85], [5.3, 0.235, 0.95]];
  for (const [a, y, tilt] of LEAVES) {
    const pivot = new THREE.Group();
    pivot.position.y = y;
    pivot.rotation.y = a;
    const leaf = part(leafGeo, leafMat, { outline: 0.003 });
    leaf.rotation.x = -tilt;
    pivot.add(leaf);
    body.add(pivot);
    leaves.push({ leaf, tilt, spring: new Spring(140, 5), phase: a });
  }
  // the flower: a bud that blooms into five petals on the first poke
  const flower = new THREE.Group();
  flower.position.y = 0.335;
  body.add(flower);
  const bud = part(new THREE.SphereGeometry(0.026, 18, 12), toon(PALETTE.petal, { spec: 0.5 }));
  flower.add(bud);
  const petals = [];
  const petalGeo = new THREE.SphereGeometry(1, 16, 10);
  petalGeo.translate(0, 0, 1);
  petalGeo.scale(0.026, 0.01, 0.034);
  const petalMat = toon(PALETTE.petal, { spec: 0.3 });
  for (let i = 0; i < 5; i++) {
    const p = new THREE.Group();
    p.rotation.y = (i / 5) * Math.PI * 2;
    const m = part(petalGeo, petalMat, { outline: 0.0025 });
    m.rotation.x = -0.35;
    p.add(m);
    p.scale.setScalar(0.001);
    flower.add(p);
    petals.push(p);
  }
  const pistil = part(new THREE.SphereGeometry(0.018, 14, 10), toon(PALETTE.pistil, { spec: 0.6 }), { outline: 0.0025 });
  pistil.position.y = 0.008;
  pistil.scale.setScalar(0.001);
  flower.add(pistil);

  const sq = new Spring(300, 10);
  let tp = -1, bloomT = -1, spin = 0, spinFrom = 0;
  return {
    group,
    poke() {
      if (tp >= 0 && tp < 0.5) return;
      tp = 0; spinFrom = body.rotation.y;
      if (bloomT < 0) bloomT = 0;
    },
    update(dt, t) {
      let y = 0;
      if (tp >= 0) {
        tp += dt;
        const A = 0.13, AIR = 0.34;
        if (tp < A) { // anticipation: crouch
          sq.target = -0.28 * ease.outCubic(tp / A);
          leaves.forEach((l) => (l.spring.target = 0.25));
        } else if (tp < A + AIR) { // airborne: stretch on the way up, relax near the apex
          const k = (tp - A) / AIR;
          if (sq.target < 0) { sq.target = 0.22; sq.kick(6); leaves.forEach((l) => { l.spring.target = 0; l.spring.kick(-6); }); }
          if (k > 0.45) sq.target = 0;
          y = 4 * k * (1 - k) * 0.13;
          spin = spinFrom + Math.PI * 2 * ease.outCubic(k);
        } else { // land: big squash, springy settle, leaves flop
          sq.target = 0; sq.kick(-7.5);
          leaves.forEach((l) => l.spring.kick(9));
          body.rotation.y = spinFrom;
          tp = -1;
        }
        if (tp >= 0) body.rotation.y = spin;
      }
      body.position.y = y;
      // idle breathing on top of the spring
      squash(body, sq.step(dt) + Math.sin(t * 2.2) * 0.012);
      leaves.forEach((l) => {
        l.spring.step(dt);
        l.leaf.rotation.x = -l.tilt + l.spring.x * 0.6 + Math.sin(t * 1.7 + l.phase) * 0.03;
      });
      if (bloomT >= 0 && bloomT < 2) {
        bloomT += dt;
        petals.forEach((p, i) => p.scale.setScalar(Math.max(0.001, ease.outBack(clamp01((bloomT - 0.45 - i * 0.07) / 0.35), 2.6))));
        pistil.scale.setScalar(Math.max(0.001, ease.outBack(clamp01((bloomT - 0.85) / 0.3), 3)));
        bud.scale.setScalar(lerp(1, 0.55, clamp01((bloomT - 0.4) / 0.3)));
      }
      flower.rotation.z = Math.sin(t * 1.3) * 0.05;
    },
  };
}

// A mug on a stack of books, with cartoon steam: puffs that pop in, rise, wobble and shrink away (no alpha).
function createMug() {
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const mugMat = toon(PALETTE.mug, { spec: 1 });
  const mug = part(lathe([[0, 0], [0.05, 0], [0.058, 0.008], [0.062, 0.03], [0.062, 0.1], [0.058, 0.108], [0.052, 0.104], [0.052, 0.012], [0, 0.012]], 40), mugMat);
  const band = part(new THREE.CylinderGeometry(0.0625, 0.0625, 0.022, 40, 1, true), toon(PALETTE.mugBand, { spec: 0.6 }), { outline: 0 });
  band.position.y = 0.06;
  const handle = part(new THREE.TorusGeometry(0.032, 0.012, 10, 24, Math.PI * 1.2), mugMat);
  handle.rotation.z = -Math.PI * 0.6;
  handle.position.set(0.064, 0.055, 0);
  const coffee = new THREE.Mesh(new THREE.CircleGeometry(0.052, 30), toon(PALETTE.coffee, { spec: 0.8 }));
  coffee.rotation.x = -Math.PI / 2; coffee.position.y = 0.088;
  body.add(mug, band, handle, coffee);

  const steamMat = toon(0xffffff, { rim: 0.3 });
  const puffGeo = new THREE.IcosahedronGeometry(0.03, 2);
  const puffs = [];
  for (let i = 0; i < 6; i++) {
    const p = part(puffGeo, steamMat, { cast: false, receive: false, outline: 0.0025, outlineCol: 0xa9b7e8 });
    group.add(p);
    puffs.push({ p, off: i / 6, seed: i * 2.3 });
  }
  const sq = new Spring(320, 9);
  let pokeT = -1;
  return {
    group,
    poke() { pokeT = 0; sq.kick(-5); },
    update(dt, t) {
      if (pokeT >= 0) { pokeT += dt; body.rotation.z = Math.sin(pokeT * 30) * 0.08 * Math.exp(-pokeT * 6); if (pokeT > 1) pokeT = -1; }
      squash(body, sq.step(dt));
      const boost = pokeT >= 0 ? 1.6 : 1;
      for (const { p, off, seed } of puffs) {
        const k = (t * 0.42 * boost + off) % 1;
        const rise = ease.outCubic(k);
        p.position.set(Math.sin(k * 6 + seed + t * 0.7) * (0.012 + 0.05 * k), 0.1 + rise * 0.3, Math.cos(k * 5 + seed) * 0.02 * k);
        const s = (k < 0.18 ? ease.outBack(k / 0.18, 2.2) : 1 - ease.inQuad((k - 0.18) / 0.82)) * (0.85 + 0.35 * Math.sin(seed * 3.1) ** 2);
        p.scale.set(s * (1 + 0.4 * k), s * (1.25 - 0.4 * k), s * (1 + 0.4 * k)); // stretched when young and fast, puffy later
      }
    },
  };
}

