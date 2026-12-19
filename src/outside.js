import * as THREE from 'three';
import { GLSL_COMMON } from './glsl.js';

// Everything beyond the glass. Units are metres; the window sits at z = 0 and the street runs along x below it.
// This scene is rendered to a texture every frame, and the glass samples that texture through its raindrops.
export const STREET_Y = -14; // eye height above the street (example)

const DAY_HORIZON = new THREE.Color(0.62, 0.66, 0.70);
const NIGHT_HORIZON = new THREE.Color(0.11, 0.075, 0.07); // low cloud lit orange by the city

function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s ^ (s >>> 15), s | 1) + 0x6d2b79f5) | 0), ((s ^ (s >>> 7)) >>> 0) / 4294967296);
}

export function createOutside() {
  const scene = new THREE.Scene();
  const u = {
    uTime: { value: 0 },
    uNight: { value: 1 },
    uRain: { value: 0.7 },
    uFogColor: { value: NIGHT_HORIZON.clone() },
    uPx: { value: 800 },
  };
  const rnd = seeded(49);

  scene.add(sky(u));
  scene.add(mountains(u));
  scene.add(ground(u));
  const { mesh: blocks, tops } = buildings(u, rnd);
  scene.add(blocks);
  scene.add(lights(u, rnd, tops));
  scene.add(rain(u, rnd));

  return {
    scene,
    uniforms: u,
    update(t, night, rainAmount) {
      u.uTime.value = t;
      u.uNight.value = night;
      u.uRain.value = rainAmount;
      u.uFogColor.value.copy(DAY_HORIZON).lerp(NIGHT_HORIZON, night);
    },
  };
}

function sky(u) {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: u,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: GLSL_COMMON + /* glsl */ `
      uniform float uTime, uNight; uniform vec3 uFogColor; varying vec3 vDir;
      void main(){
        float h = clamp(vDir.y, 0., 1.);
        vec3 top = mix(vec3(.40, .45, .52), vec3(.010, .013, .024), uNight);
        vec3 col = mix(uFogColor, top, smoothstep(0., .35, h));
        // low, fast rain cloud: grey by day, a dull orange underside at night
        vec2 cp = vDir.xz / (vDir.y + .08) * 1.2 + vec2(uTime * .012, uTime * .004);
        float c = fbm(cp * 1.6);
        vec3 cloud = mix(vec3(.55, .58, .62), vec3(.09, .06, .055), uNight);
        col = mix(col, cloud, smoothstep(.38, .8, c) * .85 * smoothstep(-.02, .1, vDir.y));
        gl_FragColor = vec4(col, 1.);
      }`,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(4000, 48, 24), mat);
  m.renderOrder = -1;
  return m;
}

// The far mountains: a far plane whose top edge is cut by noise.
function mountains(u) {
  const geo = new THREE.PlaneGeometry(9000, 1400);
  geo.translate(0, 700 + STREET_Y, 0);
  const mat = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main(){ vec4 w = modelMatrix * vec4(position, 1.); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: GLSL_COMMON + /* glsl */ `
      uniform float uNight; uniform vec3 uFogColor; varying vec3 vWorld;
      void main(){
        float x = vWorld.x, y = vWorld.y - (${STREET_Y.toFixed(1)});
        float ridge = 380. + 460. * fbm(vec2(x * .0007, 1.3)) + 140. * fbm(vec2(x * .004, 4.));
        if (y > ridge) discard;
        vec3 rock = mix(vec3(.20, .24, .28), vec3(.018, .022, .032), uNight);
        float snow = smoothstep(ridge - 110., ridge - 30., y) * step(620., ridge);
        rock = mix(rock, mix(vec3(.75, .78, .82), vec3(.05, .05, .06), uNight), snow);
        gl_FragColor = vec4(mix(rock, uFogColor, .5), 1.);
      }`,
  });
  const m = new THREE.Mesh(geo, mat);
  m.position.z = -2600;
  return m;
}

