import * as THREE from 'three';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// HDR -> screen, the Source way (simplified):
// - the scene renders linear HDR into a half-float target (with stencil, for the portals)
// - bloom from the HDR image (Engine_Post_ps2x.fxc adds it at the end, :420-421)
// - auto exposure: Source keeps a luminance histogram of the *tone-mapped* frame and scales exposure so the pixel
//   above which 2% of the screen is brighter lands at 60% of the display range, with a floor on average luminance
//   (src/game/client/viewpostprocess.cpp:81-84 mat_tonemap_percent_target / _percent_bright_pixels / _min_avglum,
//   :680-698), clamped by mat_autoexposure_min/max (:51-52) and smoothed over time. We do the same on a 64x40 readback.
// - a linear scale (FinalOutput's LINEAR_LIGHT_SCALE, common_ps_fxc.h:345-350) followed by a soft shoulder instead of
//   a hard clip, vignette and film grain (Source has a filmgrain shader with $NOISESCALE: filmgrain_dx8_dx9.cpp:31-34).

export function createPost(renderer) {
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const hdr = new THREE.WebGLRenderTarget(size.x, size.y, {
    type: THREE.HalfFloatType,
    depthBuffer: true,
    stencilBuffer: true,
    samples: 4,
  });
  const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.32, 0.55, 1.0);

  const lumRT = new THREE.WebGLRenderTarget(64, 40, { type: THREE.FloatType, depthBuffer: false });
  const lumQuad = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { tHDR: { value: hdr.texture } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D tHDR; varying vec2 vUv;
      void main(){
        vec2 px = 1. / vec2(64., 40.);
        float l = 0.;
        for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++){
          vec3 c = texture2D(tHDR, vUv + (vec2(i, j) - 1.5) * px * .25).rgb;
          l += dot(c, vec3(.2126, .7152, .0722));
        }
        gl_FragColor = vec4(l / 16., 0., 0., 1.);
      }`,
  }));
  const lumBuf = new Float32Array(64 * 40 * 4);
  const lums = new Float32Array(64 * 40);

  const finalQuad = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: {
      tHDR: { value: hdr.texture },
      uExposure: { value: 1 },
      uTime: { value: 0 },
      uRes: { value: new THREE.Vector2(size.x, size.y) },
      uGrain: { value: 0.045 },
      uVignette: { value: 0.32 },
    },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D tHDR; uniform float uExposure, uTime, uGrain, uVignette; uniform vec2 uRes;
      varying vec2 vUv;
      float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
      vec3 shoulder(vec3 x){
        const float k = .78;
        return mix(x, k + (1. - k) * (1. - exp(-(x - k) / (1. - k))), step(k, x));
      }
      vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1. / 2.4)) - .055, step(.0031308, c)); }
      void main(){
        vec3 c = texture2D(tHDR, vUv).rgb * uExposure;
        c = shoulder(max(c, 0.));
        // a touch of the cool Portal grade: shadows lean teal, highlights stay neutral
        float l = dot(c, vec3(.2126, .7152, .0722));
        c = mix(c, c * vec3(.92, 1.0, 1.06), (1. - smoothstep(0., .5, l)) * .6);
        vec2 q = vUv - .5; q.x *= uRes.x / uRes.y;
        c *= 1. - uVignette * smoothstep(.25, 1.1, dot(q, q) * 2.);
        vec3 s = toSRGB(clamp(c, 0., 1.));
        float g = hash(vUv * uRes + fract(uTime * 7.31) * 517.) - .5;
        s += g * uGrain * (1. - s * .6);
        gl_FragColor = vec4(s, 1.);
      }`,
    depthTest: false,
    depthWrite: false,
  }));

  // min/max play the role of env_tonemap_controller / mat_autoexposure_min/max: the designer's bounds.
  const state = { exposure: 1.0, target: 1.0, base: 1.0, min: 0.6, max: 1.8, auto: true, frame: 0 };

  function measure() {
    renderer.setRenderTarget(lumRT);
    lumQuad.render(renderer);
    renderer.readRenderTargetPixels(lumRT, 0, 0, 64, 40, lumBuf);
    let sum = 0;
    for (let i = 0; i < lums.length; i++) {
      // histogram of the tone-mapped frame: values live in 0..1 after the current exposure
      lums[i] = Math.min(1, lumBuf[i * 4] * state.exposure);
      sum += lums[i];
    }
    const sorted = Array.from(lums).sort((a, b) => a - b);
    const bright = sorted[Math.floor(sorted.length * 0.98)]; // 2% of pixels are brighter than this
    const avg = sum / lums.length;
    const TARGET = 0.6, MIN_AVG = 0.03;
    let scalar = bright >= 0.999 ? 0.6 : TARGET / Math.max(bright, 1e-4);
    if (avg * scalar < MIN_AVG) scalar = MIN_AVG / Math.max(avg, 1e-5);
    state.target = THREE.MathUtils.clamp(state.exposure * scalar, state.base * state.min, state.base * state.max);
  }

  return {
    hdr,
    state,
    bloom,
    setSize(w, h) {
      hdr.setSize(w, h);
      bloom.setSize(w, h);
      finalQuad.material.uniforms.uRes.value.set(w, h);
    },
    begin() {
      renderer.setRenderTarget(hdr);
      renderer.setClearColor(0x000000, 1);
      renderer.clear(true, true, true);
    },
    end(dt, t) {
      // bloom works on exposed values, so its threshold moves with exposure
      bloom.threshold = 1.0 / state.exposure;
      bloom.render(renderer, null, hdr, dt, false);
      if (state.auto && state.frame++ % 6 === 0) measure();
      if (state.auto) {
        // faster down than up (mat_accelerate_adjust_exposure_down, viewpostprocess.cpp:60)
        const rate = state.target < state.exposure ? 3 : 1;
        state.exposure += (state.target - state.exposure) * Math.min(1, dt * rate);
      }
      const u = finalQuad.material.uniforms;
      u.uExposure.value = state.exposure;
      u.uTime.value = t;
      renderer.setRenderTarget(null);
      finalQuad.render(renderer);
    },
  };
}
