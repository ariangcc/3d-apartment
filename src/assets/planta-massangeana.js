// Dracaena fragrans 'Massangeana' (corn plant): black pot, tall bare woody trunk, crown of arching strap leaves
// with a lighter yellow-green central stripe. Leaves are procedural ribbons (seeded).
import { THREE, std, mesh, canvasTexture, pbr } from './_kit.js';

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Leaf card texture (procedural, cached per colour pair): u runs across the leaf width (0..1), v along its length
// (0 = base, 1 = tip). Alpha cuts the outline (slightly wavy margin, long pointed tip), so the ribbon geometry can be a
// plain card; colour = dark green margins, the Massangeana yellow-green central stripe with streaks, parallel veins.
const leafCache = new Map();
function leafTexture(dark, stripe) {
  const key = dark + stripe;
  if (leafCache.has(key)) return leafCache.get(key);
  const t = canvasTexture(128, 512, (g, w, h) => {
    const r = mulberry32(99);
    // outline (canvas y = 0 is the top = v 1 = tip after flipY)
    g.beginPath();
    const N = 64;
    const half = (s) => (s < 0.06 ? 0.3 + s * 6 : s > 0.8 ? Math.pow((1 - s) / 0.2, 0.8) * 0.96 : 0.96) * 0.5;
    for (let i = 0; i <= N; i++) {
      const s = i / N, y = h * (1 - s), wob = Math.sin(s * 37) * 0.012 + Math.sin(s * 91) * 0.006;
      const x = w * (0.5 - half(s) - wob);
      i ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    for (let i = N; i >= 0; i--) {
      const s = i / N, y = h * (1 - s), wob = Math.sin(s * 41 + 1) * 0.012 + Math.sin(s * 83) * 0.006;
      g.lineTo(w * (0.5 + half(s) + wob), y);
    }
    g.closePath();
    g.save();
    g.clip();
    const grad = g.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0.0, dark);
    grad.addColorStop(0.27, dark);
    grad.addColorStop(0.38, stripe);
    grad.addColorStop(0.62, stripe);
    grad.addColorStop(0.73, dark);
    grad.addColorStop(1.0, dark);
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    // stripe streaks (the yellow band is broken by thin green lines) + fine parallel veins
    for (let i = 0; i < 90; i++) {
      const x = r() * w;
      const inStripe = Math.abs(x / w - 0.5) < 0.12;
      g.strokeStyle = inStripe ? 'rgba(70,105,25,0.35)' : 'rgba(0,0,0,0.14)';
      g.lineWidth = 0.6 + r() * 1.2;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x + (r() - 0.5) * 3, h);
      g.stroke();
    }
    // lighter margins at the very edge, darker tip
    g.strokeStyle = 'rgba(190,210,120,0.25)';
    g.lineWidth = 3;
    g.stroke();
    const tip = g.createLinearGradient(0, 0, 0, h * 0.2);
    tip.addColorStop(0, 'rgba(20,30,8,0.35)');
    tip.addColorStop(1, 'rgba(20,30,8,0)');
    g.fillStyle = tip;
    g.fillRect(0, 0, w, h * 0.2);
    g.restore();
  });
  leafCache.set(key, t);
  return t;
}

// Bark colour (procedural, cached): pale tan cane with darker leaf-scar rings. Rings run along the canvas x (u),
// the trunk material rotates it 90° so they wrap around the cane.
let barkTex = null;
function barkTexture() {
  if (barkTex) return barkTex;
  barkTex = canvasTexture(256, 512, (g, w, h) => {
    g.fillStyle = '#a08a6c';
    g.fillRect(0, 0, w, h);
    const r = mulberry32(7);
    for (let y = 0; y < h; y += 6 + r() * 10) {
      g.strokeStyle = `rgba(${50 + r() * 30},${35 + r() * 20},20,${0.3 + r() * 0.3})`;
      g.lineWidth = 1 + r() * 2;
      g.beginPath();
      g.moveTo(0, y);
      for (let x = 0; x <= w; x += 16) g.lineTo(x, y + Math.sin(x * 0.05 + y) * 2);
      g.stroke();
    }
    for (let i = 0; i < 300; i++) {
      g.fillStyle = r() > 0.5 ? 'rgba(200,170,120,0.25)' : 'rgba(40,25,10,0.25)';
      g.fillRect(r() * w, r() * h, 1 + r() * 5, 1);
    }
  });
  barkTex.wrapS = barkTex.wrapT = THREE.RepeatWrapping;
  return barkTex;
}

