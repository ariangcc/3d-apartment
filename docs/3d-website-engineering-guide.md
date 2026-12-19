# Motor 3D de departamento: guía de ingeniería

Para quien decide la arquitectura sin volverse graphics engineer. ~15 min.

**Etiquetas:** **Concepto** (teoría) · **Recomendación** (qué hacer) · **Implementado** (verificado en este repo) · **Futuro** (pendiente).

**Origen.** Inspirado en [felixrieseberg.com/about-me](https://felixrieseberg.com/about-me) (Three.js r169, EffectComposer, un módulo JS por objeto, luz horneada). Este repo sigue esa receta con Three.js `^0.169.0` y Vite.

---

## Parte 1. Fundamentos gráficos (mínimos)

Una imagen 3D sale de tres cosas independientes: **geometría** (la forma), **material** (cómo responde la superficie a la luz) y **luz** (de dónde viene y cuánta). Casi todo lo que "se ve falso" es culpa del material o de la luz, no de la forma. En la tabla, las columnas 2 y 3 son **Concepto**.

| Concepto | En una frase | Por qué importa | Ejemplo en el motor |
|---|---|---|---|
| **PBR** | Los materiales se describen con propiedades físicas (color, rugosidad, metal) y no con trucos por escena. | Un mismo material se ve bien de día y de noche. | **Implementado**: `std()` y `phys()` de `_kit.js` (MeshStandard/MeshPhysical). |
| **Albedo** (`map`) | El color "puro" de la superficie, sin luz ni sombra. | Si lleva sombras pintadas, la iluminación se duplica. | **Implementado**: `tintFor()` reescala un albedo gris para que el parámetro de color siga funcionando (tela del NOCKEBY, piso). |
| **Roughness** | Qué tan difuso es el reflejo, de espejo (0) a mate (1). | Es la propiedad que más separa "plástico de juguete" de "objeto real". | **Implementado**: `paintedWall()` usa ~0.9 y `chrome()` ronda 0.07. |
| **Metalness** | Si la superficie es metal (refleja con su color) o dieléctrico. | Casi siempre vale 0 o 1. Los valores intermedios se ven sucios. | **Implementado**: `chrome()` de `_materials.js` usa `metalness: 1`. |
| **Normal map** | Una textura que simula relieve fino sin añadir geometría. | Da trama y veta por casi nada de costo. | **Implementado**: las vetas de `wood()` y el tejido del sofá (`fabric036_nor_gl`). |
| **Roughness map** | La rugosidad varía en la superficie (huellas, desgaste). | Rompe la uniformidad "CG". | **Implementado**: `marble()` compone su roughnessMap en un canvas (pulido por baldosa + huellas). |
| **Sheen** | Un brillo suave en ángulos rasantes, típico de telas. | Sin sheen, el terciopelo y el lino parecen goma. | **Implementado**: el sofá NOCKEBY (`sheen: 0.5`), los cojines y `fabric('velvet')`. |
| **Clearcoat** | Una capa de barniz brillante encima de una base mate. | Es la diferencia entre piedra cruda y piedra pulida. | **Implementado**: `marble()` (`clearcoat` según `gloss`) y `ceramicGlaze()`. |
| **Luz directa vs indirecta** | La directa llega de la fuente y la indirecta rebota en paredes y objetos. | En un interior, la indirecta es más de la mitad de lo que ves. | **Implementado**: el sol (`DirectionalLight` con sombra); el rebote se aproxima con la sonda (fila GI) o se hornea (fila Lightmaps). |
| **GI** (iluminación global) | Calcular esos rebotes. | En tiempo real es caro, por eso se aproxima o se hornea. | **Implementado** (aproximación) en `src/scene/apartment.js`: de día, una captura del propio cuarto (cube map, dos rebotes) como `LightProbe` SH (`src/scene/lighting.js`). |
| **AO** (oclusión ambiental) | Oscurecer rincones y contactos donde la luz indirecta no llega. | Ancla los objetos al piso ("no flotan"). | **Implementado** en `src/scene/` (calidad normal): GTAO de three a resolución completa, leyendo la profundidad del pase principal, + sombras de contacto horneadas. N8AO se puede registrar aparte (`registerAOFactory`). |
| **HDRI y reflejos** | Una foto panorámica de alto rango que ilumina y se refleja. | El metal y el vidrio solo se ven bien si tienen algo que reflejar. | **Implementado** en `src/scene/`: reflejos de la captura del cuarto con proyección de caja (box projection); `RoomEnvironment` como alternativa procedural. |
| **Lightmaps** | Luz precalculada guardada en texturas. | Da GI de calidad offline a costo cero en runtime. | **Implementado**: `src/portal/bake.js` (RNM estilo Source, ver `docs/source-portal.md`) y el horneado Cycles de la escena compuesta (`src/bake/` + `scripts/bake/bake.py`). |

---

## Parte 2. Diseño interior y realismo visual

Medidas reales **no** bastan: el ojo juzga materiales, luz y composición antes que milímetros.

- **Escala física del material.** Una trama de 16 cm repetida a 1 m parece un tapete gigante. **Implementado**: `tileRepeat()` con tamaños reales.
- **Repetición de texturas.** En superficies grandes (piso, paredes) el patrón repetido se nota. **Implementado**: `seed` en `_materials.js` desplaza la textura por pieza; `marble()` y `porcelainTile()` recortan cada baldosa de un lugar distinto de la foto fuente.
- **Imperfecciones.** Nada real es uniforme. **Implementado** en parte: bordes redondeados, cojines inclinados, huellas en la rugosidad de superficies brillantes.
- **Diferenciación de materiales.** Madera, tela, cromo y mármol tienen que leerse como distintos aun en blanco y negro, sobre todo por su roughness y sheen. **Implementado**: presets en `src/assets/_materials.js`.
- **Consistencia de iluminación.** Una sola "historia" de luz: sol, sombras, exposición y color ambiente coherentes. **Implementado**: presets día/noche (`LIGHTING` en `apartment.js`: de día Neutral 1.3 + sonda; de noche, el modo por defecto, AgX 0.22 con la lámpara como luz real, pantallas y ciudad, y la sonda como rebote tenue).
- **Dimensiones reales.** **Implementado**: `dims` en metros con `sources`; escala humana validada en el darkroom.
- **Composición de cámara.** FOV ~50–60° a altura de ojos se siente "fotográfico". **Recomendación**: definir la vista principal y las cámaras por punto de interés como datos (mismo formato que `?cam=`).
- **Jerarquía visual.** Uno o dos objetos son el protagonista. Lo demás debe ser más oscuro, menos saturado y menos detallado. **Recomendación**: aplicarla al elegir encuadres.

---

## Parte 3. Rendimiento en Three.js

```mermaid
flowchart LR
  JS["CPU: JS, update(), walk()"] --> SG["Scene graph: matrices, culling"]
  SG --> DC["Draw calls (1 por mesh × material × pase)"]
  DC --> GPU["GPU: vértices → píxeles (shading, sombras)"]
  GPU --> PP["Post: Bloom, OutputPass (tone mapping)"]
  PP --> FB[Pantalla]
```

| Concepto | Qué es | En esta escena |
|---|---|---|
| **CPU vs GPU** | La CPU prepara (JS, draw calls) y la GPU pinta píxeles. | Muchos meshes chicos cargan la CPU; DPR 2×, MSAA y AO cargan la GPU. |
| **Draw calls** | Cada mesh visible es una orden a la GPU; cada pase de sombra la repite. | Teclados, cables y objetos pequeños suman cientos de meshes en una escena de escritorio. |
| **Instancing** | Una draw call para N copias de la misma geometría. | **Implementado**: las hojas de la planta, los árboles y la calle de la ciudad procedural (`InstancedMesh`). |
| **Merge de geometrías** | Juntar piezas estáticas del mismo material. | **Implementado** en `_miniatura.js` (`parts()`: un mesh por material). **Recomendación**: aplicarlo a cualquier asset con muchas piezas iguales (teclas, lamas). |
| **Memoria GPU** | Un JPEG 2K de ~800 KB ocupa ~21 MB en la GPU con mipmaps. | Escena de escritorio amueblada a 1440×900 (Chrome memory-infra, delta de la pestaña): ~1.2 GB normal, ~0.96 GB reducida, antes de KTX2. |
| **Compresión de texturas / KTX2** | Formato (Basis/UASTC/ETC1S) que la GPU lee comprimido, de 4 a 8 veces menos VRAM. | **Implementado**: `scripts/textures/ktx2.mjs` + manifiesto `src/assets/_ktx2.json`; `_kit.js` carga el `.ktx2` y cae al JPG si falla. |
| **Frustum culling** | No dibujar lo que está fuera de cámara. | Activo por defecto. **Implementado** además para la ciudad: `src/perf/city-cull.js` descarta las instancias que ninguna vista conocida (principal, puntos de interés, transiciones, FOV vertical) puede ver. |
| **LOD** | Geometría más simple a distancia. | **Implementado** para los árboles lejanos de la ciudad (`simplifyFarInstances`). |
| **Carga lazy/progresiva** | Mostrar primero lo esencial y completar después. | **Implementado**: `texture()` devuelve la textura al instante y la sube a la GPU cuando llega la imagen, así `build()` sigue síncrono; `deferTextureLoads` / `loadTextures` piden primero lo que ve la cámara. |
| **Ciclo de vida (dispose)** | La GPU no tiene garbage collector: hay que liberar geometrías, materiales y texturas. | **Implementado**: `disposeReplaced()` (`darkroom/registry.js`) en `rebuildItem()` de `apartment.js` libera lo que solo usaba el objeto viejo; las texturas compartidas (`userData.shared`) nunca. Medido: 20 cambios día/noche + 20 reconstrucciones sin crecer geometrías ni texturas. |
| **Presupuesto de frame** | 60 fps = 16.6 ms por frame, para CPU y GPU juntas. | **Implementado**: sombras congeladas por luz (se re-dibujan al cambiar de modo o reconstruir), sol ajustado a ±3.5 m con 2048² y sin sombra en objetos < 4 cm: vista principal de 3113 a 1388 draw calls. |

**Implementado**: presets en `src/perf/quality.js` (re-exportados por `src/scene/quality.js`): `normal` (MSAA, GTAO, bloom, sombras PCF suaves), `media` (tablets) y `reducida` (DPR 1, sin MSAA/AO/bloom, sombras chicas). `detect()` elige al inicio (GPU, memoria, núcleos, teléfono, Save-Data; `?calidad=` manda) y `createAutoDowngrade` baja un escalón si la mediana de frame se dispara. Medir sigue siendo la regla: `renderer.info.render.calls` y `triangles` dan el 80 % del diagnóstico.

---

## Parte 4. Arquitectura de software

### 4.1 Capas actuales

```mermaid
flowchart TB
  subgraph Datos
    A["src/assets/*.js<br/>contrato de asset"] --- L["layout del proyecto<br/>(posiciones, params)"]
    T["public/textures + ATTRIBUTION.md"]
  end
  K["_kit.js<br/>helpers + caché de texturas"] --> A
  R["darkroom/registry.js<br/>loadRegistry, buildSafe, dispose"] --> A
  V1["darkroom/main.js<br/>(taller de assets)"] --> R
  V2["scene/apartment.js<br/>(escena compuesta)"] --> R
  V2 --> L
  A --> T
```

**Implementado y bien diseñado:**

- **Contrato de asset** (`_kit.js`): `id`, `dims`, `sources`, `params`, `build(params, ctx)` puro y < 50 ms, `update()` opcional. La mejor decisión del repo: cada mueble es una función pura de datos a `Object3D`.
- **Layout data-driven** (lo pasa la página a `createApartmentScene`): `{ id, frame: 'room'|'desk', pos, rotY, params }`. Lo que está sobre el escritorio sube con él.
- **Registro extensible**: un proyecto suma sus propios assets con `registerAssets()`; los ejemplos del motor siguen disponibles.
- **Resiliencia**: `buildSafe()` cae a un placeholder rojo; un asset roto no tumba la página.
- **Caché de recursos**: `texture()` y `pbr()` deduplican por URL y variante; las canvas textures caras se cachean por módulo.

### 4.2 Capas recomendadas

| Capa | Responsabilidad | Dónde |
|---|---|---|
| Definición de escena | Assets + layout (datos puros) | `src/assets/` + el layout del proyecto |
| Materiales | Presets PBR reutilizables (tela, cromo, mármol, madera) | **Implementado**: `src/assets/_materials.js` |
| Render | Renderer, luces, post, calidad | **Implementado**: `src/scene/apartment.js` + `lighting.js` + `quality.js` |
| Luz horneada | Lightmaps Cycles para la escena compuesta | **Implementado**: `src/bake/` + `scripts/bake/` |
| Experiencia | Puntos de interés, cámara cinemática, paneles | En el proyecto que usa el motor |
| Build | Vite multi-page, chunks, compresión de texturas | **Implementado**: `vite.config.js` + `scripts/textures/ktx2.mjs` |

**Límites de dependencia (Recomendación):** los assets solo importan `_kit.js` y `_materials.js`, nunca el renderer ni el DOM, salvo canvas. La experiencia encuentra los objetos por **nombre** (`getObjectByName('screen')`, ids de layout) y no por referencias internas. El contenido (textos, enlaces) vive en un módulo de datos, sin lógica.

### 4.3 Interacciones data-driven

Un punto de interés es un dato: `{ id, target: 'monitor-principal', camera: {x,y,z,yaw,pitch,fov}, panel: 'info' }`. La cámara cinemática interpola entre esas poses, que tienen el mismo formato que `?cam=`. **Recomendación:** una tabla de puntos de interés como datos (objetos por id de layout, `camera`, `content`, URL `#id`), porque el contenido cambia más seguido que el código.

### 4.4 Estado

El estado es poco y plano (punto de interés, `modo`, `calidad`, panel) y la URL es la fuente compartible (`#id`, `?noche=1`, `?calidad=`). **Recomendación**: seguir así; Redux, Zustand o signals son prematuros.

### 4.5 Justificado ahora vs prematuro

| Justificado ahora | Prematuro |
|---|---|
| Puntos de interés y contenido como datos | Separar en paquetes (monorepo, npm workspaces) |
| Render compartido en `src/scene/` | React Three Fiber (reescritura sin beneficio. El contrato imperativo ya funciona) |
| `_materials.js` con presets | Un ECS o un motor propio más grande |
| Preset de calidad automático | TypeScript en todo el repo (opcional: JSDoc en `_kit.js` da el 80 %) |
| Fallback sin WebGL2 | Asset streaming genérico o un CMS |
| `dispose` en `rebuildItem()` (hecho) | Un worker o OffscreenCanvas |

**Build-time vs runtime.** Lo que no depende de quien visita (compresión de texturas, lightmaps) va al build; lo interactivo queda en runtime. La captura del cuarto es runtime (~1 s detrás del loader) salvo que se guarde una captura precalculada (`public/bake/probe-noche.*`).

---

## Parte 5. Arquitectura de producción

```mermaid
flowchart LR
  subgraph Build["Build (CI)"]
    SRC[src + public] --> VITE["vite build<br/>multi-page, chunks con hash"]
    TEX["texturas JPG"] --> KTX["ktx2.mjs → KTX2"]
  end
  VITE --> DIST["dist/: HTML, JS chunks, assets"]
  KTX --> DIST
  DIST --> CDN["Hosting estático + CDN<br/>brotli, caché immutable"]
  CDN --> B1["1. HTML shell + contenido de texto<br/>(LCP < 1.5 s)"]
  CDN --> B2["2. chunk three + escena<br/>(import dinámico)"]
  CDN --> B3["3. texturas progresivas<br/>(lo visible primero)"]
  B1 --> B2 --> B3
```

| Tema | Recomendación concreta |
|---|---|
| **Hosting estático + CDN** | 100 % estático: Cloudflare Pages o Netlify. |
| **Content hashing + caché** | JS/CSS con hash: `immutable` por un año; HTML `no-cache`. **Ojo**: `public/textures/` no lleva hash: versionar la ruta (`/textures/v2/`). |
| **Compresión** | Brotli en el CDN para JS/JSON/HTML (three.js ~4× menos). |
| **Code splitting** | **Implementado**: `vite.config.js` construye las páginas de ejemplo y separa `three`, `lil-gui` y `assets`, con hash; falla si algo de `.local/` entra al bundle (`vite.plugins.js` `noLocal`). **Recomendación**: la página pinta su contenido de texto y carga la escena con `import()`; `lil-gui` solo con `?debug=1`. |
| **Preloading** | `modulepreload` de three y `preload` de las 3-4 texturas del primer plano. |
| **Render progresivo** | **Implementado**: texturas, `compileAsync` y la captura del cuarto ocurren detrás del loader (`apt.ready()`). |
| **Compatibilidad** | **Recomendación**: sin WebGL el contenido de texto es la página; `prefers-reduced-motion` corta la cámara cinemática; imagen estática del render como fallback. |
| **Monitoreo (RUM)** (**Futuro**) | Web Vitals + FPS medio/p10 + GPU y preset elegido, vía `sendBeacon`. |
| **CI/CD** (**Futuro**) | `npm ci` → `vite build` → preview por PR → producción al mergear; captura visual opcional. |
| **Despliegue** | Atómico, con rollback de un clic. |

---

## Parte 6. Cheat sheet de decisiones

| Concepto | Problema que resuelve | Cuándo usarlo | Prioridad |
|---|---|---|---|
| Contrato de asset + layout JSON | Escena reproducible y editable | Siempre (ya existe) | Hecho |
| `dispose` en rebuild | Fuga de VRAM | Ya | Hecho |
| Preset de calidad + detección + auto-downgrade | Móviles lentos | Ya | Hecho |
| Vite multi-page + hashing | Deploy correcto y caché | Ya | Hecho |
| Contenido HTML primero | LCP, SEO, accesibilidad | Por página | Recomendado |
| Fallback sin WebGL2 | Pantalla en blanco | Por página | Recomendado |
| Puntos de interés/contenido como datos | Contenido desacoplado del código | Por página | Recomendado |
| Sombra estática (`autoUpdate=false`) | El costo de los shadow maps | Escena estática | Hecho |
| AO (GTAO) | Objetos que "flotan" | Calidad normal | Hecho |
| KTX2 | VRAM y tiempo de decodificación | Cuando las texturas pasen ~20 MB o en móvil | Hecho |
| Captura del cuarto + box projection | Reflejos pobres | Ya | Hecho |
| Lightmaps horneados | GI de calidad | Cuando la escena se congele | Hecho (noche) |
| RUM | Saber qué pasa en dispositivos reales | Después del lanzamiento | Media |

---

## Parte 7. Arquitectura del repo

```
index.html, darkroom.html,   ← páginas de ejemplo (ventana, cuarto oscuro, estilo toon, portales)
estilo.html, portal.html
src/assets/                  ← contrato + _kit.js (+ _materials.js, _gltf.js, _miniatura.js): solo datos y build()
src/darkroom/registry.js     ← el "asset manager" (registro, registerAssets, buildSafe, dispose)
src/scene/apartment.js       ← render: luces, día/noche, rebuild (+ lighting.js, quality.js, screen-video.js)
src/bake/ + scripts/bake/    ← luz horneada con Cycles (export, bake.py, pack-uv, carga en runtime)
src/perf/                    ← presets/detección (quality.js) y culling de la ciudad (city-cull.js)
scripts/textures/ktx2.mjs    ← KTX2 de las texturas + manifiesto
vite.config.js               ← multi-page, chunks
```

Reglas: (1) un proyecto que usa el motor importa de `scene/`, `assets/`, `darkroom/registry.js` y `bake/`, nunca de `portal/` ni `estilo/` (demos). (2) Lo que gane en un experimento pasa a `scene/` (como `lighting.js`), no como copia. (3) El layout y el contenido viven en el proyecto, como datos (un JSON sería equivalente; JS permite comentarios para quien lo edita).

---

## Parte 8. Futuro: una "software factory" de espacios 3D

**Futuro.** La semilla ya existe: el contrato de asset es un esquema (`dims`, `sources`, `params`), el layout es el formato intermedio entre planos/fotos de referencia y escena, y el darkroom es la herramienta de QA (escala, params, export GLB). Faltaría un catálogo de materiales canónico, validación automática (dims vs bounding box, triángulos, draw calls) y bake/compresión en el build.
