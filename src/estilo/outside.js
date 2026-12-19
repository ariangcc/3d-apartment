import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { toon } from './toon.js';
import { GLSL_COMMON } from '../glsl.js';
import { LEDGE } from './room.js';

// A coastal city as a toy diorama: painterly gradient sky with a cartoon sun/moon and stars, puffy toon clouds,
// two layers of far mountains (cel-split faces + snow caps, fading into the air), a strip of inlet,
// pastel rounded towers with windows that light up at night, chunky rain and drops splashing on the ledge.

export const STREET_Y = -12;
export const envUniforms = {
  uNight: { value: 0 },
  uRain: { value: 1 },
  uTime: { value: 0 },
  uSkyTop: { value: new THREE.Color() },
  uSkyHorizon: { value: new THREE.Color() },
  uSunDir: { value: new THREE.Vector3(0.42, 0.13, -1).normalize() },
};

function seeded(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s ^ (s >>> 15), s | 1) + 0x6d2b79f5) | 0), ((s ^ (s >>> 7)) >>> 0) / 4294967296);
}

export function createOutside(scene) {
  const group = new THREE.Group();
  const rnd = seeded(604);
  group.add(sky());
  const clouds = makeClouds(rnd);
  group.add(clouds.group);
  group.add(mountainLayer(-760, 230, 0.0011, 3, 0.5), mountainLayer(-560, 120, 0.0024, 11, 0.22));
  group.add(water(), ground());
  group.add(city(rnd));
  group.add(trees(rnd));
  const rain = makeRain(rnd);
  group.add(rain);
  const splash = makeSplashes(rnd);
  group.add(splash.group);
  scene.add(group);
  return {
    group,
    update(dt, t) {
      envUniforms.uTime.value = t;
      clouds.update(dt, t);
      splash.update(dt, envUniforms.uRain.value);
    },
  };
}

function sky() {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: envUniforms,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: GLSL_COMMON + /* glsl */ `
      uniform float uNight, uTime, uRain; uniform vec3 uSkyTop, uSkyHorizon, uSunDir; varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0., 1.);
        vec3 col = mix(uSkyHorizon, uSkyTop, pow(smoothstep(-.02, .6, h), .7));
        // a soft painterly band of haze just above the horizon
        col = mix(col, uSkyHorizon * 1.08, smoothstep(.12, .0, abs(d.y - .03)) * .5);
        float sd = dot(d, uSunDir);
        // sun: crisp disc + a ring + a big halo (all HDR, so bloom picks them up)
        float sun = smoothstep(.9988, .9991, sd);
        float halo = pow(max(sd, 0.), 60.) * .6 + pow(max(sd, 0.), 8.) * .12;
        vec3 sunCol = vec3(1., .86, .55);
        col += (1. - uNight) * (sun * vec3(5., 4.4, 3.) + halo * sunCol);
        // moon: same place, a crescent cut by an offset disc
        vec3 md = normalize(uSunDir + vec3(.018, .012, 0.));
        float moon = smoothstep(.9990, .9992, sd) * (1. - smoothstep(.9990, .9992, dot(d, md)));
        col += uNight * (moon * vec3(3.4, 3.1, 2.2) + pow(max(sd, 0.), 40.) * vec3(.25, .3, .6) * .5);
        // stars: one per cell, twinkling, only at night and above the haze
        vec2 sp = vec2(atan(d.x, -d.z), d.y) * vec2(90., 90.);
        vec2 id = floor(sp), f = fract(sp) - .5;
        float r = hash21(id);
        float star = step(.92, r) * smoothstep(.12, .0, length(f + (hash22(id) - .5) * .6)) * (.6 + .4 * sin(uTime * (2. + r * 4.) + r * 40.));
        col += uNight * star * smoothstep(.08, .25, d.y) * vec3(1.6, 1.5, 1.2) * (1. - .7 * uRain);
        gl_FragColor = vec4(col, 1.);
      }`,
  });
  const m = new THREE.Mesh(new THREE.SphereGeometry(1500, 48, 24), mat);
  m.renderOrder = -1;
  m.frustumCulled = false;
  return m;
}

