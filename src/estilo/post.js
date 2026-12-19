import * as THREE from 'three';

// Final pass, in display (sRGB) space after tone mapping:
//  - fake tilt-shift: blur grows with distance from a horizontal focus band (miniature / diorama feel),
//  - saturation boost and split toning (cool shadows, warm highlights),
//  - a soft vignette.
export const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uRes: { value: new THREE.Vector2(1, 1) },
    uFocusY: { value: 0.36 },
    uTilt: { value: 1 },
    uSat: { value: 1.16 },
    uShadowTint: { value: new THREE.Color(0.25, 0.35, 1.0) },
    uHighTint: { value: new THREE.Color(1.0, 0.85, 0.6) },
    uVignette: { value: 0.22 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform vec2 uRes; uniform float uFocusY, uTilt, uSat, uVignette;
    uniform vec3 uShadowTint, uHighTint;
    varying vec2 vUv;
    void main(){
      vec3 c = texture2D(tDiffuse, vUv).rgb;
      float blur = smoothstep(.12, .62, vUv.y - uFocusY) * uTilt * 4.; // only above the focus: the far city
      if (blur > .2) {
        vec3 acc = c; float w = 1.;
        for (int i = 0; i < 12; i++) {
          float a = float(i) * 2.39996, r = sqrt(float(i) + .5) / sqrt(12.);
          vec2 o = vec2(cos(a), sin(a)) * r * blur / uRes;
          acc += texture2D(tDiffuse, vUv + o).rgb; w += 1.;
        }
        c = acc / w;
      }
      float l = dot(c, vec3(.2126, .7152, .0722));
      c = mix(vec3(l), c, uSat);
      c += uShadowTint * (1. - smoothstep(0., .45, l)) * .035;
      c *= mix(vec3(1.), uHighTint, smoothstep(.55, 1., l) * .12);
      vec2 q = (vUv - .5) * vec2(uRes.x / uRes.y, 1.);
      c *= 1. - uVignette * smoothstep(.45, 1.15, length(q));
      gl_FragColor = vec4(clamp(c, 0., 1.), 1.);
    }`,
};
