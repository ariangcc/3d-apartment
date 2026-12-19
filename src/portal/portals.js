import * as THREE from 'three';
import { GLSL_COMMON } from '../glsl.js';

// Portal rendering, the stencil way.
//
// What the public SDK confirms about Portal (sdk2013 src/game/client/viewrender.cpp): the client has two paths,
// g_pPortalRender->DrawPortalsToTextures (:3242, render-to-texture) and DrawPortalsUsingStencils (:4469-4474, "render
// portal views using stencil areas"), tracks a view recursion level (GetViewRecursionLevel, :888) and keeps a
// "depth doubler" texture (:1056). The portal shaders are public too: portal_vs20.fxc projects the surface with an
// alternate view matrix into screen-space texcoords (:62-79) and portal_refract_ps2x.fxc has three stages: warp the
// wall around the hole, cut the hole in the stencil, then draw the noisy rim (:76-222).
// The rest of this file is the textbook algorithm, written for three.js:
//
//   draw(world, camera, level):
//     draw the world where stencil == level
//     for each portal facing the camera:
//       1. draw the portal oval: where it passes the depth test, stencil level -> level+1
//       2. inside that region push depth to the far plane
//       3. camera' = exitFrame * rotY(180) * inverse(entryFrame) * camera
//          projection' = oblique near plane on the exit portal's plane (Lengyel 2005), so nothing behind the exit draws
//       4. draw(destination world, camera', level+1)       (stops at maxDepth: then draw the "static" fill)
//       5. write the portal's own depth back and stencil level+1 -> level
//       6. draw the rim on top, alpha-blended, at this level

const ROT_Y_PI = new THREE.Matrix4().makeRotationY(Math.PI);

export function frameMatrix(position, yRot) {
  return new THREE.Matrix4().compose(new THREE.Vector3(...position), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yRot), new THREE.Vector3(1, 1, 1));
}

// Lengyel, "Oblique View Frustum Depth Projection and Clipping" (JGT 2005): replace the near plane with `planeView`
// (a camera-space plane whose positive side is kept). Rewrites the third row of the projection matrix.
function makeOblique(proj, planeView) {
  const e = proj.elements;
  const c = new THREE.Vector4(planeView.normal.x, planeView.normal.y, planeView.normal.z, planeView.constant);
  const q = new THREE.Vector4(
    (Math.sign(c.x) + e[8]) / e[0],
    (Math.sign(c.y) + e[9]) / e[5],
    -1,
    (1 + e[10]) / e[14],
  );
  c.multiplyScalar(2 / c.dot(q));
  e[2] = c.x; e[6] = c.y; e[10] = c.z + 1; e[14] = c.w;
}

const maskVS = /* glsl */ `
  uniform float uFar;
  void main(){
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
    if (uFar > .5) gl_Position.z = gl_Position.w * .99999; // push to the far plane
  }`;

function maskMaterial(far) {
  return new THREE.ShaderMaterial({
    uniforms: { uFar: { value: far ? 1 : 0 } },
    vertexShader: maskVS,
    fragmentShader: 'void main(){ gl_FragColor = vec4(0.); }',
    colorWrite: false,
    side: THREE.DoubleSide,
    stencilWrite: true,
    stencilFunc: THREE.EqualStencilFunc,
    stencilFail: THREE.KeepStencilOp,
    stencilZFail: THREE.KeepStencilOp,
  });
}

