// IKEA SIMRISHAMN floor lamp: chrome round base, three chrome tubes, three opal white glass globes at different heights.
import { THREE, std, phys, mesh, pbr, canvasTexture } from './_kit.js';

// Approximate black-body colour (Tanner Helland fit), returns THREE.Color in sRGB.
function kelvinColor(k) {
  const t = k / 100;
  let r, g, b;
  if (t <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
    b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    b = 255;
  }
  const c = (v) => Math.min(255, Math.max(0, v)) / 255;
  return new THREE.Color().setRGB(c(r), c(g), c(b), THREE.SRGBColorSpace);
}

// Globe layout, estimated from product photos: [x, z, centre height]. Heights scale with params.height.
const GLOBES = [
  { name: 'globe-top', x: -0.1, z: -0.03, y: 1.5, bx: -0.075, bz: -0.02 },
  { name: 'globe-mid', x: 0.11, z: -0.05, y: 1.28, bx: 0.075, bz: -0.035 },
  { name: 'globe-low', x: 0.01, z: 0.09, y: 1.11, bx: 0.0, bz: 0.07 },
];

// A small, cached "lit room" reflection cube for the chrome: bright warm ceiling, dim walls, dark floor, and two
// soft hot spots (the neighbouring globes). Chrome is a mirror, so with only the scene's faint night environment it
// read almost black; this gives it the light-grey sheen it has in product photos. Not exported to GLB (envMap is not glTF).
let chromeEnv = null;
function chromeEnvMap() {
  if (chromeEnv) return chromeEnv;
  const face = (top, bottom, spot) => canvasTexture(64, 64, (g, w, h) => {
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, top);
    gr.addColorStop(1, bottom);
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
    if (spot) {
      const rg = g.createRadialGradient(spot[0] * w, spot[1] * h, 0, spot[0] * w, spot[1] * h, w * 0.35);
      rg.addColorStop(0, 'rgba(255,250,240,1)');
      rg.addColorStop(1, 'rgba(255,250,240,0)');
      g.fillStyle = rg;
      g.fillRect(0, 0, w, h);
    }
  }).image;
  // +x, -x, +y, -y, +z, -z
  // contrast is what reads as chrome: a mid-grey ceiling with one hot spot, bright walls fading to a dark floor
  const side = '#8e8a84', low = '#2e2a27';
  chromeEnv = new THREE.CubeTexture([
    face(side, low, [0.35, 0.3]), face(side, low, [0.6, 0.45]), face('#5e5a55', '#5e5a55', [0.55, 0.5]), face('#1c1a18', '#161412'),
    face(side, low, null), face('#a7a39c', low, [0.5, 0.25]),
  ]);
  chromeEnv.colorSpace = THREE.SRGBColorSpace;
  chromeEnv.needsUpdate = true;
  return chromeEnv;
}

