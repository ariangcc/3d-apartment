import * as THREE from 'three';
import { GLSL_COMMON } from './glsl.js';

// The inside: a wall with the window cut out, its reveal, frame, sill and a mug, plus the glass.
// The glass shows the outside render target, bent through raindrops.
export const WINDOW = { w: 2.4, h: 1.6, y0: 0.75, depth: 0.22 };

export function createRoom() {
  const group = new THREE.Group();
  const { w, h, y0, depth } = WINDOW;
  const x0 = -w / 2, x1 = w / 2, y1 = y0 + h;

  const wallMat = new THREE.MeshStandardMaterial({ color: 0x8a8076, roughness: 0.95 });
  const frameMat = new THREE.MeshStandardMaterial({ color: 0xd9d4cc, roughness: 0.45 });

  const shape = new THREE.Shape();
  shape.moveTo(-8, -2); shape.lineTo(8, -2); shape.lineTo(8, 5); shape.lineTo(-8, 5); shape.lineTo(-8, -2);
  const hole = new THREE.Path();
  hole.moveTo(x0, y0); hole.lineTo(x0, y1); hole.lineTo(x1, y1); hole.lineTo(x1, y0); hole.lineTo(x0, y0);
  shape.holes.push(hole);
  group.add(new THREE.Mesh(new THREE.ShapeGeometry(shape), wallMat));

  const box = (sx, sy, sz, x, y, z, mat) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
    m.position.set(x, y, z);
    group.add(m);
    return m;
  };
  // reveal (the wall's thickness around the opening)
  box(0.02, h, depth, x0 - 0.01, y0 + h / 2, -depth / 2, wallMat);
  box(0.02, h, depth, x1 + 0.01, y0 + h / 2, -depth / 2, wallMat);
  box(w + 0.04, 0.02, depth, 0, y1 + 0.01, -depth / 2, wallMat);
  // frame and mullion, set back in the opening
  const fz = -0.13, ft = 0.06, fd = 0.07;
  box(w, ft, fd, 0, y0 + ft / 2, fz, frameMat);
  box(w, ft, fd, 0, y1 - ft / 2, fz, frameMat);
  box(ft, h, fd, x0 + ft / 2, y0 + h / 2, fz, frameMat);
  box(ft, h, fd, x1 - ft / 2, y0 + h / 2, fz, frameMat);
  box(ft, h, fd, 0, y0 + h / 2, fz, frameMat);
  // sill, sticking into the room
  box(w + 0.3, 0.04, 0.34, 0, y0 - 0.02, 0.04, frameMat);

  // a mug on the sill
  const profile = [[0, 0], [0.042, 0], [0.045, 0.005], [0.046, 0.095], [0.041, 0.095], [0.040, 0.008], [0, 0.008]].map(([x, y]) => new THREE.Vector2(x, y));
  const mug = new THREE.Mesh(new THREE.LatheGeometry(profile, 40), new THREE.MeshStandardMaterial({ color: 0x2f4a5c, roughness: 0.35 }));
  mug.position.set(0.72, y0, 0.08);
  group.add(mug);
  const handle = new THREE.Mesh(new THREE.TorusGeometry(0.026, 0.007, 10, 24, Math.PI), mug.material);
  handle.rotation.z = -Math.PI / 2;
  handle.position.set(0.765, y0 + 0.05, 0.08);
  group.add(handle);

  // light: a warm lamp in the room (on at night) and cool daylight through the window
  const lamp = new THREE.PointLight(0xffb070, 6, 12, 2);
  lamp.position.set(-1.6, 2.4, 1.8);
  group.add(lamp);
  const daylight = new THREE.SpotLight(0xc8d6e6, 20, 10, Math.PI / 3, 0.8, 2);
  daylight.position.set(0, y0 + h * 0.7, -0.6);
  daylight.target.position.set(0, 0.2, 3);
  group.add(daylight, daylight.target);
  const ambient = new THREE.HemisphereLight(0x9aa6b4, 0x3a3029, 0.3);
  group.add(ambient);

  const glass = createGlass();
  glass.position.set(0, y0 + h / 2, -0.15);
  group.add(glass);

  return {
    group,
    glass,
    update(t, night, rainAmount) {
      lamp.intensity = 0.2 + 2.2 * night;
      daylight.intensity = 1 + 7 * (1 - night);
      ambient.intensity = 0.08 + 3 * (1 - night);
      const gu = glass.material.uniforms;
      gu.uTime.value = t;
      gu.uNight.value = night;
      gu.uRain.value = rainAmount;
    },
  };
}

