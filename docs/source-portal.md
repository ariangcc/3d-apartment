# Portal / Source en la web: ingeniería inversa del look y del portal

Demo: `portal.html` (código en `src/portal/`). Con `npm run dev`: <http://127.0.0.1:5173/portal.html>

Este documento resume qué se aprendió de fuentes **públicas y legítimas**, la receta de iluminación de Source, el algoritmo del portal, cómo se mapea cada pieza en la demo, qué está confirmado y qué es inferencia, y los siguientes pasos.

## 0. Fuentes usadas (y las que no)

| Fuente | Estado |
|---|---|
| Source SDK 2013, <https://github.com/ValveSoftware/source-sdk-2013> (clon parcial, commit `be57e3d`, 2026-10-09) | Leído. Todas las rutas `archivo:línea` de abajo son de ahí |
| J. Mitchell, *Shading in Valve's Source Engine*, SIGGRAPH 2006: <https://advances.realtimerendering.com/s2006/Mitchell-ShadingInValvesSourceEngine.pdf> | Leído (texto extraído del PDF) |
| E. Lengyel, *Oblique View Frustum Depth Projection and Clipping* (JGT 2005): <https://terathon.com/lengyel/Lengyel-Oblique.pdf> | Verificado (título y autor) |
| Valve Developer Community (VDC): `Ambient_cube`, `Env_cubemap`, `Prop_portal`, `r_portal_stencil_depth`, `$phong`, `$selfillum` | **No verificado.** El wiki está detrás de un anti-bot (Anubis) y no lo esquivé. Lo que cito de ahí es conocimiento general, no comprobado en esta sesión |
| Charlas GDC de Portal / Portal 2 | **No encontradas ni verificadas** (sin búsqueda web en esta sesión) |
| Dota 2 (Source 2), VPKs instalados, solo lectura | Listado rápido de nombres y parámetros de materiales (ver §6). No se copió nada al proyecto |
| Filtraciones de código o assets de Valve | **No usadas** |

Hallazgo importante: el SDK 2013 **sí incluye los shaders del portal** (`portal.cpp`, `portal_vs20.fxc`, `portal_ps2x.fxc`, `portal_refract_ps2x.fxc`, `portalstaticoverlay_ps2x.fxc`) y los *hooks* del cliente para dibujar portales (`viewrender.cpp`, dentro de `#ifdef PORTAL`). Lo que **no** incluye es la lógica de juego ni el renderer del portal en sí (`PortalRender.h`, `prop_portal`, `C_Portal_Player.cpp`): esos archivos se referencian, pero no están en el repo.

Rutas abreviadas: `S/` = `src/materialsystem/stdshaders/`, `C/` = `src/game/client/`.

---

## 1. La receta de iluminación de Source

### 1.1 Mundo estático: lightmaps con *radiosity normal mapping* (RNM)
- VRAD (`src/utils/vrad/`) precalcula radiosidad. La clave de Source: en lugar de **un** color por luxel se guardan **tres**, uno por cada vector de una base tangente fija (paper, diapositivas *Radiosity Normal Mapping* y *Basis*; "this triples light map storage").
- La base está en `S/common_fxc.h:35-45` (`bumpBasis`): tres vectores a 54.7° de la normal, separados 120° entre sí.
- En el pixel shader (`S/lightmappedgeneric_ps2_3_x.h:449-462`) se proyecta la normal del normal map sobre cada vector, se satura, **se eleva al cuadrado**, se normaliza por la suma y se mezclan los tres lightmaps. Así un normal map "recibe" luz horneada de cualquier cantidad de luces.
- Densidad típica: luxels de 4"×4" (unos 10 cm) en zonas detalladas (paper, *Variable Luxel Density*).
- Hay variante *ssbump* (`BUMPMAP == 2`, mismas líneas), donde el mapa ya guarda los tres pesos.