// Opal glass: lit from inside it glows almost white, softer towards the silhouette (light travels through more
// diffusing glass at grazing angles) – a cheap subsurface look via a view-dependent emissive falloff.
function opalGlow(mat) {
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      float opalNdv = clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0);
      totalEmissiveRadiance *= mix(0.58, 1.08, pow(opalNdv, 0.7));`,
    );
  };
  mat.customProgramCacheKey = () => 'opal-glow';
  return mat;
}

export default {
  id: 'lampara-simrishamn',
  name: 'Lámpara IKEA SIMRISHAMN',
  group: 'muebles',
  dims: { w: 0.45, h: 1.58, d: 0.32 },
  sources: [
    'https://www.ikea.com/ca/en/p/simrishamn-floor-lamp-chrome-plated-opal-white-glass-50437773/',
    'https://www.ikea.com/lv/en/p/simrishamn-floor-lamp-chrome-plated-opal-white-glass-10437765/',
    'https://www.ikea.com/qa/en/p/simrishamn-pendant-lamp-3-armed-chrome-plated-opal-white-glass-80407835/',
  ],
  notes:
    'IKEA: altura 158 cm, base Ø30 cm, 3 bombillas E12 globo ópalo, 7 W total; base/tubos acero cromado, pantalla vidrio ópalo. ' +
    'IKEA no publica el Ø de los globos del modelo de pie (la lámpara colgante de la serie usa Ø15 cm); estimado de fotos del producto ' +
    'contra la altura publicada: globos Ø18 cm, centros a 1.50/1.28/1.11 m; la separación y la posición casi vertical de los tubos ' +
    'también son estimadas. Luces: 3 PointLight físicas (~15 cd ≈ 190 lm cada una). Vidrio ópalo BLANCO (el brillo es casi blanco; ' +
    'solo la luz que emite es cálida), con caída suave hacia el borde (look de subsuperficie). Cromo cepillado: normal/rugosidad CC0 de ambientCG Metal009 ' +
    'y un cubo de reflejo propio (chromeReflection) para que no se vea negro en la escena nocturna.',
  params: {
    on: true,
    intensity: 15,
    colorTemp: 2700,
    height: 1.58,
    globeDiameter: 0.18,
    chromeColor: '#e2e4e7',
    chromeReflection: 1.0,
    glow: 1.0,
    glowWhite: 0.8,
    glassColor: '#f6f4ef',
  },
  paramMeta: {
    intensity: { min: 0, max: 80, step: 0.5 },
    colorTemp: { min: 1800, max: 6500, step: 50 },
    height: { min: 1.3, max: 1.8, step: 0.01 },
    globeDiameter: { min: 0.12, max: 0.25, step: 0.005 },
    chromeReflection: { min: 0, max: 3, step: 0.05 },
    glow: { min: 0, max: 20, step: 0.05 },
    glowWhite: { min: 0, max: 1, step: 0.05 },
  },

  build(p) {
    const g = new THREE.Group();
    g.name = 'lampara-simrishamn';
    // brushed chrome: CC0 ambientCG Metal009 (brushed) normal + roughness. Stems brushed along their length
    // (texture rotated 90°), base brushed around (lathe u runs around it).
    const env = chromeEnvMap();
    const brushed = (repeat, rotation) => pbr({ normal: 'escritorio/metal009_nor_gl_1k.jpg', rough: 'escritorio/metal009_rough_1k.jpg' },
      { repeat, rotation, normalScale: 0.35 });
    const chromeOpts = { metalness: 1, roughness: 0.32, envMap: env, envMapIntensity: p.chromeReflection };
    const chrome = std(p.chromeColor, { ...chromeOpts, ...brushed([3, 1], 0) });
    const stemChrome = std(p.chromeColor, { ...chromeOpts, ...brushed([0.3, 1], Math.PI / 2) });
    const R = p.globeDiameter / 2;
    const k = p.height / 1.58; // proportional scaling of heights
    const warm = kelvinColor(p.colorTemp);

    // Base: low chrome dome, Ø30 cm
    const baseR = 0.15;
    const prof = [
      new THREE.Vector2(0, 0),
      new THREE.Vector2(baseR - 0.004, 0),
      new THREE.Vector2(baseR, 0.004),
      new THREE.Vector2(baseR - 0.006, 0.012),
      new THREE.Vector2(baseR * 0.75, 0.022),
      new THREE.Vector2(baseR * 0.4, 0.03),
      new THREE.Vector2(0.03, 0.033),
      new THREE.Vector2(0, 0.034),
    ];
    const base = mesh(new THREE.LatheGeometry(prof, 64), chrome, 'base');
    g.add(base);
    const felt = mesh(new THREE.CylinderGeometry(baseR - 0.01, baseR - 0.01, 0.002, 48), std('#222', { roughness: 1 }), 'felt');
    felt.position.y = 0.001;
    g.add(felt);
    // Foot switch on the cord side
    const sw = mesh(new THREE.CylinderGeometry(0.018, 0.02, 0.012, 24), std('#e8e8e8', { roughness: 0.5 }), 'switch');
    sw.position.set(0.0, 0.006, -0.32);
    g.add(sw);

    const tubeR = 0.008;
    const up = new THREE.Vector3(0, 1, 0);
    GLOBES.forEach((gl, i) => {
      // Each tube rises almost vertically from its own socket on the base dome
      const start = new THREE.Vector3(gl.bx, 0.02, gl.bz);
      const sock = mesh(new THREE.CylinderGeometry(0.014, 0.018, 0.02, 32), chrome, 'socket');
      sock.position.set(gl.bx, 0.03, gl.bz);
      g.add(sock);
      const cy = gl.y * k;
      const end = new THREE.Vector3(gl.x, cy - R * 0.92, gl.z); // tube top = fitter under the globe
      const dir = end.clone().sub(start);
      const len = dir.length();
      const tube = mesh(new THREE.CylinderGeometry(tubeR, tubeR, len, 24), stemChrome, 'stem');
      tube.position.copy(start).addScaledVector(dir, 0.5);
      tube.quaternion.setFromUnitVectors(up, dir.normalize());
      g.add(tube);

      // Lamp holder cup
      const cup = mesh(new THREE.CylinderGeometry(0.022, 0.014, 0.03, 36), chrome, 'holder');
      cup.position.set(gl.x, cy - R * 0.92 + 0.01, gl.z);
      g.add(cup);

      // Opal glass globe, with the neck opening at the bottom
      const globeGeo = new THREE.SphereGeometry(R, 56, 40, 0, Math.PI * 2, 0, Math.PI * 0.86);
      // On: WHITE opal (the camera sees the glass near-white; only the light it casts is warm), so the glow colour is
      // the lamp colour pulled glowWhite (80 %) towards white. Off: milky glass with a clear-coat sheen.
      const glow = warm.clone().lerp(new THREE.Color('#ffffff'), p.glowWhite ?? 0.8);
      const mat = p.on
        // lit glass: what you see is mostly the light coming through it, so its diffuse response to the room is lowered
        ? opalGlow(phys(new THREE.Color(p.glassColor).multiplyScalar(0.4), { roughness: 0.55, emissive: glow, emissiveIntensity: p.glow }))
        : phys(p.glassColor, { roughness: 0.3, transmission: 0.15, thickness: 0.003, clearcoat: 0.6 });
      mat.side = THREE.DoubleSide;
      if (p.on) mat.userData.emissive = true;
      const globe = mesh(globeGeo, mat, gl.name);
      globe.castShadow = false;
      globe.receiveShadow = false;
      globe.position.set(gl.x, cy, gl.z);
      g.add(globe);

      if (p.on && p.intensity > 0) {
        const light = new THREE.PointLight(warm, p.intensity, 0, 2);
        light.name = gl.name + '-light';
        light.position.set(gl.x, cy, gl.z);
        light.userData.assetLight = true;
        light.castShadow = i === 0; // one shadow-caster to keep it cheap
        light.shadow.mapSize.set(512, 512);
        light.shadow.camera.near = R * 1.05;
        g.add(light);
      }
    });
    return g;
  },
};
