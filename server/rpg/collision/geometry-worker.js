import { parentPort, workerData } from 'node:worker_threads';
import { arena2Files, parseTownId, wildernessGeometry } from './arena2.js';
import { createLocalWodPack } from '../wilderness/local-pack.js';
import { serverWorldData } from '../wilderness/replacements.js';
import { loadTown } from '../../../client/world/town.js';
import { worldFromTown } from '../../../client/gameplay/collision/world.js';
import { loadDungeon, loadInterior, openWorldData, parseLocation } from '../../../client/world/interiors/index.js';

const { dataPath, wodPath } = workerData;
const assets = createLocalWodPack(wodPath);
let files, worldData, interiors;

async function build(job) {
  files ??= await arena2Files(dataPath);
  worldData ??= await serverWorldData(wodPath);
  const { location, kind } = job;
  let mesh;
  if (kind === 'wilderness') {
    mesh = await wildernessGeometry(files, job, assets, worldData);
    // Discard the sampler closures after joining adjacent town geometry.
    mesh.wilderness = { datum: mesh.wilderness.datum };
  } else if (kind === 'interior') {
    interiors ??= await openWorldData(files, { worldData });
    const load = parseLocation(location)?.kind === 'dungeon' ? loadDungeon : loadInterior;
    mesh = await load(interiors, location, { geometryOnly: true });
  } else {
    const town = parseTownId(location);
    if (!town) throw new Error(`Invalid town ${location}`);
    mesh = await loadTown(files, { ...town, geometryOnly: true, worldData, sourceOnly: kind === 'source' });
    if (kind === 'source') return { mesh };
  }
  // Include alternate geometry in the index. The host supplies the live gate/door callback.
  const spatialIndex = worldFromTown(mesh, { mechanismActive: () => false }).spatialIndex();
  return { mesh, spatialIndex };
}

parentPort.on('message', async job => {
  try {
    const result = await build(job);
    const buffers = new Set();
    function collect(value) {
      if (ArrayBuffer.isView(value)) buffers.add(value.buffer);
      else if (value && typeof value === 'object') for (const child of Object.values(value)) collect(child);
    }
    collect(result);
    parentPort.postMessage({ result }, [...buffers]);
  } catch (err) {
    parentPort.postMessage({ error: err.message });
  }
});