function makeClouds(rnd) {
  const group = new THREE.Group();
  const mat = toon(0xffffff, { rim: 1.2 });
  const geo = new THREE.IcosahedronGeometry(1, 3);
  const list = [];
  for (let c = 0; c < 9; c++) {
    const g = new THREE.Group();
    const n = 5 + Math.floor(rnd() * 4);
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(geo, mat);
      const r = 10 + rnd() * 12 * (1 - Math.abs(i - n / 2) / n);
      m.scale.setScalar(r);
      m.position.set((i - n / 2) * 13 + rnd() * 6, r * 0.35 + rnd() * 5, rnd() * 8);
      g.add(m);
    }
    const flat = new THREE.Mesh(geo, mat); // flat bottom: a squashed sphere under the puffs
    flat.scale.set(n * 8, 6, 12); flat.position.y = 2;
    g.add(flat);
    g.position.set(-500 + c * 120 + rnd() * 50, 40 + rnd() * 45, -420 - rnd() * 200);
    g.scale.setScalar(0.8 + rnd() * 0.6);
    group.add(g);
    list.push({ g, v: 2 + rnd() * 2.5 });
  }
  return {
    group,
    update(dt, t) {
      for (const { g, v } of list) {
        g.position.x += v * dt;
        if (g.position.x > 620) g.position.x = -620;
        g.children.forEach((m, i) => { if (i < g.children.length - 1) m.position.y += Math.sin(t * 0.6 + i) * 0.004; });
      }
    },
  };
}

// A mountain range as a strip of quads: ridge from noise (plus a twin peak),
// cel-split light/shade faces from the ridge slope, snow caps, and a heavy aerial-perspective mix towards the sky.
function mountainLayer(z, height, freq, seed, haze) {
  const N = 260, X0 = -1400, X1 = 1400;
  const ridge = (x) => {
    let y = 0, a = 1, f = freq;
    for (let o = 0; o < 4; o++) { y += a * (Math.sin(x * f + seed * 1.7 * (o + 1)) * 0.5 + Math.sin(x * f * 1.73 + seed * 3.1 + o) * 0.5); a *= 0.45; f *= 2.1; }
    let h = height * (0.55 + 0.45 * y);
    if (seed === 3) h += 120 * Math.exp(-(((x + 230) / 30) ** 2)) + 110 * Math.exp(-(((x + 150) / 28) ** 2));
    return h;
  };
  const pos = [], aRidge = [], aSlope = [], idx = [];
  for (let i = 0; i <= N; i++) {
    const x = X0 + (X1 - X0) * (i / N);
    const r = ridge(x);
    const slope = (ridge(x + 6) - ridge(x - 6)) / 12;
    pos.push(x, STREET_Y - 20, 0, x, STREET_Y + r, 0);
    aRidge.push(r, r); aSlope.push(slope, slope);
    if (i < N) { const b = i * 2; idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3); }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aRidge', new THREE.Float32BufferAttribute(aRidge, 1));
  geo.setAttribute('aSlope', new THREE.Float32BufferAttribute(aSlope, 1));
  geo.setIndex(idx);
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...envUniforms, uHaze: { value: haze } },
    vertexShader: /* glsl */ `
      attribute float aRidge, aSlope; varying float vRidge, vSlope; varying vec3 vW;
      void main(){ vRidge = aRidge; vSlope = aSlope; vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: GLSL_COMMON + /* glsl */ `
      uniform float uNight, uHaze; uniform vec3 uSkyHorizon, uSunDir; varying float vRidge, vSlope; varying vec3 vW;
      void main(){
        float y = vW.y - (${STREET_Y.toFixed(1)});
        float n = noise(vW.xy * vec2(.03, .05));
        // faces towards the sun get the light tone, the rest the shade tone (2 tones, painterly edge)
        float lit = smoothstep(-.05, .05, -vSlope * sign(uSunDir.x) + (n - .5) * .5);
        vec3 shade = mix(vec3(.24, .36, .78), vec3(.08, .1, .3), uNight);
        vec3 light = mix(vec3(.42, .7, .82), vec3(.16, .2, .45), uNight);
        vec3 col = mix(shade, light, lit);
        float snow = smoothstep(vRidge - 38. - n * 30., vRidge - 34. - n * 30., y) * step(140., vRidge);
        col = mix(col, mix(mix(vec3(.72, .8, 1.), vec3(1.), lit), vec3(.35, .4, .7), uNight), snow);
        col = mix(col, uSkyHorizon, uHaze + (1. - uHaze) * smoothstep(80., -10., y) * .4);
        gl_FragColor = vec4(col, 1.);
      }`,
  });
  const m = new THREE.Mesh(geo, mat);
  m.position.z = z;
  m.frustumCulled = false;
  return m;
}

function water() {
  const geo = new THREE.PlaneGeometry(3000, 220);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    uniforms: envUniforms,
    vertexShader: /* glsl */ `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: GLSL_COMMON + /* glsl */ `
      uniform float uNight, uTime; uniform vec3 uSkyHorizon; varying vec3 vW;
      void main(){
        vec3 col = mix(vec3(.12, .5, .95), vec3(.04, .08, .28), uNight);
        float glint = step(.86, noise(vec2(vW.x * .08 + uTime * .3, vW.z * .4)));
        col += glint * mix(vec3(.9, 1., 1.), vec3(1., .75, .4), uNight) * .8;
        col = mix(col, uSkyHorizon, .35);
        gl_FragColor = vec4(col, 1.);
      }`,
  });
  const m = new THREE.Mesh(geo, mat);
  m.position.set(0, STREET_Y + 0.2, -430);
  return m;
}

