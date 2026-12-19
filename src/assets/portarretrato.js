// Generic decor: a standing picture frame with a landscape print (beach and hills), Poly Haven "Standing Picture
// Frame 02" (CC0 scan; the print is part of the CC0 asset). Turned so the picture faces +z.
import { polyHavenAsset } from './_gltf.js';

export default polyHavenAsset({
  id: 'portarretrato',
  model: 'standing_picture_frame_02',
  name: 'Portarretrato con foto de playa',
  dims: { w: 0.217, h: 0.266, d: 0.102 },
  turn: -Math.PI / 2,
  notes: 'Portarretrato de mesa genérico con apoyo trasero. Medidas del modelo escaneado: 22 × 27 cm, 10 cm de fondo con el apoyo.',
});
