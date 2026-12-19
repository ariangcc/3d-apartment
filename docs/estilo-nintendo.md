# Estilo "Nintendo moderno": ingeniería inversa y demo

Demo: `estilo.html` (con `npm run dev`: http://127.0.0.1:5173/estilo.html)
Código: `src/estilo/*.js` · Script de Blender: `blender/build_props.py` · Este documento.

Parámetros útiles: `?modo=dia|noche`, `?lluvia=0`, `?pajaro=ya` (el pájaro llega de inmediato), `?planta=1` (la planta salta y florece al cargar).

---

## 1. Qué se sabe (con fuentes) y qué es especulación

Nintendo publica muy poco sobre shaders. Casi todo lo oficial es **dirección de arte**. Lo técnico fino viene de análisis de terceros (Digital Foundry, GameXplain) o de recreaciones de la comunidad. Abajo, cada punto está marcado como **[oficial]**, **[análisis de terceros]** o **[comunidad/especulación]**.

### Zelda: Breath of the Wild / Tears of the Kingdom
- **[oficial]** CEDEC 2017, charla de Takuhiro Dohta (TD) y Satoru Takizawa (director de arte): el mundo se "pinta por capas": primer plano, plano medio, fondo, y capas de "tiempo y espacio". https://cedec.cesa.or.jp/2017/session/VA/s58eed7182c81b.html
  - No hay transcripción pública de la charla: https://gametech.hatenablog.com/entry/2017/10/22/223134
- **[oficial, resumen de prensa]** El look sale de ajustar tonos y de **niebla en capas** (bruma de montañas lejanas, la referencia de Takizawa fue el paisaje de su tierra natal). Buscaban belleza por encima del realismo estricto. https://www.ndw.jp/post-1121/
- **[oficial]** GDC 2017: un estilo "que permita mentir fácilmente", que sugiera física y química jugables. https://www.thumbsticks.com/gdc17-designing-zelda-breath-of-the-wild/
  - "Estilo pictórico que combina realismo y jugabilidad" (artbook *Creating a Champion*): https://nintendoeverything.com/art-director-on-why-zeldas-art-style-constantly-changes-and-how-breath-of-the-wilds-look-was-made/
- **[comunidad]** Según un análisis en vídeo de un bug, el cel shading sería un pase diferido que depende de un ID de material por píxel. Los personajes son toon y el terreno usa iluminación más realista. https://setsideb.com/?p=3303
- **[comunidad]** Receta de Roystan, inspirada en BotW:
  - 2 bandas de luz suavizadas con `smoothstep`, más ambiente;
  - especular Blinn-Phong "toon";
  - rim = (1 − N·V), solo en la cara iluminada.
  - https://roystan.net/articles/toon-shader/ (versión Unity: https://github.com/ciro-unity/BotW-ToonShader)
- **Conclusión práctica:** el "pictórico" de BotW viene sobre todo de la **niebla y bruma en capas** (perspectiva aérea), no de contornos. No encontré fuente oficial de que BotW use outlines. Probablemente casi no los usa.

### Super Mario Odyssey
- **[oficial]** Los entornos realistas (New Donk City) hacen que la acrobacia de Mario se lea mejor. Mario conserva sus proporciones de caricatura. https://nintendoeverything.com/mario-odyssey-director-on-having-mario-travel-the-world-says-hes-human-considering-many-characters-more/ (solo snippet)
- **[oficial]** El VFX mezcla lo caricaturesco y lo realista: más "Mario" cerca de Mario, más realista lejos (Junki Ikeuchi). https://nintendolife.com/news/2022/06/super-mario-odysseys-vfx-artist-on-combining-mario-with-the-real-world
- **[análisis de terceros]** 900p dinámico, 60 fps, mejor bloom y sombras en dock. Los objetos lejanos se animan a menos fps. https://www.destructoid.com/super-mario-odyssey-runs-at-900p-when-docked-720p-for-portable/
- No hay confirmación oficial de PBR.

### Super Mario Bros. Wonder (Ask the Developer)
- **[oficial]** "Las articulaciones y animaciones se más que duplicaron". Las expresiones que el rig no alcanza se resuelven **cambiando de modelo**. "La animación comunica el estado del personaje".
  - Volvieron a las poses icónicas del pixel art (salto con brazo arriba, derrape).
  - El cuerpo mira hacia donde avanza y la cara hacia el jugador.
  - https://www.nintendo.com/sg/interview/aqmx/02.html
- **[oficial]** Los efectos Wonder son eventos "con visuales poco convencionales". https://www.nintendo.com/sg/interview/aqmx/index.html

### Animal Crossing: New Horizons
- **[oficial]** CEDEC 2020, "diseño simbólico": quitar detalle a propósito, incluso en HD, para dejar huecos a la imaginación.
  - Siluetas simples y ojos expresivos.
  - Muebles reducidos a su esencia.
  - La cama como referencia de escala.
  - Variantes de textura en vez de modelos nuevos.
  - https://www.famitsu.com/news/202009/05205296.html
- **[análisis de terceros, GameXplain]** Cielo con scattering Rayleigh/Mie, sombras en todo, PBR "artístico", DOF contenido, AO, sin GI. https://nintendowire.com/news/2019/06/24/animal-crossing-new-horizons-tech-analysis-explains-why-it-looks-so-pretty/
- **[comunidad]** El "rolling log" (mundo curvo) se hace bajando la Y de cada vértice según su distancia a la cámara al cuadrado. https://notslot.com/tutorials/2020/04/world-bending-effect
  - No hay fuente oficial de ACNH sobre la técnica.

### Splatoon
- **[oficial]** Página de empleo de Nintendo (programador gráfico Ueda): Splatoon 2 pasó a **sombreado físico para la tinta**, pero tuvieron que ceder en varias cosas:
  - el realismo hacía difícil distinguir los bordes de tinta de cada equipo;
  - quitar sombras confundía paredes y suelos;
  - los brillos tapaban a los calamares nadando.
  - Conclusión: "la facilidad de juego antes que los gráficos impresionantes".
  - https://www.nintendo.co.jp/jobs/keyword/51.html
- **[comunidad]** Pintar la tinta en un render target en espacio UV: https://github.com/mixandjam/Splatoon-Ink. No hay charla GDC/CEDEC pública sobre esto.

### Pikmin 4
- **[análisis de terceros, Digital Foundry]** Unreal Engine, muchos post-efectos:
  - pelaje en Oatchi;
  - acabado "porcelana" brillante;
  - **DOF bokeh en el fondo que vende la escala miniatura**.
  - https://www.gonintendo.com/contents/24084-digital-foundry-takes-a-tech-deep-dive-into-pikmin-4 · https://nintendolife.com/news/2023/08/video-digital-foundrys-technical-analysis-of-pikmin-4
- **[oficial]** Cámara a ras de suelo para ver los objetos "desde la perspectiva de un Pikmin". https://www.nintendo.com/us/whatsnew/ask-the-developer-vol-10-pikmin-4-part-3/

### Luigi's Mansion 3
- **[análisis de terceros, DF vía resumen]** Sombras dinámicas de la linterna mezcladas con velas, SSR en suelos brillantes, espejos reales, DOF en cinemáticas, sin motion blur. https://dtf.ru/hard/79819-pochti-multfilm-pixar-glavnoe-iz-analiza-luigis-mansion-3-ot-digital-foundry

### Kirby y la Tierra Olvidada
- **[oficial]** La silueta perfectamente redonda de Kirby dificulta leer hacia dónde mira. Mejoraron sombras e iluminación para el 3D. Usan "cinta" de señalización integrada al mundo para leer alturas. https://www.nintendo.com/sg/interview/arzg/02.html
- Charla GDC 2023 "The Many Dimensions of Kirby" (no revisada): https://www.nintendolife.com/news/2023/04/kirby-gdc-panel-the-many-dimensions-of-kirby-now-available-online

### Sin fuente (especulación declarada)
- Rampas exactas, número de bandas y si hay contornos en Odyssey, Wonder o Kirby: **no verificado**.
- Pelo/shell en Kirby: **no encontrado**.
- Paper Mario (sprites 2D en 3D): no encontré material técnico oficial útil.

---

## 2. La receta (destilada)

Hay dos familias.

**A) "Toon" (BotW, Wind Waker, Kirby a ratos):** rampa de 2–3 tonos, sombra **coloreada** (no gris), rim light, bruma en capas.