// Potting soil seen from above: dark, rich compost (moist clumps, fine crumbs, shreds of bark and fibre) studded with
// white perlite and a few mineral grains. One random sequence paints both the colour map and the bump map, so the
// relief lines up with the colour. Cached: the same picture for every build.
let soilTex = null;
function soilTextures() {
  if (soilTex) return soilTex;
  const S = 512;
  const shapes = []; // [kind, x, y, w, h, angle, colour, bumpGrey]
  const r = mulberry32(911);
  // clumps: overlapping blotches of darker (moist) and lighter (drier) compost
  for (let i = 0; i < 420; i++) {
    const dark = r() < 0.55;
    const l = dark ? 9 + r() * 8 : 20 + r() * 12;
    shapes.push(['blob', r() * S, r() * S, 5 + r() * 16, 3 + r() * 10, r() * Math.PI,
      `hsla(${20 + r() * 12},${35 + r() * 20}%,${l}%,0.28)`, dark ? 60 + r() * 40 : 120 + r() * 60]);
  }
  // fine crumbs
  for (let i = 0; i < 2600; i++) {
    const l = 6 + r() * 26;
    shapes.push(['blob', r() * S, r() * S, 0.8 + r() * 2.6, 0.8 + r() * 2.2, r() * Math.PI,
      `hsl(${18 + r() * 16},${30 + r() * 25}%,${l}%)`, 80 + l * 5]);
  }
  // shreds of bark / coir fibre
  for (let i = 0; i < 140; i++) {
    shapes.push(['shred', r() * S, r() * S, 4 + r() * 14, 1 + r() * 2.5, r() * Math.PI,
      `hsl(${22 + r() * 14},${40 + r() * 25}%,${22 + r() * 18}%)`, 170 + r() * 60]);
  }
  // minerals: white perlite, a little vermiculite (golden flakes) and grey grit
  for (let i = 0; i < 260; i++) {
    const k = r();
    const col = k < 0.7 ? `hsl(40,${8 + r() * 10}%,${78 + r() * 18}%)` : k < 0.85 ? `hsl(${36 + r() * 8},${45 + r() * 20}%,${48 + r() * 15}%)` : `hsl(30,4%,${40 + r() * 25}%)`;
    const sz = k < 0.7 ? 1.4 + r() * 3.4 : 1 + r() * 2.2;
    shapes.push(['blob', r() * S, r() * S, sz, sz * (0.6 + r() * 0.4), r() * Math.PI, col, 210 + r() * 45]);
  }
  const paint = (bump) => (g, w, h) => {
    g.fillStyle = bump ? 'rgb(96,96,96)' : '#2a1d14';
    g.fillRect(0, 0, w, h);
    for (const [kind, x, y, a, b, ang, col, grey] of shapes) {
      g.fillStyle = bump ? `rgb(${grey | 0},${grey | 0},${grey | 0})` : col;
      // draw wrapped copies near the edges so the tile repeats without seams
      for (const ox of [0, -w, w]) for (const oy of [0, -h, h]) {
        if (x + ox < -40 || x + ox > w + 40 || y + oy < -40 || y + oy > h + 40) continue;
        g.save();
        g.translate(x + ox, y + oy);
        g.rotate(ang);
        g.beginPath();
        if (kind === 'shred') g.rect(-a / 2, -b / 2, a, b);
        else g.ellipse(0, 0, a, b, 0, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }
    }
  };
  const map = canvasTexture(S, S, paint(false));
  const bump = canvasTexture(S, S, paint(true), { srgb: false });
  for (const t of [map, bump]) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  soilTex = { map, bump };
  return soilTex;
}

// Height of the soil surface (relative to its rim level) at (x, z): a low mound towards the cane plus small lumps.
function soilHeight(x, z, R, ph) {
  const d = Math.min(1, Math.hypot(x, z) / R);
  const mound = 0.012 * (1 - d * d);
  const lumps = 0.0025 * (Math.sin(x * 140 + ph[0]) * Math.sin(z * 120 + ph[1]))
    + 0.0018 * Math.sin((x + z) * 230 + ph[2]) + 0.0012 * Math.sin((x - z) * 410 + ph[3]);
  return mound + lumps * (1 - d * 0.6);
}

// One leaf as a ribbon: 5 vertices across (folded along the midrib), N along the length.
function leafGeometry(rand, { length, width, azimuth, elevation, droop, twist }) {
  const N = 14, M = 5;
  const pos = [], uv = [], idx = [];
  const p = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const side = new THREE.Vector3(-Math.sin(azimuth), 0, Math.cos(azimuth)).multiplyScalar(-1);
  const step = length / N;
  const pts = [], dirs = [];
  for (let i = 0; i <= N; i++) {
    const s = i / N;
    const el = elevation - droop * Math.pow(s, 1.4);
    dir.set(Math.cos(el) * Math.cos(azimuth), Math.sin(el), Math.cos(el) * Math.sin(azimuth));
    pts.push(p.clone());
    dirs.push(dir.clone());
    p.addScaledVector(dir, step);
  }
  for (let i = 0; i <= N; i++) {
    const s = i / N;
    // width profile: clasping base, widest ~40 %, pointed tip
    // card width: clasping base, then nearly parallel-sided (strap leaf); the alpha texture cuts the margin and tip
    const wprof = width * (s < 0.15 ? 0.45 + 0.55 * (s / 0.15) : 1) * (s > 0.8 ? 0.55 + 0.45 * ((1 - s) / 0.2) : 1);
    const tw = twist * s;
    const sd = side.clone().applyAxisAngle(dirs[i], tw);
    const nrm = new THREE.Vector3().crossVectors(sd, dirs[i]).normalize();
    // gentle wave along the edge
    const wave = Math.sin(s * 9 + azimuth * 3) * 0.006 * s;
    for (let j = 0; j < M; j++) {
      const u = j / (M - 1);
      const a = (u - 0.5) * 2; // -1..1
      const fold = Math.abs(a) * wprof * 0.28; // V-shaped cross-section
      const v = pts[i].clone()
        .addScaledVector(sd, a * wprof / 2)
        .addScaledVector(nrm, fold + wave * Math.abs(a));
      pos.push(v.x, v.y, v.z);
      uv.push(u, s);
    }
  }
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < M - 1; j++) {
      const a = i * M + j, b = a + 1, c = a + M, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function mergeGeos(geos) {
  let vCount = 0, iCount = 0;
  for (const g of geos) { vCount += g.attributes.position.count; iCount += g.index.count; }
  const pos = new Float32Array(vCount * 3), nor = new Float32Array(vCount * 3), uv = new Float32Array(vCount * 2);
  const idx = new Uint32Array(iCount);
  let vo = 0, io = 0;
  for (const g of geos) {
    pos.set(g.attributes.position.array, vo * 3);
    nor.set(g.attributes.normal.array, vo * 3);
    uv.set(g.attributes.uv.array, vo * 2);
    const gi = g.index.array;
    for (let k = 0; k < gi.length; k++) idx[io + k] = gi[k] + vo;
    vo += g.attributes.position.count;
    io += gi.length;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  return out;
}

export default {
  id: 'planta-massangeana',
  name: 'Planta Dracaena massangeana',
  group: 'muebles',
  dims: { w: 0.9, h: 1.5, d: 0.8 },
  sources: [
    'https://en.wikipedia.org/wiki/Dracaena_fragrans',
    'https://www.missouribotanicalgarden.org/PlantFinder/PlantFinderDetails.aspx?kempercode=b520',
  ],
  notes:
    'Botánica: hojas en roseta terminal, acintadas y arqueadas, 30–90 cm de largo y 5–10 cm de ancho, con franja central amarilla-verdosa (Massangeana); ' +
    'tallo leñoso desnudo con cicatrices anulares. Ejemplar típico de interior: altura total ~1.5 m, maceta negra ' +
    '~Ø30×32 cm, tronco ~Ø5 cm inclinado ~8°, corona a ~1.0 m, copa ~0.9 m de ancho (crownSpread 0.72 la estrecha a ~0.65 m). Hojas procedurales con semilla. ' +
    'Texturas: hojas = tarjetas con alfa procedural (contorno, punta, franja amarilla-verdosa); tronco = color procedural + normal CC0 palm_bark (Poly Haven); maceta = Plastic012A (ambientCG).',
  params: {
    height: 1.5,
    leafCount: 22,
    seed: 3,
    potDiameter: 0.3,
    potHeight: 0.32,
    potColor: '#141414',
    leafColor: '#1f4a1c',
    stripeColor: '#9fb84a',
    trunkLean: 8,
    trunkLength: 0.8, // bare cane length (soil → crown) as a fraction of the original estimate
    crownSpread: 0.72,
  },
  paramMeta: {
    height: { min: 0.8, max: 2.2, step: 0.01 },
    leafCount: { min: 6, max: 60, step: 1 },
    seed: { min: 1, max: 999, step: 1 },
    potDiameter: { min: 0.18, max: 0.5, step: 0.01 },
    potHeight: { min: 0.15, max: 0.5, step: 0.01 },
    trunkLean: { min: 0, max: 25, step: 1 },
    trunkLength: { min: 0.4, max: 1.3, step: 0.01 },
    crownSpread: { min: 0.4, max: 1.3, step: 0.01 },
  },

  build(p) {
    const g = new THREE.Group();
    g.name = 'planta-massangeana';
    const rand = mulberry32(Math.floor(p.seed) * 7919 + 1);

    // Pot: tapered, rolled rim, slight sheen
    const rTop = p.potDiameter / 2, rBot = rTop * 0.78, ph = p.potHeight;
    const potProf = [
      new THREE.Vector2(0, 0.0),
      new THREE.Vector2(rBot - 0.01, 0),
      new THREE.Vector2(rBot, 0.01),
      new THREE.Vector2(rTop - 0.006, ph - 0.025),
      new THREE.Vector2(rTop + 0.006, ph - 0.02),
      new THREE.Vector2(rTop + 0.008, ph - 0.004),
      new THREE.Vector2(rTop, ph),
      new THREE.Vector2(rTop - 0.008, ph - 0.004),
      new THREE.Vector2(rTop - 0.012, ph - 0.03),
      new THREE.Vector2(rBot * 0.95, 0.03),
      new THREE.Vector2(0, 0.03),
    ];
    // plastic nursery pot: CC0 ambientCG Plastic012A micro texture (lathe UVs: u around, v up the profile)
    const potMat = std(p.potColor, {
      roughness: 0.75,
      ...pbr({ normal: 'escritorio/plastic012a_nor_gl_1k.jpg', rough: 'escritorio/plastic012a_rough_1k.jpg' }, { repeat: [5, 1], normalScale: 0.6 }),
    });
    potMat.side = THREE.DoubleSide;
    g.add(mesh(new THREE.LatheGeometry(potProf, 48), potMat, 'pot'));
    const soilY = ph - 0.045;
    // soil: a lumpy disc (mounded towards the cane) with a compost texture, plus loose perlite, bark chips and grit on top
    const sR = rTop - 0.012;
    const ph4 = [rand() * 6.28, rand() * 6.28, rand() * 6.28, rand() * 6.28];
    const soilGeo = new THREE.RingGeometry(0, sR, 72, 18);
    {
      const pos = soilGeo.attributes.position;
      for (let i = 0; i < pos.count; i++) pos.setZ(i, soilHeight(pos.getX(i), -pos.getY(i), sR, ph4));
      soilGeo.computeVertexNormals();
    }
    const st = soilTextures();
    const soilRep = (2 * sR) / 0.16; // one texture tile ≈ 16 cm
    const soilMap = st.map.clone(), soilBump = st.bump.clone();
    for (const t of [soilMap, soilBump]) { t.repeat.set(soilRep, soilRep); t.needsUpdate = true; }
    const soil = mesh(soilGeo, std('#ffffff', { map: soilMap, bumpMap: soilBump, bumpScale: 2.5, roughness: 0.96 }), 'soil');
    soil.rotation.x = -Math.PI / 2;
    soil.position.y = soilY;
    soil.castShadow = false;
    g.add(soil);
    {
      const grains = [
        // [count, geometry, colour fn, scale range, flatten y]
        [70, new THREE.IcosahedronGeometry(1, 0), () => new THREE.Color().setHSL(0.11, 0.08, 0.82 + rand() * 0.12), [0.0022, 0.0042], 0.8, 'perlita'],
        [28, new THREE.BoxGeometry(1, 1, 1), () => new THREE.Color().setHSL(0.06 + rand() * 0.03, 0.45, 0.16 + rand() * 0.12), [0.004, 0.009], 0.25, 'corteza'],
        [18, new THREE.DodecahedronGeometry(1, 0), () => new THREE.Color().setHSL(0.08, 0.05, 0.3 + rand() * 0.2), [0.0018, 0.0032], 0.7, 'grava'],
      ];
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3();
      for (const [n, geo, colour, [s0, s1], flat, name] of grains) {
        const inst = new THREE.InstancedMesh(geo, std('#ffffff', { roughness: name === 'perlita' ? 0.7 : 0.9 }), n);
        inst.name = 'tierra-' + name;
        for (let i = 0; i < n; i++) {
          // keep clear of the cane (r < 3.5 cm) and the rim
          const rr = 0.04 + Math.sqrt(rand()) * (sR - 0.05), a = rand() * Math.PI * 2;
          const x = Math.cos(a) * rr, z = Math.sin(a) * rr, s1x = s0 + rand() * (s1 - s0);
          v.set(x, soilY + soilHeight(x, z, sR, ph4) + s1x * flat * 0.4, z);
          q.setFromEuler(e.set(rand() * 3, rand() * 3, rand() * 3));
          sc.set(s1x * (name === 'corteza' ? 1.6 : 1), s1x * flat, s1x);
          inst.setMatrixAt(i, m4.compose(v, q, sc));
          inst.setColorAt(i, colour());
        }
        inst.receiveShadow = true;
        g.add(inst);
      }
    }

    // Trunk: bare woody cane, leaning
    const crownY = soilY + Math.max(0.2, p.height * 0.68 - soilY) * p.trunkLength;
    const lean = THREE.MathUtils.degToRad(p.trunkLean);
    const tH = crownY - soilY + 0.06;
    const cx = Math.sin(lean) * tH, wob = 0.02;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, soilY - 0.08, 0),
      new THREE.Vector3(cx * 0.3 + wob, soilY + tH * 0.3, 0.01),
      new THREE.Vector3(cx * 0.65 - wob * 0.5, soilY + tH * 0.65, -0.01),
      new THREE.Vector3(cx, soilY + tH, 0),
    ]);
    const tubeGeo = new THREE.TubeGeometry(curve, 24, 1, 12, false);
    // taper: scale radius along the tube from 3 cm to 2 cm
    {
      const pos = tubeGeo.attributes.position;
      const v = new THREE.Vector3();
      for (let i = 0; i <= 24; i++) {
        const t = i / 24, c = curve.getPointAt(t);
        const r = 0.034 - 0.008 * t;
        for (let j = 0; j <= 12; j++) {
          const k = i * 13 + j;
          v.fromBufferAttribute(pos, k).sub(c).multiplyScalar(r);
          pos.setXYZ(k, c.x + v.x, c.y + v.y, c.z + v.z);
        }
      }
      tubeGeo.computeVertexNormals();
    }
    // bark: procedural colour + CC0 Poly Haven palm_bark normal (its rings run across the texture, so both maps are
    // rotated 90° to wrap them around the cane: tube UVs are u along the trunk, v around it)
    const bark = barkTexture().clone();
    bark.rotation = Math.PI / 2;
    bark.repeat.set(1, 3 * tH);
    bark.needsUpdate = true;
    g.add(mesh(tubeGeo, std('#ffffff', {
      map: bark,
      roughness: 0.9,
      ...pbr({ normal: 'escritorio/palm_bark_nor_gl_1k.jpg' }, { repeat: [0.25, 1.4 * tH], rotation: Math.PI / 2, normalScale: 1.2 }),
    }), 'trunk'));
    const crown = curve.getPointAt(1);
    // Cut top / leaf base knob
    const knob = mesh(new THREE.SphereGeometry(0.03, 20, 14), std('#5a5a2a', { roughness: 0.8 }), 'crown');
    knob.position.copy(crown);
    g.add(knob);

    // Leaves: spiral rosette. Inner (young) leaves upright, outer leaves arch and droop.
    const geos = [];
    const n = Math.floor(p.leafCount);
    const golden = Math.PI * (3 - Math.sqrt(5));
    const sc = p.height / 1.5;
    for (let i = 0; i < n; i++) {
      const age = 1 - i / Math.max(1, n - 1); // 1 = oldest (outer, low)
      const az = i * golden + (rand() - 0.5) * 0.4;
      const geo = leafGeometry(rand, {
        length: (0.45 + 0.35 * age + rand() * 0.15) * sc,
        width: 0.085 + 0.03 * rand(),
        azimuth: az,
        elevation: THREE.MathUtils.degToRad(75 - 50 * age + (rand() - 0.5) * 14),
        droop: THREE.MathUtils.degToRad(70 + 80 * age + rand() * 35),
        twist: (rand() - 0.5) * 1.2,
      });
      // narrower crown than a free-standing ribbon: squeeze the horizontal reach around the leaf base
      geo.scale(p.crownSpread, 1, p.crownSpread);
      // leaf bases spiral up the last ~15 cm of the cane (old leaves lower)
      geo.translate(crown.x, crown.y - 0.16 * age * sc, crown.z);
      geos.push(geo);
    }
    if (geos.length) {
      const leafMat = std('#ffffff', {
        map: leafTexture(p.leafColor, p.stripeColor),
        alphaTest: 0.5,
        roughness: 0.5,
        side: THREE.DoubleSide,
      });
      g.add(mesh(mergeGeos(geos), leafMat, 'leaves'));
    }
    return g;
  },
};