function ground() {
  const geo = new THREE.PlaneGeometry(3000, 330);
  geo.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(geo, toon(0x7fcf6a, { rim: 0 }));
  m.position.set(0, STREET_Y, -165);
  m.receiveShadow = false;
  return m;
}

// Pastel rounded towers. Windows are painted in the fragment shader from each instance's size; at night some light up.
function city(rnd) {
  const N = 110;
  const geo = new RoundedBoxGeometry(1, 1, 1, 2, 0.05);
  geo.translate(0, 0.5, 0);
  const pastel = [0xff8f8f, 0xffc56b, 0x8fe3c7, 0x8fc3ff, 0xc9a4ff, 0xfff0c9, 0xff9fd0, 0x9ff0a0];
  const mat = toon(0xffffff, {
    rim: 0.8,
    patchKey: 'city',
    patch(s) {
      s.uniforms.uNight = envUniforms.uNight;
      s.vertexShader = 'varying vec3 vLocal, vObjN; varying float vSeed;\n' + s.vertexShader.replace('#include <project_vertex>', /* glsl */ `
        #include <project_vertex>
        vec3 sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vLocal = (position + vec3(.5, 0., .5)) * sc; vObjN = normal; vSeed = fract(instanceMatrix[3].x * .137 + instanceMatrix[3].z * .071);`);
      s.fragmentShader = 'uniform float uNight; varying vec3 vLocal, vObjN; varying float vSeed;\n' + GLSL_COMMON + s.fragmentShader
        .replace('#include <color_fragment>', /* glsl */ `
          #include <color_fragment>
          vec3 on_ = normalize(vObjN);
          bool side = abs(on_.x) > .5;
          float roof = step(.5, on_.y);
          vec2 g = vec2(side ? vLocal.z : vLocal.x, vLocal.y) / vec2(3.2, 3.4);
          vec2 cid = floor(g), cf = fract(g);
          float win = step(.2, cf.x) * step(cf.x, .8) * step(.25, cf.y) * step(cf.y, .78) * (1. - roof) * step(1., cid.y);
          float hs = hash21(cid + vec2(side ? 7. : 3., vSeed * 91.));
          float lightOn = step(hs, mix(.0, .55, uNight));
          vec3 glass = mix(vec3(.55, .85, 1.), vec3(.12, .14, .3), uNight);
          glass += step(.88, fract(cf.x * .6 + cf.y * .9)) * .25 * (1. - uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, glass, win);
          diffuseColor.rgb *= 1. - roof * .15;`)
        .replace('#include <aomap_fragment>', /* glsl */ `
          #include <aomap_fragment>
          totalEmissiveRadiance += win * lightOn * mix(vec3(1., .72, .36), vec3(.6, .85, 1.), step(.8, hs)) * 1.6;`);
    },
  });
  const mesh = new THREE.InstancedMesh(geo, mat, N);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), c = new THREE.Color();
  for (let i = 0; i < N; i++) {
    const near = i < 26;
    const z = near ? -34 - rnd() * 40 : -170 - Math.pow(rnd(), 0.9) * 230;
    const x = (rnd() * 2 - 1) * (Math.abs(z) * 0.75 + 20);
    const downtown = 1 + 0.9 * Math.exp(-(((x + 60) / 90) ** 2));
    const h = near ? 4 + rnd() * 6 : (5 + Math.pow(rnd(), 3) * 26) * downtown;
    const w = near ? 10 + rnd() * 10 : 9 + rnd() * 14;
    const d = 9 + rnd() * 12;
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), near ? 0 : (rnd() - 0.5) * 0.3);
    m4.compose(new THREE.Vector3(x, STREET_Y, z), q, new THREE.Vector3(w, h, d));
    mesh.setMatrixAt(i, m4);
    mesh.setColorAt(i, c.set(pastel[Math.floor(rnd() * pastel.length)]));
  }
  mesh.frustumCulled = false;
  return mesh;
}

function trees(rnd) {
  const g = new THREE.Group();
  const crown = toon(0x3fbf4f, { rim: 1 });
  const crown2 = toon(0x6bd65a, { rim: 1 });
  const trunk = toon(0x9a5a34);
  const geo = new THREE.IcosahedronGeometry(1, 2);
  for (let i = 0; i < 40; i++) {
    const x = -90 + i * 4.6 + rnd() * 2, z = -19 - rnd() * 3;
    const t = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.45, 4, 6), trunk);
    t.position.set(x, STREET_Y + 2, z);
    const c = new THREE.Mesh(geo, i % 2 ? crown : crown2);
    const r = 2.4 + rnd() * 1.2;
    c.scale.set(r, r * 1.1, r); c.position.set(x, STREET_Y + 4 + r * 0.8, z);
    g.add(t, c);
  }
  return g;
}