// The rim, after portal_refract_ps2x.fxc stage 2 (:160-222): an outer band outside the hole and an inner band inside it,
// broken up by two noise lookups that warp each other (:178-183), thresholded with a soft border (:186-189), coloured
// through a ramp that brightens towards the top of the oval (:197-203). Our noise is procedural instead of a texture,
// and there's an extra soft halo that lights the wall. Stage 0's darkening ring (:124-128) shows while it opens.
function rimMaterial(colors) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    stencilWrite: true,
    stencilFunc: THREE.EqualStencilFunc,
    uniforms: {
      uTime: { value: 0 },
      uOpen: { value: 1 },
      uScale: { value: 1.3 },
      uStatic: { value: 0 },
      uC0: { value: new THREE.Vector3(...colors[0]) },
      uC1: { value: new THREE.Vector3(...colors[1]) },
      uC2: { value: new THREE.Vector3(...colors[2]) },
      uBright: { value: 6 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vP;
      uniform float uScale;
      void main(){ vP = (uv * 2. - 1.) * uScale; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: GLSL_COMMON + /* glsl */ `
      uniform float uTime, uOpen, uStatic, uBright; uniform vec3 uC0, uC1, uC2;
      varying vec2 vP;
      float linearstep(float a, float b, float x){ return clamp((x - a) / (b - a), 0., 1.); }
      vec3 ramp(float x){ return x < .5 ? mix(uC0, uC1, x * 2.) : mix(uC1, uC2, x * 2. - 1.); }
      void main(){
        const float OUTER = .075, INNER = OUTER * 4.;
        float open = smoothstep(0., 1., clamp(uOpen, 0., 1.));
        float open2 = open * open;
        float d = length(vP);
        float ang = atan(vP.y, vP.x);
        float cut = step(d, open2);                          // 1 inside the hole

        // noise coordinates: around the oval and outwards, scrolling at two speeds
        vec2 n1 = vec2(ang * 3.0 + uTime * .35, d * 4. - uTime * .9);
        vec2 n2 = vec2(ang * 5.0 - uTime * .5, d * 6. - uTime * 1.3);
        float a = fbm(n1);
        float b = fbm(n2 - a * .9);
        a = fbm(n1 - b * .9);
        float noise = (a + b) * .5;

        float outer = (1. - linearstep(open2, open2 + OUTER, d)) * (1. - cut);
        float inner = linearstep(open2 - INNER, open2, d) * cut;
        float mask = outer + inner;
        float border = 1. - smoothstep(mask - .875, mask + .875, noise);
        mask *= border;
        float alpha = clamp(mask * 1.5, 0., 1.);

        float topShift = pow(clamp(vP.y * .5 + .5, 0., 1.), 1.5) * .8 + .2;
        vec3 col = ramp(clamp(pow(border, .5) * topShift * alpha * 1.4, 0., 1.)) * uBright;

        // soft halo on the wall around the oval
        float halo = exp(-max(d - 1., 0.) * 9.) * (1. - cut) * .35 * open;
        col += uC1 * halo * uBright * .4;
        alpha = max(alpha, halo * .6);

        // darkening ring while opening
        float dim = linearstep(open2 - .01, clamp(open * 2., 0., 1.), d);
        float ring = (abs(dim * 2. - 1.) * .15 + .85);
        if (cut < .5 && open < .99) { col *= ring; }

        // "static" fill at the recursion limit (cf. portal_ps2x.fxc ADDSTATIC, :54-72, and portalstaticoverlay)
        if (uStatic > .5 && cut > .5) {
          float s = hash21(floor(vP * 60.) + floor(uTime * 24.));
          vec3 fill = mix(uC0 * .25, uC1 * .6, fbm(vP * 3. + uTime * .2)) + s * .04;
          col = mix(fill * uBright * .25, col, alpha);
          alpha = 1.;
        }
        if (d > 1.3) discard;
        gl_FragColor = vec4(col, alpha);
      }`,
  });
}

const PALETTE = {
  blue: [[0.0, 0.05, 0.25], [0.05, 0.45, 1.0], [0.75, 0.95, 1.0]],
  orange: [[0.3, 0.04, 0.0], [1.0, 0.42, 0.05], [1.0, 0.9, 0.6]],
  city: [[0.05, 0.12, 0.10], [0.25, 0.9, 0.6], [0.85, 1.0, 0.9]],
};

export class Portal {
  constructor({ name, world, frame, size = [0.62, 1.0], color }) {
    this.name = name;
    this.world = world;
    this.frame = frame;
    this.frameInv = frame.clone().invert();
    this.size = size;
    this.dest = null; // { world, frame }
    this.open = 0;

    const oval = new THREE.CircleGeometry(1, 72);
    const scaleM = new THREE.Matrix4().makeScale(size[0], size[1], 1);
    const mk = (geo, mat, z) => {
      const m = new THREE.Mesh(geo, mat);
      m.matrixAutoUpdate = false;
      m.matrix.copy(frame).multiply(new THREE.Matrix4().makeTranslation(0, 0, z)).multiply(scaleM);
      m.frustumCulled = false;
      m.matrixWorldNeedsUpdate = true;
      return m;
    };
    this.mark = mk(oval, maskMaterial(false), 0);
    this.far = mk(oval, maskMaterial(true), 0);
    this.restore = mk(oval, maskMaterial(false), 0);
    this.mark.material.stencilZPass = THREE.IncrementStencilOp;
    this.far.material.depthFunc = THREE.AlwaysDepth;
    this.far.material.depthWrite = true;
    this.restore.material.depthFunc = THREE.AlwaysDepth;
    this.restore.material.depthWrite = true;
    this.restore.material.stencilZPass = THREE.DecrementStencilOp;
    this.mark.material.depthWrite = false;
    this.rim = mk(new THREE.PlaneGeometry(2.6, 2.6), rimMaterial(PALETTE[color]), 0.002);
    this.scaleM = scaleM;
    this.center = new THREE.Vector3().setFromMatrixPosition(frame);
    this.normal = new THREE.Vector3(0, 0, 1).transformDirection(frame);
  }