// Wet ground: the street below the window, with streetlight reflections smeared towards us.
function ground(u) {
  const geo = new THREE.PlaneGeometry(6000, 6000);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main(){ vec4 w = modelMatrix * vec4(position, 1.); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: GLSL_COMMON + /* glsl */ `
      uniform float uTime, uNight, uRain; uniform vec3 uFogColor; varying vec3 vWorld;
      void main(){
        float x = vWorld.x, z = vWorld.z;
        float road = smoothstep(-31.5, -31., z) * smoothstep(-19., -19.5, z);
        vec3 asphalt = mix(vec3(.10, .10, .11), vec3(.008, .008, .010), uNight);
        vec3 walk = mix(vec3(.22, .22, .23), vec3(.02, .02, .022), uNight);
        vec3 col = mix(walk, asphalt, road);
        // dashed centre line
        float dash = step(.5, fract(x / 6.)) * smoothstep(.12, .0, abs(z + 25.25));
        col += dash * mix(vec3(.5, .45, .2), vec3(.05, .045, .02), uNight);
        // wet sheen and lamp reflections (lamps every 28 m on both kerbs)
        float wet = .35 + .65 * uRain;
        float dx = abs(mod(x + 14., 28.) - 14.);
        float streak = exp(-dx * dx * .06) * (exp(-pow((z + 21.5) * .22, 2.)) + exp(-pow((z + 29.) * .3, 2.)) * .6);
        float ripple = .75 + .25 * noise(vec2(x * 2., z * 2. + uTime * 3.));
        col += vec3(1., .82, .58) * streak * ripple * wet * mix(.1, 1.6, uNight);
        col += uFogColor * .18 * wet;
        float dist = length(vWorld - cameraPosition);
        col = mix(col, uFogColor, 1. - exp(-dist * .0016));
        gl_FragColor = vec4(col, 1.);
      }`,
  });
  const m = new THREE.Mesh(geo, mat);
  m.position.set(0, STREET_Y, -2900);
  return m;
}

