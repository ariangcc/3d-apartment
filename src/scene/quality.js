// Render quality for the composed apartment: a thin re-export of src/perf/quality.js (single source of truth for the
// presets, device detection, auto-downgrade and shadow helpers). Kept so existing imports keep working.
//  - QUALITY / PRESETS: 'normal' | 'reducida' (keys: dprMax, shadows, shadowMap, shadowMap2, shadowType,
//    shadowAutoUpdate, shadowLights, assetLightShadows, bloom, antialias, msaa, anisotropy, minCasterRadius)
//  - resolveQuality(name): alias → preset name ('reduced'/'low'/'baja' → 'reducida'; unknown → 'normal')
//  - detect({ renderer, search }): pick a preset from the device (?calidad= wins)
// Pick one with apartment.setQuality(name) or the URL (?calidad=reducida).
export {
  PRESETS as QUALITY, PRESETS, ALIASES as QUALITY_ALIASES, ALIASES, resolve as resolveQuality, resolve,
  detect, apply, dprCap, invalidateShadows, fitSunShadow, trimShadowCasters, createAutoDowngrade,
} from '../perf/quality.js';