// Rain: instanced streaks animated entirely in the vertex shader.
function makeRain(rnd) {
  const N = 900;
  const base = new THREE.BoxGeometry(0.012, 0.42, 0.012);
  const geo = new THREE.InstancedBufferGeometry().copy(base);
  geo.instanceCount = N;
  const off = new Float32Array(N * 4);
  for (let i = 0; i < N; i++) {
    const z = -0.8 - Math.pow(rnd(), 1.6) * 24;
    off.set([(rnd() - 0.5) * (6 + Math.abs(z) * 1.3), rnd(), z, 8 + rnd() * 4], i * 4);
  }
  geo.setAttribute('aOff', new THREE.InstancedBufferAttribute(off, 4));
  const mat = new THREE.ShaderMaterial({
    uniforms: envUniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      attribute vec4 aOff; uniform float uTime, uRain; varying float vA;
      void main(){
        float span = 16.;
        float y = mod(aOff.y * span - uTime * aOff.w, span) - 9.;
        vec3 p = position * (1. + -aOff.z * .03) + vec3(aOff.x + y * .04, y + 1.5, aOff.z);
        vA = step(fract(aOff.y * 7.31), uRain);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.);
      }`,
    fragmentShader: /* glsl */ `
      uniform float uNight; varying float vA;
      void main(){ if (vA < .5) discard; gl_FragColor = vec4(mix(vec3(.85, .95, 1.), vec3(.55, .65, 1.), uNight), .55); }`,
  });
  const m = new THREE.Mesh(geo, mat);
  m.frustumCulled = false;
  return m;
}

// Drops hitting the outside ledge: a stretched falling drop, an impact squash, then a crown of droplets.
function makeSplashes(rnd) {
  const group = new THREE.Group();
  const N = 16, K = 3;
  const mat = new THREE.MeshBasicMaterial({ color: 0xd9f4ff });
  const drop = new THREE.InstancedMesh(new THREE.SphereGeometry(0.012, 10, 8), mat, N);
  const bits = new THREE.InstancedMesh(new THREE.SphereGeometry(0.006, 8, 6), mat, N * K);
  drop.frustumCulled = bits.frustumCulled = false;
  group.add(drop, bits);
  const st = Array.from({ length: N }, () => ({ x: 0, z: 0, t: rnd() * 1.5, ang: rnd() * 6.28 }));
  const reset = (s) => { s.x = (rnd() - 0.5) * 2.0; s.z = LEDGE.z + 0.15 - rnd() * 0.3; s.t = -rnd() * 1.2; s.ang = rnd() * 6.28; };
  st.forEach(reset);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
  const FALL = 0.32, SPLAT = 0.07, BITS = 0.32;
  return {
    group,
    update(dt, rain) {
      for (let i = 0; i < N; i++) {
        const s = st[i];
        s.t += dt;
        let vis = rain > 0.5 && s.t > 0;
        if (s.t < FALL) { // falling: stretched along the motion
          const k = s.t / FALL;
          p.set(s.x, LEDGE.y + (1 - k * k) * 1.2, s.z); sc.set(0.7, 2.6, 0.7);
        } else if (s.t < FALL + SPLAT) { // impact: squash flat and wide
          p.set(s.x, LEDGE.y + 0.003, s.z); sc.set(2.2, 0.35, 2.2);
        } else { p.set(0, -99, 0); sc.set(0, 0, 0); }
        m4.compose(p, q, vis ? sc : sc.set(0, 0, 0));
        drop.setMatrixAt(i, m4);
        for (let j = 0; j < K; j++) {
          const bt = s.t - FALL;
          if (vis && bt > 0 && bt < BITS) {
            const a = s.ang + (j / K) * Math.PI * 2;
            const r = bt * 0.35;
            p.set(s.x + Math.cos(a) * r, LEDGE.y + 0.005 + 1.0 * bt - 6 * bt * bt, s.z + Math.sin(a) * r);
            const ss = 1 - bt / BITS;
            sc.set(ss, ss * 1.3, ss);
          } else { p.set(0, -99, 0); sc.set(0, 0, 0); }
          m4.compose(p, q, sc);
          bits.setMatrixAt(i * K + j, m4);
        }
        if (s.t > FALL + BITS) reset(s);
      }
      drop.instanceMatrix.needsUpdate = true;
      bits.instanceMatrix.needsUpdate = true;
    },
  };
}