function createGlass() {
  const { w, h } = WINDOW;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      tOutside: { value: null },
      uRes: { value: new THREE.Vector2(1, 1) },
      uPane: { value: new THREE.Vector2(w, h) },
      uTime: { value: 0 },
      uNight: { value: 1 },
      uRain: { value: 0.7 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: GLSL_COMMON + /* glsl */ `
      uniform sampler2D tOutside; uniform vec2 uRes, uPane; uniform float uTime, uNight, uRain;
      varying vec2 vUv;

      // Beads that sit on the glass: one per grid cell, each appearing and drying on its own clock.
      // Returns (direction from the bead's centre scaled by its mask, mask).
      vec3 beads(vec2 p, float t){
        vec2 id = floor(p), f = fract(p) - .5, h = hash22(id);
        vec2 c = (h - .5) * .6;
        float r = mix(.10, .30, hash21(id + 3.1));
        float life = fract(t * .04 + h.x * 7.);
        float alive = step(1. - uRain * .85, h.y) * smoothstep(0., .03, life) * smoothstep(1., .75, life);
        vec2 d = f - c;
        float m = smoothstep(r, r * .7, length(d)) * alive;
        return vec3(d / r * m, m);
      }

      // Drops running down in columns, leaving a trail of small beads above them.
      vec3 runners(vec2 p, float t){
        float col = floor(p.x), hx = hash11(col * 13.7);
        float speed = .7 + hx * 1.6, cycle = 28.;
        float k = t * speed + hx * cycle;
        float running = step(1. - uRain * .55, hash11(col * 3.3 + floor(k / cycle) * 1.37));
        float headY = 18. - mod(k, cycle);
        float wob = .16 * sin(p.y * 1.9 + hx * 6.) * sin(p.y * .63 + hx);
        vec2 f = vec2(fract(p.x) - .5 - wob, p.y - headY);
        vec2 dh = f * vec2(1., .72);
        float m = smoothstep(.24, .17, length(dh));
        vec3 res = vec3(dh / .24 * m, m);
        if (f.y > 0. && f.y < 5.){
          float ty = f.y * 3.;
          vec2 tf = vec2(f.x * 3., fract(ty) - .5);
          float tr = .2 * (1. - f.y / 5.) * step(.35, hash11(floor(ty) + col * 7.));
          float tm = tr > 0. ? smoothstep(tr, tr * .6, length(tf)) : 0.;
          if (tm > res.z) res = vec3(tf / max(tr, .001) * tm * .6, tm);
        }
        return res * running;
      }

      void main(){
        vec2 p = vUv * uPane;
        vec3 d = beads(p * 14., uTime);
        vec3 b2 = beads(p * 30. + 7.3, uTime * 1.3);
        if (b2.z > d.z) d = b2;
        vec3 r = runners(p * 9., uTime);
        if (r.z > d.z) d = r;

        vec2 suv = gl_FragCoord.xy / uRes;
        float mist = (.12 + .3 * uRain) * (.75 + .25 * smoothstep(.5, 0., vUv.y));
        float lod = mix(mist * 4., .4, d.z);
        vec2 lens = -d.xy * .04; // a bead is a small lens: it shows the street behind it upside down
        vec3 col = textureLod(tOutside, suv + lens, lod).rgb;
        col *= 1. - .4 * smoothstep(.55, 1., length(d.xy)) * d.z;
        col += vec3(1., .78, .55) * .025 * uNight * (1. - vUv.x); // faint reflection of the lamp
        gl_FragColor = vec4(col, 1.);
      }`,
  });
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
}
