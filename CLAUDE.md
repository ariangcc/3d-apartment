# 3d-apartment

Procedural three.js engine for modelling furniture and objects at real scale. Every model is plain JavaScript that
builds three.js geometry in metres; there are no Blender files to edit.

## Setup

```sh
npm install
npm run dev        # http://127.0.0.1:5173
```

Pages:
- `/darkroom.html` - the viewer for a single asset, with a control per param and a GLB export button.
  `/darkroom.html?asset=<id>` opens one asset directly.
- `/index.html` - the composed apartment scene (day/night lighting, city outside).
- `/estilo.html`, `/portal.html` - stylised variants of the scene.

## Building a new 3D model

When asked to "build / model X", add an asset:

1. Read the asset contract at the top of `src/assets/_kit.js` and follow it exactly. Look at a similar existing asset
   first (`tapete-escritorio.js` is the simplest, `lampara-simrishamn.js` has lights, `sofa-nockeby.js` has fabric).
2. Create `src/assets/<id>.js`, where `<id>` is kebab-case and equal to the file name. Existing ids and `name` labels
   are in Spanish; follow that.
3. Register it in `src/assets/index.js` (import + add to the `assets` array).
4. Open `/darkroom.html?asset=<id>` and check it: proportions, orientation (front faces +z, resting on y = 0),
   materials, and that every param control works. Fix anything that looks off before reporting back.
5. To hand the model to someone else, use the dark room's GLB export.

Rules:
- Use real dimensions in metres. Look up the real object's measurements and list where they came from in `sources`;
  say what was estimated in `notes`.
- Expose useful knobs (sizes, colours, toggles) in `params`, with ranges in `paramMeta`.
- `build(p)` must be synchronous, pure and fast (< 50 ms): it reruns on every param change.
- Materials: use the helpers in `src/assets/_kit.js` (`std`, `phys`, `mesh`, `roundedBox`, `pbr`, `texture`,
  `canvasTexture`) and `src/assets/_materials.js` (`wood`, `fabric`, `marble`, `chrome`, `brushedMetal`,
  `ceramicGlaze`, `glass`, ...) before writing new ones.
- Textures: reuse what is in `public/textures/escritorio/`, or draw procedural canvas textures. New image files must
  be CC0 (ambientCG, Poly Haven) and listed in `public/textures/escritorio/ATTRIBUTION.md`. Never load textures from
  third-party URLs at runtime.
- Branded products are modelled procedurally. glTF model files are only for generic CC0 props from Poly Haven
  (`public/models/`, loaded via `src/assets/_gltf.js`, credited in `public/models/ATTRIBUTION.md`).

## More docs

- `docs/3d-website-engineering-guide.md` - rendering and performance techniques used in the engine.
- `docs/estilo-nintendo.md`, `docs/source-portal.md` - notes behind the stylised pages.