### 1.2 Especular del mundo: cubemaps
- Los diseñadores colocan sondas (`env_cubemap`), el motor las renderiza (`buildcubemaps`) y cada superficie toma la "mejor" (paper, *World Specular Lighting*).
- Shader: `texCUBE(envmap, reflect) * $envmaptint * fresnel`, con `fresnel = pow(1 - N·V, 5)` reescalado entre `$fresnelreflection` y 1, más contraste y saturación del envmap (`S/lightmappedgeneric_ps2_3_x.h:522-545`). Sin corrección de paralaje.
- `$selfillum`: el alfa del albedo mezcla hacia una versión sin luz y teñida (`:515-519`).

### 1.3 Modelos (props, personajes): ambient cube + 2 luces locales
- **Ambient cube**: seis colores RGB (+X, −X, +Y, −Y, +Z, −Z) ponderados por la normal al cuadrado (`S/common_vertexlitgeneric_dx9.h:41-79`; constantes `cAmbientCube` en `S/common_vs_fxc.h:104-106`, función `AmbientLight` en `:749-756`). Es una base más compacta que los primeros dos órdenes de armónicos esféricos (9 colores) (paper, *Ambient Cube Basis*).
- VRAD los hornea en una rejilla, el *irradiance volume*: muestras por hoja del BSP a densidad aproximada de 4'×4'×8' (paper), en `src/utils/vrad/leaf_ambient_lighting.cpp:139` (`ComputeAmbientFromSphericalSamples`). El motor interpola por posición (`Mod_LeafAmbientColorAtPos`, `:404`). Las luces más allá de las dos primeras se "aplanan" dentro del cubo (`:177` y el paper).
- **Half-Lambert**: `(0.5·N·L + 0.5)²` (`S/common_vertexlitgeneric_dx9.h:86-120`). Envuelve la luz alrededor del objeto y evita que el lado oscuro quede negro y plano.
- **Phong**: `pow(R·L, exp) · N·L`, con *warp* opcional, máscara y rim (`:168-198`), más Fresnel de tres puntos (`$phongfresnelranges`, `:216-240`).

### 1.4 HDR, tone mapping y auto-exposición
- El tone mapping va **dentro de cada pixel shader**: `FinalOutput` multiplica por `LINEAR_LIGHT_SCALE` (`S/common_ps_fxc.h:345-372`). Así se podía renderizar HDR en un framebuffer RGBA8 con MSAA (paper, *Tone Mapping*).
- **Auto-exposición** (paper, *Auto Exposure*): histograma de luminancia **del frame ya tonemapeado**, actualizado de a un bucket por cuadro con *occlusion queries* y suavizado en el tiempo. En código (`C/viewpostprocess.cpp`):
  - `mat_tonemap_percent_target 60`, `mat_tonemap_percent_bright_pixels 2`, `mat_tonemap_min_avglum 3` (`:81-84`): busca el nivel por encima del cual está el 2 % más brillante de los píxeles y escala para que quede al 60 %, con un piso para la luminancia media (`:680-698`).
  - Límites `mat_autoexposure_min/max` (`:51-52`, que el mapa ajusta con `env_tonemap_controller`) y bajada más rápida que subida (`mat_accelerate_adjust_exposure_down`, `:60`).
- Bloom sumado al final en `S/Engine_Post_ps2x.fxc:420-421`. Existe un shader de grano (`S/filmgrain_dx8_dx9.cpp:31-34`, `$GRAIN_TEXTURE`, `$NOISESCALE`). La corrección de color por LUT también existe (paper, *Color Correction*); no la porté.

**Resumen del "look Source"**: luz difusa horneada muy suave (radiosidad con varios rebotes) con detalle de bump gracias a RNM; especular barato desde cubemaps estáticos; modelos iluminados por un cubo ambiental más 2 luces Half-Lambert; exposición que se adapta lento; bloom suave. Lo que se ve "Portal" es además la dirección de arte: paneles blancos, piso oscuro, tiras fluorescentes y ventanas de observación cálidas.

---

## 2. El portal

