import { createHash } from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { Worker } from 'worker_threads';
import { renderFeedbackPdf, type ExportInput } from './pdfExport';

/**
 * Renders feedback PDFs on worker threads so a large export cannot stall the API's event loop, and keeps
 * recent results in a per-process LRU cache. The cache key hashes the exact input the viewer is allowed to
 * see (grade, rubric, annotations, replies, draft flags) plus the identity of the stored original file, so
 * any edit, publish, or role difference produces a different key and a stale or foreign copy is never served.
 * The cache is in memory, so a deploy (new renderer code) always starts empty.
 */

export type ExportRenderInput = Omit<ExportInput, 'originalPdf'>;

export class ExportBusyError extends Error {
  constructor() {
    super('Too many feedback exports are being prepared; try again shortly');
  }
}

interface Config {
  threads: number;
  queueLimit: number;
  timeoutMs: number;
  workerHeapMb: number;
  cacheBytes: number;
}

const envNumber = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return process.env[name] !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
};

const config: Config = {
  threads: Math.floor(envNumber('EXPORT_RENDER_THREADS', 2)),
  queueLimit: Math.floor(envNumber('EXPORT_RENDER_QUEUE', 16)),
  timeoutMs: envNumber('EXPORT_RENDER_TIMEOUT_MS', 60_000),
  workerHeapMb: envNumber('EXPORT_RENDER_HEAP_MB', 512),
  cacheBytes: envNumber('EXPORT_CACHE_MB', 64) * 1024 * 1024,
};

interface Job {
  input: ExportInput;
  resolve: (pdf: Uint8Array) => void;
  reject: (error: Error) => void;
}

interface Slot {
  worker: Worker;
  job: (Job & { id: number; timer: NodeJS.Timeout }) | null;
  failure: Error | null;
}

const WORKER_FILE = path.join(__dirname, `pdfExportWorker${path.extname(__filename)}`);
const slots = new Set<Slot>();
const queue: Job[] = [];
let nextJobId = 1;

const cache = new Map<string, Buffer>();
let cachedBytes = 0;
const inflight = new Map<string, Promise<Buffer>>();
const stats = { hits: 0, misses: 0, shared: 0, renders: 0, rejectedBusy: 0 };

function finish(slot: Slot, outcome: { pdf?: Uint8Array; error?: Error }) {
  const job = slot.job;
  if (!job) return;
  clearTimeout(job.timer);
  slot.job = null;
  slot.worker.unref();
  if (outcome.error) job.reject(outcome.error);
  else job.resolve(outcome.pdf!);
}

function spawn(): Slot {
  const worker = new Worker(WORKER_FILE, { resourceLimits: config.workerHeapMb ? { maxOldGenerationSizeMb: config.workerHeapMb } : undefined });
  const slot: Slot = { worker, job: null, failure: null };
  worker.unref();
  worker.on('message', (message: { id: number; pdf?: Uint8Array; error?: string }) => {
    if (slot.job?.id !== message.id) return;
    finish(slot, message.error !== undefined ? { error: new Error(message.error) } : { pdf: message.pdf });
    pump();
  });
  worker.on('error', (error) => {
    slot.failure = error;
  });
  worker.on('exit', () => {
    slots.delete(slot);
    finish(slot, { error: slot.failure ?? new Error('The export renderer stopped unexpectedly') });
    pump();
  });
  slots.add(slot);
  return slot;
}

function pump() {
  while (queue.length) {
    let slot = [...slots].find((candidate) => !candidate.job);
    if (!slot && slots.size < config.threads) slot = spawn();
    if (!slot) return;
    const job = queue.shift()!;
    const id = nextJobId++;
    const target = slot;
    const timer = setTimeout(() => {
      target.failure = new Error('The feedback export took too long to render');
      void target.worker.terminate();
    }, config.timeoutMs);
    target.job = { ...job, id, timer };
    target.worker.ref();
    const original = job.input.originalPdf;
    // Only hand over buffers this module owns outright; small Node Buffers can share a pooled ArrayBuffer.
    const transfer = original && original.byteOffset === 0 && original.byteLength === original.buffer.byteLength ? [original.buffer as ArrayBuffer] : [];
    target.worker.postMessage({ id, input: job.input }, transfer);
  }
}

function renderOnWorker(input: ExportInput): Promise<Uint8Array> {
  if (config.threads === 0) return renderFeedbackPdf(input);
  if (queue.length >= config.queueLimit) {
    stats.rejectedBusy += 1;
    return Promise.reject(new ExportBusyError());
  }
  return new Promise((resolve, reject) => {
    queue.push({ input, resolve, reject });
    pump();
  });
}

function remember(key: string, pdf: Buffer) {
  if (pdf.byteLength > config.cacheBytes / 4) return;
  cache.set(key, pdf);
  cachedBytes += pdf.byteLength;
  for (const [oldKey, old] of cache) {
    if (cachedBytes <= config.cacheBytes) break;
    cache.delete(oldKey);
    cachedBytes -= old.byteLength;
  }
}

/** Returns the feedback PDF for exactly this input, rendering it off the request thread on a cache miss. */
export async function getFeedbackPdf(input: ExportRenderInput, originalPdfPath: string | null): Promise<Buffer> {
  const file = originalPdfPath ? await fs.stat(originalPdfPath).catch(() => null) : null;
  const identity = file && originalPdfPath ? `${originalPdfPath}\0${file.size}\0${file.mtimeMs}` : 'none';
  const key = createHash('sha256').update(identity).update('\0').update(JSON.stringify(input)).digest('hex');

  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    stats.hits += 1;
    return cached;
  }
  const pending = inflight.get(key);
  if (pending) {
    stats.shared += 1;
    return pending;
  }
  stats.misses += 1;
  const render = (async () => {
    const originalPdf = file && originalPdfPath ? await fs.readFile(originalPdfPath).catch(() => null) : null;
    const pdf = await renderOnWorker({ ...input, originalPdf });
    stats.renders += 1;
    const buffer = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength);
    remember(key, buffer);
    return buffer;
  })();
  inflight.set(key, render);
  try {
    return await render;
  } finally {
    inflight.delete(key);
  }
}

export function exportRendererStats() {
  return { ...stats, cachedEntries: cache.size, cachedBytes, workers: slots.size, queued: queue.length, threads: config.threads };
}

export function clearExportCache(): void {
  cache.clear();
  cachedBytes = 0;
}

/** Test and benchmark hook. Changing the thread count or heap limit restarts the workers. */
export async function configureExportRenderer(changes: Partial<Config>): Promise<void> {
  const restart = (changes.threads !== undefined && changes.threads !== config.threads) || (changes.workerHeapMb !== undefined && changes.workerHeapMb !== config.workerHeapMb);
  Object.assign(config, changes);
  if (restart) await closeExportRenderer();
}

export async function closeExportRenderer(): Promise<void> {
  await Promise.all([...slots].map((slot) => slot.worker.terminate()));
}