// Instanced blocks. Windows are drawn in the fragment shader from each block's size; each window turns on and off on
// its own slow clock, and more of them are lit at night.
function buildings(u, rnd) {
  const N = 360;
  const geo = new THREE.BoxGeometry(1, 1, 1);
  geo.translate(0, 0.5, 0);
  const size = new Float32Array(N * 3);
  const seed = new Float32Array(N);
  const tops = [];
  const mesh = new THREE.InstancedMesh(geo, null, N);
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  for (let i = 0; i < N; i++) {
    const near = i < 40;
    const z = near ? -40 - rnd() * 25 : -70 - Math.pow(rnd(), 1.2) * 1100;
    const x = (rnd() * 2 - 1) * (Math.abs(z) * 0.9 + 60);
    const downtown = 1 + 2.2 * Math.exp(-((x + 120) ** 2) / (2 * 260 ** 2)) * Math.exp(-((z + 350) ** 2) / (2 * 300 ** 2));
    // low-rise across the street, towers further back: nothing close may rise past the view
    const h = near ? 6 + rnd() * 9 : Math.min((12 + Math.pow(rnd(), 2) * 70) * downtown, 6 + (Math.abs(z) - 40) * 0.13);
    const w = 14 + rnd() * 26;
    const d = 14 + rnd() * 22;
    m4.compose(new THREE.Vector3(x, STREET_Y, z), q, new THREE.Vector3(w, h, d));
    mesh.setMatrixAt(i, m4);
    size.set([w, h, d], i * 3);
    seed[i] = rnd();
    if (h > 75) tops.push(new THREE.Vector3(x, STREET_Y + h + 1, z));
  }
  geo.setAttribute('aSize', new THREE.InstancedBufferAttribute(size, 3));
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 1));
  mesh.material = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: /* glsl */ `
      attribute vec3 aSize; attribute float aSeed;
      varying vec3 vLocal, vN, vWorld; varying float vSeed;
      void main(){
        vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.);
        vWorld = w.xyz; vLocal = (position + vec3(.5, 0., .5)) * aSize; vN = normal; vSeed = aSeed;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: GLSL_COMMON + /* glsl */ `
      uniform float uTime, uNight; uniform vec3 uFogColor;
      varying vec3 vLocal, vN, vWorld; varying float vSeed;
      void main(){
        vec3 n = normalize(vN);
        float roof = step(.5, n.y);
        bool side = abs(n.x) > .5;
        float u = side ? vLocal.z : vLocal.x;
        float face = side ? (n.x > 0. ? 1. : 2.) : (n.z > 0. ? 3. : 4.);
        vec2 g = vec2(u, vLocal.y) / vec2(3.4, 3.6);
        vec2 id = floor(g), f = fract(g);
        float win = step(.16, f.x) * step(f.x, .84) * step(.22, f.y) * step(f.y, .80) * (1. - roof) * step(1., id.y);
        float hs = hash21(id + vec2(face * 17.3, vSeed * 113.));
        float epoch = floor(uTime / (25. + hs * 80.) + hs * 7.);
        float on = step(hash21(id * 1.7 + epoch + vSeed * 31.), mix(.10, .48, uNight));
        float hc = hash21(id + vSeed * 7.);
        vec3 lc = hc < .62 ? vec3(1., .70, .40) : (hc < .9 ? vec3(.72, .82, 1.) : vec3(.35, .5, 1.));
        float flick = hc >= .9 ? .65 + .35 * sin(uTime * 6. + hs * 40.) * sin(uTime * 2.3 + hs * 9.) : 1.;
        float shade = side ? .78 : 1.;
        vec3 base = mix(vec3(.30, .32, .35) * (.7 + .6 * hash11(vSeed * 91.)) * shade, vec3(.010, .011, .016), uNight);
        base = mix(base, base * 1.3 + uFogColor * .12, win * (1. - on));
        vec3 col = base + win * on * lc * flick * mix(.4, 1.7, uNight);
        float dist = length(vWorld - cameraPosition);
        col = mix(col, uFogColor, 1. - exp(-dist * .0017));
        gl_FragColor = vec4(col, 1.);
      }`,
  });
  return { mesh, tops };
}

// Point lights drawn as soft sprites: streetlamps, cars, aviation beacons, the far shore and a ski hill's lit runs.
function lights(u, rnd, tops) {
  const pos = [], col = [], size = [], vel = [], blink = [];
  const add = (x, y, z, c, s, v = 0, b = 0) => { pos.push(x, y, z); col.push(...c); size.push(s); vel.push(v); blink.push(b); };
  const lamp = [4.0, 3.2, 2.2];
  for (let x = -600; x <= 600; x += 28) {
    add(x, STREET_Y + 8, -18.5, lamp, 1.3);
    add(x + 14, STREET_Y + 8, -32.5, lamp, 1.3);
  }
  // two lanes of traffic, wrapping every 1200 m
  for (let i = 0; i < 16; i++) {
    const x = rnd() * 1200 - 600, v = 11 + rnd() * 5;
    add(x + 2, STREET_Y + 0.7, -23, [5, 4.6, 4], 0.55, v);
    add(x - 2, STREET_Y + 0.8, -23, [3, 0.2, 0.1], 0.45, v);
  }
  for (let i = 0; i < 16; i++) {
    const x = rnd() * 1200 - 600, v = -(10 + rnd() * 6);
    add(x - 2, STREET_Y + 0.7, -28, [5, 4.6, 4], 0.55, v);
    add(x + 2, STREET_Y + 0.8, -28, [3, 0.2, 0.1], 0.45, v);
  }
  for (const t of tops) add(t.x, t.y, t.z, [4, 0.3, 0.2], 3, 0, 0.55 + rnd() * 0.3);
  // the far shore's town at the foot of the mountains
  for (let i = 0; i < 700; i++) {
    const warm = rnd() < 0.7;
    add(rnd() * 5000 - 2500, STREET_Y + 4 + rnd() * 70, -1300 - rnd() * 1200, warm ? [2.2, 1.6, 1] : [1.4, 1.6, 2], 3 + rnd() * 3);
  }
  // a lit ski run climbing the slope
  for (let i = 0; i < 46; i++) {
    add(-1150 + i * 8 + rnd() * 6, STREET_Y + 140 + i * 6.5, -2590, [2.6, 2.4, 2.1], 7);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aColor', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aSize', new THREE.Float32BufferAttribute(size, 1));
  geo.setAttribute('aVel', new THREE.Float32BufferAttribute(vel, 1));
  geo.setAttribute('aBlink', new THREE.Float32BufferAttribute(blink, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: u,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute vec3 aColor; attribute float aSize, aVel, aBlink;
      uniform float uTime, uNight, uPx; varying vec3 vC; varying float vA;
      void main(){
        vec3 p = position;
        if (aVel != 0.) p.x = mod(p.x + aVel * uTime + 600., 1200.) - 600.;
        vec4 mv = modelViewMatrix * vec4(p, 1.);
        gl_PointSize = clamp(aSize * uPx / -mv.z, 1.5, 120.);
        float on = aBlink > 0. ? step(.82, fract(uTime * aBlink + position.x * .013)) : 1.;
        vA = on * mix(.12, 1., uNight) * mix(1., .4, 1. - exp(length(mv.xyz) * -.0012));
        vC = aColor;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vC; varying float vA;
      void main(){
        float d = length(gl_PointCoord - .5) * 2.;
        float a = exp(-d * d * 5.) * .55 + exp(-d * d * 40.);
        gl_FragColor = vec4(vC * vA * a, 1.);
      }`,
  });
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  return pts;
}