### 2.1 Lo que el SDK confirma
- **Dos caminos de render** en el cliente (`C/viewrender.cpp`):
  - `g_pPortalRender->DrawPortalsToTextures(this, cameraView)` (`:3242-3243`): render a textura.
  - `g_pPortalRender->DrawPortalsUsingStencils(...)` (`:4469-4474`, comentario: *"render portal views using stencil areas"*): el camino con stencil, dentro del pase de translúcidos.
  - Hay un **nivel de recursión** (`GetViewRecursionLevel()`, `:888`, `:2820`), IDs de vista por portal, niebla y skybox resueltos "desde el portal de salida" (`:2658-2665`, `:5025-5054`), y una textura **"depth doubler"** que se copia del front buffer (`:1056-1057`).
- **Shader `Portal`** (`S/portal.cpp`, `S/portal_vs20.fxc`, `S/portal_ps2x.fxc`): la superficie del portal proyecta su posición con una **matriz de vista alternativa** (`$alternateviewmatrix`, `portal.cpp:221-232`) a coordenadas de pantalla (`portal_vs20.fxc:62-79`) y muestrea una textura (por defecto el framebuffer, `TEXTURE_FRAME_BUFFER_FULL_TEXTURE_0`). Admite máscara alfa "for odd shaped portals" y mezcla de **estática** (`portal_ps2x.fxc:51-83`). Es el camino a textura.
- **`PortalStaticOverlay`** (`S/portalstaticoverlay_ps2x.fxc:57-69`): capa de estática (gris 0.25 o textura) cuya alfa sigue a `$staticamount`. Así se ve el portal cerrado o al límite de recursión.
- **`portal_refract_ps2x.fxc`** (© 2007, en tres etapas):
  - **Etapa 0** (`:76-142`): deforma (refracta) la pared alrededor del agujero mientras se abre, proyectando tangente y binormal a pantalla, y oscurece un anillo (`:124-128`).
  - **Etapa 1** (`:147-155`): **recorta el agujero en el stencil**: alfa igual a 1 dentro del óvalo `dist < open²`.
  - **Etapa 2** (`:160-222`): el **borde de fuego**: banda exterior de 0.075 y banda interior de 0.3 (`:54-55`), dos lecturas de ruido que se deforman mutuamente (`:178-183`), umbral suave de 0.875 (`:186-189`), brillo que crece de abajo hacia arriba y color desde una rampa 1D por `$portalcolortexture` × `$portalcolorscale` (`:197-203`).

### 2.2 Lo que es conocimiento general o inferencia (no está en el SDK)
- Que Portal 1 usa por defecto el camino con **stencil** y el de **textura** en hardware bajo o en recursión. La existencia de ambos está confirmada; cuál es el *default* y con qué convars (`r_portal_stencil_depth`, `portal_draw...`) **no se verificó** (VDC bloqueado).
- Plano cercano **oblicuo** (Lengyel) para recortar lo que está detrás del portal de salida. Source tiene `PushCustomClipPlane` y "fast clipping" (`C/viewrender.cpp:3961`, `:6304`; `src/public/materialsystem/imaterialsystem.h:872-873`, `:1497`), pero el código del portal que lo usa no es público. Es la técnica estándar; que Portal use exactamente esa es **inferencia**.
- Profundidad de recursión por defecto: se suele citar 2 (`r_portal_stencil_depth`). **No verificado.**
- El "depth doubler" sirve para fingir recursión extra copiando el frame: **inferido** del nombre y del comentario.

### 2.3 El algoritmo (el implementado en la demo)
```
dibujar(mundo, cámara, nivel):
  dibujar el mundo donde stencil == nivel
  para cada portal del mundo que mira a la cámara y está en el frustum:
    si nivel == máximo: dibujar "estática" en el óvalo; seguir
    1. óvalo con test de profundidad: stencil nivel → nivel+1   (máscara visible)
    2. dentro de esa máscara: profundidad = plano lejano
    3. cámara' = marcoSalida · rotY(180°) · inversa(marcoEntrada) · cámara
       proyección' = la misma, con el near plane oblicuo sobre el plano del portal de salida
    4. dibujar(mundo destino, cámara', nivel+1)
    5. escribir la profundidad del óvalo y stencil nivel+1 → nivel
    6. dibujar el borde (alpha blend) en el nivel actual
```
- La recursión es un árbol: cada vista puede ver varios portales. El límite de nivel lo acota.
- **Lengyel**: se pasa el plano del portal de salida al espacio de la cámara virtual y se reescribe la tercera fila de la proyección, de modo que el *near plane* sea ese plano. Recorta la pared detrás del portal sin perder precisión de profundidad ni gastar clip planes.
- Atravesar: si la cámara cruza el óvalo, se le aplica la misma matriz (posición y yaw).

