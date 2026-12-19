// The engine's example assets: generic, publicly sold or CC0 objects that show the asset contract (src/assets/_kit.js).
// A project adds its own on top with registerAssets() (src/darkroom/registry.js).
import aTapete from './tapete-escritorio.js';
import aLampara from './lampara-simrishamn.js';
import aMassangeana from './planta-massangeana.js';
import aSofa from './sofa-nockeby.js';
import aCojin from './cojin-tejido.js';
import aJuegosMesa from './juegos-mesa.js';
import aPlantaSingonio from './planta-singonio.js';
import aPlantaSuculenta from './planta-suculenta.js';
import aJarron from './jarron-ceramica.js';
import aCuenco from './cuenco-madera.js';
import aFrutero from './frutero-madera.js';
import aElefante from './elefante-madera.js';
import aPortarretrato from './portarretrato.js';

export const assets = [aTapete, aLampara, aMassangeana, aSofa, aCojin, aJuegosMesa,
  aPlantaSingonio, aPlantaSuculenta, aJarron, aCuenco, aFrutero, aElefante, aPortarretrato].flat();
export const byId = Object.fromEntries(assets.map((a) => [a.id, a]));