  setOpen(k) {
    this.open = k;
    this.rim.material.uniforms.uOpen.value = k;
    const s = Math.max(1e-3, Math.pow(THREE.MathUtils.smootherstep(k, 0, 1), 2));
    for (const m of [this.mark, this.far, this.restore]) {
      m.matrix.copy(this.frame).multiply(this.scaleM).multiply(new THREE.Matrix4().makeScale(s, s, 1));
      m.matrixWorldNeedsUpdate = true;
    }
  }

  // camera-to-world of the view seen through this portal
  through(camMatrixWorld, out) {
    return out.copy(this.dest.frame).multiply(ROT_Y_PI).multiply(this.frameInv).multiply(camMatrixWorld);
  }
}

export class PortalRenderer {
  constructor(renderer, { maxDepth = 3 } = {}) {
    this.renderer = renderer;
    this.maxDepth = maxDepth;
    this.portals = [];
    this.cams = Array.from({ length: 8 }, () => {
      const c = new THREE.PerspectiveCamera();
      c.matrixAutoUpdate = false;
      return c;
    });
    this.frustum = new THREE.Frustum();
    this.stats = { views: 0 };
    this._m = new THREE.Matrix4();
    this._plane = new THREE.Plane();
    this._sphere = new THREE.Sphere();
  }

  add(p) { this.portals.push(p); return p; }

  setWorldStencil(world, ref) {
    for (const m of world.materials) {
      m.stencilWrite = true;
      m.stencilFunc = THREE.EqualStencilFunc;
      m.stencilRef = ref;
      m.stencilFail = m.stencilZFail = m.stencilZPass = THREE.KeepStencilOp;
    }
  }

  visible(p, cam, baseProj) {
    if (p.open < 0.02) return false;
    const camPos = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    if (camPos.clone().sub(p.center).dot(p.normal) < 0.005) return false;
    this._m.multiplyMatrices(baseProj, cam.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this._m);
    this._sphere.set(p.center, Math.max(...p.size) * 1.3);
    return this.frustum.intersectsSphere(this._sphere);
  }

  render(world, camera, t) {
    this.stats.views = 0;
    for (const p of this.portals) p.rim.material.uniforms.uTime.value = t;
    camera.updateMatrixWorld();
    this.draw(world, camera, camera.projectionMatrix.clone(), 0);
  }

  draw(world, cam, baseProj, level) {
    const r = this.renderer;
    this.stats.views++;
    this.setWorldStencil(world, level);
    r.render(world.scene, cam);

    for (const p of this.portals) {
      if (p.world !== world || !p.dest || !this.visible(p, cam, baseProj)) continue;
      const rim = p.rim.material;
      rim.stencilRef = level;

      if (level >= this.maxDepth) {
        // recursion limit: no new view, just the static fill
        rim.uniforms.uStatic.value = 1;
        r.render(p.rim, cam);
        rim.uniforms.uStatic.value = 0;
        continue;
      }

      // 1. stencil level -> level+1 where the oval is visible
      p.mark.material.stencilRef = level;
      r.render(p.mark, cam);
      // 2. far depth inside the hole
      p.far.material.stencilRef = level + 1;
      r.render(p.far, cam);
      // 3. the view through the portal
      const vc = this.cams[level + 1];
      p.through(cam.matrixWorld, vc.matrix);
      vc.matrixWorldNeedsUpdate = true;
      vc.updateMatrixWorld(true);
      const dest = p.dest.world;
      const proj = perspectiveLike(new THREE.Matrix4(), baseProj, dest.near, dest.far);
      vc.projectionMatrix.copy(proj);
      const n = new THREE.Vector3(0, 0, 1).transformDirection(p.dest.frame);
      const o = new THREE.Vector3().setFromMatrixPosition(p.dest.frame);
      this._plane.setFromNormalAndCoplanarPoint(n, o).applyMatrix4(vc.matrixWorldInverse);
      makeOblique(vc.projectionMatrix, this._plane);
      vc.projectionMatrixInverse.copy(vc.projectionMatrix).invert();
      // 4. recurse
      this.draw(dest, vc, proj, level + 1);
      // 5. restore this portal's depth, stencil back to level
      p.restore.material.stencilRef = level + 1;
      r.render(p.restore, cam);
      // 6. rim (stencilRef again: the nested views reuse this material at deeper levels)
      rim.stencilRef = level;
      r.render(p.rim, cam);
      this.setWorldStencil(world, level);
    }
  }
}

// Same field of view and aspect as `base`, new near/far.
function perspectiveLike(out, base, near, far) {
  out.copy(base);
  const o = out.elements;
  o[10] = -(far + near) / (far - near);
  o[14] = (-2 * far * near) / (far - near);
  return out;
}
