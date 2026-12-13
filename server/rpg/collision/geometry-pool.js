import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { createZoneRouter } from '../../scale/zone-router.js';

// Prefer a warm worker in the same region, but never block on a busy region.
// All live world state, mechanism decisions and movement remain on the host.
export function createGeometryPool(dataPath, wodPath, size = Math.min(2, availableParallelism())) {
  if (!Number.isInteger(size) || size < 1 || size > 8) throw new RangeError('geometry workers must be 1–8');
  const slots = Array.from({ length: size }, (_, i) => ({ id: String(i), worker: null, job: null }));
  const router = createZoneRouter({ workers: slots.map(s => s.id) });
  const queue = [];
  const pending = new Map();
  const sources = new Map();
  let closed = false;

  function start(slot) {
    const worker = new Worker(new URL('./geometry-worker.js', import.meta.url), {
      workerData: { dataPath, wodPath },
      execArgv: [], // Host-only flags such as --input-type and --expose-gc are invalid for workers.
    });
    slot.worker = worker;
    worker.on('message', ({ error, result }) => {
      if (slot.worker !== worker) return;
      const { resolve, reject, timer } = slot.job;
      clearTimeout(timer);
      slot.job = null;
      worker.unref();
      if (error) reject(new Error(error));
      else resolve(result);
      pump();
    });
    worker.on('error', err => fail(slot, worker, err));
    worker.on('exit', code => fail(slot, worker, new Error(`Geometry worker exited (${code})`)));
  }

  function fail(slot, worker, error) {
    if (slot.worker !== worker) return;
    if (slot.job) {
      clearTimeout(slot.job.timer);
      slot.job.reject(error);
    }
    slot.job = null;
    slot.worker = null;
    void worker?.terminate();
    if (!closed) queueMicrotask(pump);
  }

  function pump() {
    while (queue.length && !closed) {
      const preferred = slots[router.route(queue[0].request.location).workerId];
      const slot = preferred.job ? slots.find(s => !s.job) : preferred;
      if (!slot) return;
      const job = slot.job = queue.shift();
      try {
        if (!slot.worker) start(slot);
        const worker = slot.worker;
        job.timer = setTimeout(() => fail(slot, worker, new Error('Geometry build timed out')), 60_000);
        worker.ref();
        worker.postMessage(job.request);
      } catch (error) {
        fail(slot, slot.worker, error);
      }
    }
  }

  function submit(request) {
    if (closed) return Promise.reject(new Error('Geometry pool closed'));
    const key = request.kind === 'source' ? 'source:' + request.location : request.location;
    if (pending.has(key)) return pending.get(key);
    if (queue.length >= 128) return Promise.reject(new Error('Geometry queue full'));
    const promise = new Promise((resolve, reject) => {
      queue.push({ request, resolve, reject });
      pump();
    }).then(result => {
      if (!closed && (request.kind === 'town' || request.kind === 'source')) {
        sources.set(request.location, result.mesh.source);
        if (sources.size > 128) sources.delete(sources.keys().next().value);
      }
      return result;
    }).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  }

  return {
    size,
    town: location => submit({ kind: 'town', location }),
    wilderness: job => submit({ ...job, kind: 'wilderness' }),
    interior: location => submit({ kind: 'interior', location }),
    async source(location) {
      // Let a collision request from the same arrival take precedence.
      await Promise.resolve();
      const cached = sources.get(location);
      if (cached) return cached;
      const full = pending.get(location);
      return (await (full ?? submit({ kind: 'source', location }))).mesh.source;
    },
    async close() {
      closed = true;
      const error = new Error('Geometry pool closed');
      for (const job of queue.splice(0)) job.reject(error);
      sources.clear();
      await Promise.all(slots.map(slot => {
        if (slot.job) {
          clearTimeout(slot.job.timer);
          slot.job.reject(error);
          slot.job = null;
        }
        const worker = slot.worker;
        slot.worker = null;
        return worker?.terminate();
      }));
    },
  };
}