**B) "PBR estilizado" (Odyssey, ACNH, Pikmin 4, Luigi's Mansion 3, Wonder):** PBR con albedo muy saturado y simplificado, materiales "juguete" (porcelana, plástico, terciopelo), AO, sombras suaves, DOF y bloom. La "caricatura" está en las formas y en la animación, no en el shader.

Ingredientes comunes:
1. **Formas:** siluetas simples y legibles, proporciones gordas, bordes biselados grandes (nada afilado), detalle quitado a propósito (ACNH, "diseño simbólico").
2. **Color:** paleta saturada pero con valores controlados. Las sombras tiran a azul/lavanda y las luces a cálido (split toning). Tonemapper que no desature.
3. **Luz:** hemisférica (cielo/suelo) como ambiente, una key con sombras suaves y un contraluz/rim que separa la silueta del fondo.
4. **Atmósfera:** niebla y perspectiva aérea por capas, fondos que se funden con el color del horizonte (BotW).
5. **Post:** bloom suave en lo emisivo, DOF o tilt-shift para la escala de juguete (Pikmin 4), viñeta ligera.
6. **Animación:** las 12 reglas de Disney con timing "snappy":
   - anticipación corta, acción rápida y asentamiento con rebote (spring subamortiguado);
   - squash & stretch conservando volumen;
   - acción superpuesta (hojas, alas, cola que llegan tarde);
   - idle "respirando" y parpadeo aleatorio;
   - poses claras (Wonder: la animación comunica el estado).

---

## 3. Cómo lo implementa la demo (three.js r169)

| Pieza | Dónde | Cómo |
|---|---|---|
| Rampa toon | `toon.js` → `RAMP`, `toon()` | `MeshToonMaterial` + `gradientMap` (DataTexture 128×1 con 2 escalones suaves). Uso `LinearFilter` a propósito para antialiasing del borde; la doc oficial recomienda `NearestFilter` para escalones duros. |
| Sombra coloreada | `toon.js` (`TOON_PARS`) | `onBeforeCompile` reemplaza `lights_toon_pars_fragment`: `mix(uShadeColor*.35, 1, ramp) * luz`. Lavanda de día, azul profundo de noche. |
| Rim light | `toon.js` (`RIM_SPEC`) | Fresnel `1−N·V` en banda dura (`smoothstep(.58,.66)`), sesgado hacia arriba, mezcla del color de rim y el albedo. |
| Especular "anime" | `toon.js` | Blinn-Phong con `smoothstep(.965,.975)`: mancha dura en cerámica, ojos, pico y latón. |
| Contornos | `toon.js` → `addOutline` | Casco invertido: copia con normales soldadas (`mergeVertices` y luego `computeVertexNormals`), extruida en view space proporcional a la profundidad (grosor constante en píxeles), `BackSide`. Color = versión oscura y saturada del albedo (no negro). Se apagan con el botón "Contornos". |
| Ambiente | `main.js` | `HemisphereLight` cielo/suelo, `DirectionalLight` key con `PCFSoftShadowMap` 2048, contraluz frío desde la ventana. |
| Tonemapping | `main.js` | `NeutralToneMapping` (Khronos PBR Neutral): conserva tono y saturación, a diferencia de ACES/AgX. |
| Bloom | `main.js` | `UnrealBloomPass` (umbral 0.9). Solo brillan el sol/luna HDR, la bombilla y las ventanas de la ciudad. |
| Grading + tilt-shift | `post.js` | Pase final: blur de 12 muestras que crece por encima de la banda de foco (miniatura), saturación ×1.16, split toning, viñeta. |
| Perspectiva aérea | `outside.js` | Dos capas de montañas (con un pico doble) con caras luz/sombra según la pendiente, nieve, y fusión con el color del horizonte. `Fog` lineal para la ciudad. |
| Cielo | `outside.js` | Gradiente, banda de bruma, sol y halo HDR de día; luna creciente y estrellas que titilan de noche. |
| Ciudad | `outside.js` | `InstancedMesh` de `RoundedBoxGeometry` pastel. Ventanas pintadas en el shader (`onBeforeCompile`) según el tamaño de cada instancia; de noche se encienden (emisivo). |
| Nubes | `outside.js` | Esferas toon blancas con base aplastada, sombra lavanda, deriva lenta. |
| Lluvia | `outside.js` | 900 trazos instanciados animados en el vertex shader, más gotas que caen estiradas, se aplastan al tocar la repisa y sueltan una corona de 3 gotitas. |
| Día/noche | `main.js` + `../sun.js` | `Auto` usa la altitud solar real de la ubicación de ejemplo; `Día` y `Noche` fuerzan. Todas las paletas interpolan suavemente. La lámpara se enciende sola de noche (con salto y parpadeo). |

**Animaciones** (`anim.js`: easings, `Spring` subamortiguado sub-stepped, `squash()` con conservación de volumen):
- **Planta (clic):**
  - anticipación: se agacha 0.13 s y las hojas caen;
  - salto con stretch y giro completo (`outCubic`);
  - aterrizaje con squash fuerte y rebote elástico; las hojas siguen por su cuenta (acción superpuesta);
  - en el primer clic la flor se abre pétalo a pétalo (`outBack`, escalonado 70 ms);
  - en reposo, respiración.
- **Pajarito "Chispa"** (diseño original):
  - llega volando en curva Bézier con aleteo y frena abriendo las alas (stretch) antes de posarse (squash);
  - en reposo respira, parpadea, mira hacia el puntero, salta de lado, inclina la cabeza y **se sacude el agua** soltando gotas;
  - al hacer clic se agacha (anticipación) y se va; vuelve a los 6–11 s.
- **Taza:** vapor de "bolitas" que aparecen con `outBack`, suben con espiral y se encogen (sin transparencia, como los puffs de Nintendo). Al hacer clic se tambalea y el vapor acelera.
- **Lámpara:** clic = salto con squash y alternar luz.

**Rendimiento:**
- Unas 75 fps medidas en este Chrome a DPR 2 y 1440×900.
- La geometría es procedural y no hay texturas, salvo la rampa.
- Lo caro es el shadow map y el bloom: si hace falta, baja `shadow.mapSize` a 1024 o el pixel ratio a 1.5.

---

## 4. Flujo en Blender (para después)

`blender/build_props.py` construye la taza, la maceta con planta y a Chispa con el mismo lenguaje visual y exporta `public/estilo/props.glb`.

```bash
blender -b -P blender/build_props.py
```

**No se ha ejecutado** todavía. Puede requerir ajustes menores según la versión 4.x; por ejemplo, el nombre de la opción de exportar colores de vértice cambió entre 4.1 y 4.2.

Reglas para que el estilo sobreviva al glTF:
- **Shader to RGB es solo de EEVEE y no se exporta** (https://docs.blender.org/manual/en/latest/render/shader_nodes/color/shader_to_rgb.html). Tampoco se exportan Color Ramp sobre iluminación ni los trucos NPR de nodos.
- **Qué sí se exporta** (https://docs.blender.org/manual/en/latest/addons/scene_gltf2.html):
  - Principled BSDF: base color, metallic, roughness, normal, emisión (con `KHR_materials_emissive_strength` si es mayor que 1);
  - texturas de imagen;
  - **atributo de color multiplicado en Base Color** (sale como `COLOR_0`);
  - unlit (`KHR_materials_unlit`);
  - y extensiones como clearcoat, sheen, transmission y `KHR_texture_transform`.
- Por eso el script:
  1. usa solo Principled BSDF con colores planos;
  2. hornea un **degradado vertical en el color de vértice** (más oscuro abajo, un AO "pintado") multiplicado al albedo;
  3. añade **Bevel + Weighted Normal** y los aplica al exportar (`export_apply=True`);
  4. exporta una animación de "respiración" (escala con volumen conservado).
- En three.js, la rampa, el rim y el contorno se vuelven a poner al cargar:

  ```js
  gltf.scene.traverse(o => {
    if (o.isMesh) {
      const m = toon(o.material.color, { spec: 0.4 });
      m.vertexColors = !!o.geometry.attributes.color;
      o.material = m;
      addOutline(o);
    }
  });
  ```

- Alternativa para texturas pintadas a mano: pinta en Blender (Texture Paint) o en Substance o Procreate, guarda como imagen y conéctala a Base Color. Eso sí se exporta.

**Sprites/2D en 3D** (Paper Mario, UI de Wonder):
- sprites como planos con `alphaTest` y `MeshToonMaterial` o `MeshBasicMaterial`;
- atlas de frames animados por UV (`KHR_texture_transform` o un offset en el shader);
- billboards orientados a la cámara.

En la demo, los brillos del cristal son la versión mínima: formas 2D planas.

---

## 5. Pendiente / próximos pasos
- Probar el script en Blender 4.2 y cargar `props.glb` en la demo con el reemplazo de materiales de arriba.
- DOF real por profundidad (`BokehPass` o un pase propio con `DepthTexture`) en lugar del tilt-shift por pantalla.
- Alternativa de contorno en post-proceso (Sobel sobre profundidad y normales) para comparar con el casco invertido.
- Mundo curvo tipo ACNH (`onBeforeCompile` en el vertex shader) si la escena crece hacia una calle.
