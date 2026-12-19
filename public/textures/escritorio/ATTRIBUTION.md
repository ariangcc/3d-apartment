# Texturas de los assets (src/assets/*)

Todas son **CC0 1.0 (dominio público)**: se pueden usar, modificar y redistribuir sin atribución obligatoria.
Se listan igual por cortesía y trazabilidad. Los archivos se re-comprimieron (JPEG q85-88, metadatos quitados);
algunos mapas de 2K se redujeron a 1K. Los mapas de rugosidad (`*_rough_1k.jpg`) se pasaron a escala de grises y se
normalizaron a media 0.9 (contraste ×1.5) para que el `roughness` del material sea la rugosidad efectiva de cada asset.

| Archivo(s) | Origen | Licencia | Uso |
|---|---|---|---|
| `walnut_veneer_diff_2k.jpg`, `walnut_veneer_nor_gl_2k.jpg` (y sus reducciones `_1k`, las que se usan en runtime), `walnut_veneer_rough_1k.jpg` | Poly Haven, *Walnut Veneer* — https://polyhaven.com/a/walnut_veneer | CC0 | chapa de nogal (tableros de madera) |
| `wood_floor_diff_2k.jpg` (y su reducción `wood_floor_diff_1k.jpg`, la que se usa en runtime), `wood_floor_nor_gl_1k.jpg`, `wood_floor_rough_1k.jpg`, `wood_floor_arm_1k.jpg` | Poly Haven, *Wood Floor* (Dimitrios Savva) — https://polyhaven.com/a/wood_floor | CC0 | piso de madera (el ARM se usa solo como oclusión: juntas de las tablas) |
| `white_oak_veneer_nor_gl_1k.jpg` | Poly Haven, *White Oak Veneer* — https://polyhaven.com/a/white_oak_veneer | CC0 | veta "faux-wood" (lamas de persianas) |
| `palm_bark_nor_gl_1k.jpg` | Poly Haven, *Palm Bark* — https://polyhaven.com/a/palm_bark | CC0 | relieve anillado del tronco de la Dracaena |
| `painted_plaster_wall_nor_gl_1k.jpg` | Poly Haven, *Painted Plaster Wall* (Amal Kumar) — https://polyhaven.com/a/painted_plaster_wall | CC0 | micro-relieve muy tenue de la pintura de paredes y techos (`paintedWall()`, `relief` 0.1: solo se nota con luz rasante) |
| `rough_linen_diff_1k.jpg`, `rough_linen_nor_gl_1k.jpg`, `rough_linen_arm_1k.jpg` | Poly Haven, *Rough Linen* (colormass, Rico Cilliers) — https://polyhaven.com/a/rough_linen | CC0 | tapizado del sofá NOCKEBY (`fabric('upholstery')`; color en escala de grises, teñido por parámetro; ARM = oclusión + rugosidad) |
| `velour_velvet_nor_gl_1k.jpg`, `velour_velvet_arm_1k.jpg` | Poly Haven, *Velour Velvet* (colormass, Rico Cilliers) — https://polyhaven.com/a/velour_velvet | CC0 | terciopelo (`fabric('velvet')`) |
| `leather_white_nor_gl_1k.jpg`, `leather_white_arm_1k.jpg` | Poly Haven, *Leather White* (Rob Tuytel) — https://polyhaven.com/a/leather_white | CC0 | cuero sintético (`leatherMaps()`) |
| `fabric034_nor_gl_1k.jpg`, `fabric034_rough_1k.jpg` | ambientCG, *Fabric 034* (fieltro) — https://ambientcg.com/view?id=Fabric034 | CC0 | tapete de escritorio |
| `metal009_nor_gl_1k.jpg`, `metal009_rough_1k.jpg` | ambientCG, *Metal 009* (cepillado) — https://ambientcg.com/view?id=Metal009 | CC0 | metal cepillado (cromo de la lámpara, tiradores, aros) |
| `metal051a_nor_gl_1k.jpg` | ambientCG, *Metal 051 A* (aluminio) — https://ambientcg.com/view?id=Metal051A | CC0 | aluminio anodizado |
| `plastic012a_nor_gl_1k.jpg`, `plastic012a_rough_1k.jpg` | ambientCG, *Plastic 012 A* — https://ambientcg.com/view?id=Plastic012A | CC0 | plásticos soft-touch |
| `paper001_color_1k.jpg`, `paper001_nor_gl_1k.jpg` | ambientCG, *Paper 001* — https://ambientcg.com/view?id=Paper001 | CC0 | papel |
| `paper005_color_1k.jpg`, `paper005_nor_gl_1k.jpg` | ambientCG, *Paper 005* (kraft) — https://ambientcg.com/view?id=Paper005 | CC0 | cartón / papel kraft |
| `fabric036_color_1k.jpg`, `fabric036_nor_gl_1k.jpg`, `fabric036_rough_1k.jpg` | ambientCG, *Fabric 036* (tejido liso tipo lino) — https://ambientcg.com/view?id=Fabric036 | CC0 | tapizado del sofá NOCKEBY (color pasado a escala de grises, teñido por parámetro), telas lisas en general (cortinas, bordes de colchón; solo normal/rugosidad) |
| `carpet014_color_1k.jpg`, `carpet014_nor_gl_1k.jpg`, `carpet014_rough_1k.jpg` | ambientCG, *Carpet 014* (alfombra de tejido plano tipo cesta) — https://ambientcg.com/view?id=Carpet014 | CC0 | relieve y sombreado de alfombras de tejido plano y su ribete (color en escala de grises como detalle) |
| `fabric084_nor_gl_1k.jpg`, `fabric084_rough_1k.jpg` | ambientCG, *Fabric 084* (microfibra) — https://ambientcg.com/view?id=Fabric084 | CC0 | malla de respaldos de silla |
| `fabric048_color_1k.jpg`, `fabric048_nor_gl_1k.jpg` | ambientCG, *Fabric 048* (acolchado) — https://ambientcg.com/view?id=Fabric048 | CC0 | tapa acolchada de colchón |
| `fabric019_nor_gl_1k.jpg` | ambientCG, *Fabric 019* (punto) — https://ambientcg.com/view?id=Fabric019 | CC0 | funda de punto de colchón |
| `marble011_color_1k.jpg`, `marble008_color_1k.jpg` | ambientCG, *Marble 011* (gris-marrón oscuro con vetas claras) y *Marble 008* (marrón con vetas beige) — https://ambientcg.com/view?id=Marble011 · https://ambientcg.com/view?id=Marble008 | CC0 | mármol tipo emperador: baldosas recortadas al azar de estas fotos (`src/assets/_materials.js`, `marble()`) |
| `marble012_color_1k.jpg`, `marble014_color_1k.jpg` | ambientCG, *Marble 012* (gris claro) y *Marble 014* (beige claro) — https://ambientcg.com/view?id=Marble012 · https://ambientcg.com/view?id=Marble014 | CC0 | veteado suave (en gris, bajo contraste) de los porcelanatos: pisos y azulejos (`porcelainTile()`) |
| `wood023_color_1k.jpg`, `wood023_nor_gl_1k.jpg`, `wood023_rough_1k.jpg` | ambientCG, *Wood 023* (veta recta fina) — https://ambientcg.com/view?id=Wood023 | CC0 | laminado tipo teca (`wood('teak')`) |
| `wood049_color_1k.jpg`, `wood049_nor_gl_1k.jpg`, `wood049_rough_1k.jpg` | ambientCG, *Wood 049* (veta recta con relieve, 80 cm) — https://ambientcg.com/view?id=Wood049 | CC0 | panel claro texturado (`wood('zebrano')`) |
| `tiles141_color_1k.jpg`, `tiles141_nor_gl_1k.jpg`, `tiles141_rough_1k.jpg` | ambientCG, *Tiles 141* (baldosa cuadrada tipo piedra) — https://ambientcg.com/view?id=Tiles141 | CC0 | salpicadero de baldosas (`tileBacksplash()`) |
| `terrazzo019s_color_1k.jpg` | ambientCG, *Terrazzo 019 S* — https://ambientcg.com/view?id=Terrazzo019S | CC0 | moteado fino del cuarzo de las encimeras (escala de grises, contraste ×0.3, teñido por parámetro; `quartz()`) |
| `imperfections008_rough_1k.jpg` | ambientCG, *Surface Imperfections 008* — https://ambientcg.com/view?id=SurfaceImperfections008 | CC0 | manchas y huellas en la rugosidad de superficies brillantes: cromo, loza y esmalte, cuarzo, mármol, porcelanato, barniz del escritorio (escala de grises re-mapeada a 0.32–1) |

Modelos 3D de Poly Haven (objetos genéricos de decoración): ver `public/models/ATTRIBUTION.md`.

Licencias: https://polyhaven.com/license · https://docs.ambientcg.com/license/

Las hojas de las plantas, las tapas de los juegos de mesa y otros textos siguen siendo
texturas procedurales (canvas) generadas en el navegador: no hay archivos de terceros para ellas.