---

## 3. Cómo se mapea cada pieza en la demo (`src/portal/`)

| Pieza de Source | Archivo | Qué hace |
|---|---|---|
| VRAD (lightmaps RNM) | `bake.js` | Al cargar (~1 s en CPU, 34k luxels a 10 por metro, como los 4"): luz directa de 3 luces de área con sombras de cajas, **tres lightmaps por cara** (base de `common_fxc.h`) y dos rebotes por *gathering* hemisférico, desenfocados y guardados como DataTexture half-float |
| Irradiance volume / ambient cube | `bake.js` (`sampleAmbient`) | Rejilla de 6×4×7 cubos ambientales; trilineal por objeto cada cuadro. Las tiras de luz quedan fuera del cubo (son "luces locales"); la ventana cálida y el rebote sí entran |
| LightmappedGeneric | `materials.js` | Mezcla RNM (dp², normalizada), cubemap con Fresnel `pow(1-N·V,5)` reescalado, máscara de bump procedural |
| VertexLitGeneric | `materials.js` | Ambient cube + 2 luces lineales (las tiras, integradas analíticamente) con **Half-Lambert**, Phong con Fresnel de 3 puntos, envmap y `$selfillum` (el disco naranja del cubo) |
| env_cubemap | `chamber.js` | Una `CubeCamera` HDR en el centro, renderizada una vez después del bake, sin objetos dinámicos |
| Sombras RTT de props | `chamber.js` | Versión mínima: sombra "blob" bajo el cubo |
| HDR + auto-exposición | `post.js` | Render a half-float con MSAA y stencil; bloom; histograma 64×40 leído cada 6 cuadros con la regla de Valve (2 % brillante → 60 %, piso de media 3 %, límites min/max, baja 3× más rápido que sube) |
| Tone mapping + grano | `post.js` | Escala lineal (como `LINEAR_LIGHT_SCALE`) con hombro suave en lugar de clip duro, ligero tinte frío en sombras, viñeta, grano por cuadro |
| Portales (stencil) | `portals.js` | Algoritmo de §2.3, recursión configurable (por defecto 3), plano oblicuo de Lengyel, estática al límite |
| Borde del portal | `portals.js` (`rimMaterial`) | Port de la etapa 2 de `portal_refract`: bandas 0.075/0.3, doble ruido deformado (fbm procedural en vez de textura), umbral 0.875, rampa de 3 colores × brillo HDR, brillo abajo→arriba; anillo oscuro de la etapa 0 mientras se abre; halo extra en la pared (mío) |
| Portal a otra ciudad | `main.js` | El portal verde lleva al mundo de `../outside.js` (la ciudad procedural, con hora real de la ubicación de ejemplo vía `../sun.js`). El destino es solo un marco (posición y rotación) en otro `Scene`, con su propio near/far |

Controles: arrastrar para mirar, WASD/flechas para caminar, entrar al azul o al naranja teletransporta, `L` muestra solo lightmaps. Tras 6 s sin tocar nada arranca un recorrido. Parámetros de URL: `cam=x,y,z,yawGrados,pitchGrados`, `depth=N`, `hora=H` (hora de la ubicación de ejemplo), `exp=E` (exposición fija), `lm=1`, `tour=0|1`, `open=1` (portales ya abiertos).

Verificación (capturas no incluidas en el repo): vista general, recursión 3 (8 vistas por cuadro), portal a la ciudad de noche, solo lightmaps. Prueba automática: caminar hacia el azul aparece en el naranja con la orientación correcta. Unos 75 fps en Chrome a 1440×900 con 6 a 8 vistas por cuadro.

### Desviaciones conscientes
- La regla de auto-exposición de Valve, con los fluorescentes en pantalla (más del 2 % de los píxeles saturados), se queda en el **mínimo** del rango, igual que en Source, donde el diseñador fija ese mínimo por zona. Aquí el rango es 0.6–1.8 × base.
- Los fixtures visibles (tiras, ventana) brillan mucho menos que la luz que hornean, como los `$selfillum` de Source frente a las entidades `light`.
- No porté la refracción de la etapa 0 (necesita copiar el framebuffer) ni la textura de ruido o rampa (ahora son procedurales).
- El bake es aproximado: muestreo de área estratificado, dos rebotes, sin *supersampling* de bordes. Las sombras de cajas son suaves por el luxel de 10 cm.

---

## 4. Confirmado vs. inferido (resumen)
**Confirmado en código o paper**: base RNM y su mezcla; ambient cube (6 lóbulos, n²); Half-Lambert; Phong con Fresnel de rangos; cubemaps con Fresnel `pow5`; tone mapping dentro del shader; auto-exposición por histograma con parámetros 60 %/2 %/3 %; existencia de los caminos stencil y textura del portal; recursión por niveles; shaders del portal (matriz alternativa, estática, máscara, 3 etapas de `portal_refract` con sus constantes).

**Inferido o no verificado**: valores por defecto de convars del portal (`r_portal_stencil_depth`), uso exacto del plano oblicuo en Portal, papel del *depth doubler*, qué camino es el default por hardware, contenido de las páginas VDC y de charlas GDC.

---

## 5. Siguientes pasos
1. **Habitaciones por ciudad** como "mundos" `{scene, near, far, materials}`: un portal es un marco de entrada y otro de salida. Ya funciona con la ciudad procedural de `../outside.js`; otra ciudad solo necesita su `createOutside` propio.
2. **Bake offline en lugar de en el navegador**: mover `bake.js` a un script de Node que guarde los lightmaps (o usar Blender o `three-gpu-pathtracer`) y cargar KTX2 o EXR. Así la carga es instantánea y se pueden subir rebotes y resolución.
3. **Rendimiento**: limitar recursión según el FPS medido, descartar portales por *scissor* del rectángulo en pantalla, y para móviles usar el camino a textura (RT de baja resolución) como `DrawPortalsToTextures`.
4. **Borde y apertura**: añadir la refracción de la etapa 0 con `copyFramebufferToTexture` y una rampa de color como textura 1D.
5. **Integración con `index.html`**: la ventana actual podría ser la "salida" de un portal desde la cámara de pruebas. La transición entre ciudades sería caminar a través del óvalo, con la exposición adaptándose como en Source.
6. **Verificar** en VDC (desde un navegador normal) `r_portal_stencil_depth`, `prop_portal` y `env_tonemap_controller`, y buscar charlas GDC de Portal y Portal 2 sobre su iluminación y efectos.

## 6. Nota sobre Source 2 (Dota 2, solo lectura)
En `game/core/pak01_dir.vpk`, 574 `.vmat_c` referencian shaders como `generic.vfx`, `sky.vfx`, `spritecard.vfx` y `unlit.vfx`. Los shaders compilados viven en VPK aparte (`shaders_vulkan_dir.vpk`, binarios). Los parámetros de material muestran el salto a **PBR**: `g_tColor`, `g_tNormal`, `g_tRoughness`, `g_flMetalness`, `g_tMetalnessReflectanceFresnel`, `g_vSelfIllumTint` y `F_SPECULAR`, `F_TRANSLUCENT`, `F_STENCIL`. Es decir, Source 2 cambia el modelo Phong/envmap de Source 1 por rugosidad y metalicidad; para el look "Source 1" de Portal 1 y 2 lo correcto es lo de arriba.