// Rain between the window and the buildings across the street. Each streak falls in the vertex shader.
function rain(u, rnd) {
  const N = 3000, SPAN = 40, Y0 = STREET_Y;
  const pos = new Float32Array(N * 6), end = new Float32Array(N * 2), speed = new Float32Array(N * 2), thr = new Float32Array(N * 2);
  for (let i = 0; i < N; i++) {
    const x = (rnd() - 0.5) * 50, y = Y0 + rnd() * SPAN, z = -1.5 - rnd() * 40, v = 7 + rnd() * 3, t = rnd();
    pos.set([x, y, z, x, y, z], i * 6);
    end[i * 2 + 1] = 1;
    speed[i * 2] = speed[i * 2 + 1] = v;
    thr[i * 2] = thr[i * 2 + 1] = t;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aEnd', new THREE.BufferAttribute(end, 1));
  geo.setAttribute('aSpeed', new THREE.BufferAttribute(speed, 1));
  geo.setAttribute('aThr', new THREE.BufferAttribute(thr, 1));
  const mat = new THREE.ShaderMaterial({
    uniforms: u,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float aEnd, aSpeed, aThr; uniform float uTime, uRain; varying float vA;
      void main(){
        vec3 p = position;
        p.y = mod(p.y - (${Y0.toFixed(1)}) - uTime * aSpeed, ${SPAN.toFixed(1)}) + (${Y0.toFixed(1)}) - aEnd * .045 * aSpeed;
        p.x -= aEnd * .04;
        vec4 mv = modelViewMatrix * vec4(p, 1.);
        vA = step(aThr, uRain) * smoothstep(1.5, 4., length(mv.xyz)) * (.3 + .7 * aEnd);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uNight; varying float vA;
      void main(){ gl_FragColor = vec4(mix(vec3(.5, .55, .6), vec3(.55, .5, .45), uNight) * vA * .35, 1.); }`,
  });
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false;
  return lines;
}
