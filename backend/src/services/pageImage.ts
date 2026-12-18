import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs/promises';
import path from 'path';
import { DocumentFormat } from '@prisma/client';
import { uploadDir } from './extract';

const execFileAsync = promisify(execFile);

export const PAGE_RENDER_DPI = 110;
export const PAGE_RENDER_LIMIT = 200;
/** Longest side in pixels, so an oversized page box cannot allocate a huge bitmap. */
export const PAGE_RENDER_MAX_PIXELS = 2000;
const positiveInt = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : fallback;
};

export class PageRenderBusyError extends Error {
  constructor() {
    super('Too many pages are rendering for you right now; try again in a few seconds');
  }
}

/**
 * Bounded render slots shared by everyone, plus a cap on how many renders one user may have
 * queued or running, so one viewer paging through a long PDF cannot starve the others.
 */
export function createRenderQueue(options: { concurrency: number; perUser: number }) {
  let running = 0;
  const waiting: Array<() => void> = [];
  const pendingByUser = new Map<string, number>();
  return {
    full: (userId: string) => (pendingByUser.get(userId) ?? 0) >= options.perUser,
    async run<T>(userId: string, work: () => Promise<T>): Promise<T> {
      const pending = pendingByUser.get(userId) ?? 0;
      if (pending >= options.perUser) throw new PageRenderBusyError();
      pendingByUser.set(userId, pending + 1);
      try {
        if (running >= options.concurrency) await new Promise<void>((resolve) => waiting.push(resolve));
        else running += 1;
        try {
          return await work();
        } finally {
          const nextInLine = waiting.shift();
          if (nextInLine) nextInLine();
          else running -= 1;
        }
      } finally {
        const left = (pendingByUser.get(userId) ?? 1) - 1;
        if (left > 0) pendingByUser.set(userId, left);
        else pendingByUser.delete(userId);
      }
    },
  };
}

const renderQueue = createRenderQueue({
  concurrency: positiveInt(process.env.PAGE_RENDER_CONCURRENCY, 2),
  perUser: positiveInt(process.env.PAGE_RENDER_PER_USER, 4),
});

const IMAGE_TYPES: Partial<Record<DocumentFormat, string>> = {
  PNG: 'image/png',
  JPG: 'image/jpeg',
  JPEG: 'image/jpeg',
  WEBP: 'image/webp',
  BMP: 'image/bmp',
};

type PageDocument = { id: string; format: DocumentFormat; storedFilename: string; pageCount: number | null };

/** Number of pages that can be drawn on, or 0 when the format has no page image. */
export function markablePages(document: PageDocument): number {
  if (IMAGE_TYPES[document.format]) return 1;
  if (document.format === 'PDF') return Math.min(Math.max(document.pageCount ?? 1, 1), PAGE_RENDER_LIMIT);
  return 0;
}

/** Longest side of one page in PDF points, or null (render with -scale-to as a precaution) if pdfinfo cannot tell. */
async function longestSidePoints(filePath: string, page: number): Promise<number | null> {
  const { stdout } = await execFileAsync('pdfinfo', ['-f', String(page), '-l', String(page), filePath], { timeout: 10_000, encoding: 'utf8' })
    .catch(() => ({ stdout: '' }));
  const match = /^Page\s+\d+\s+size:\s+([\d.]+)\s+x\s+([\d.]+)/m.exec(stdout);
  return match ? Math.max(Number(match[1]), Number(match[2])) : null;
}

const inflight = new Map<string, Promise<string>>();

const pageCacheDir = () => path.join(uploadDir(), 'pages');
const LAST_USE_RESOLUTION_MS = 10 * 60_000;

/**
 * Returns a cached PNG (or the original image) for one page; rendering runs once per page.
 * Throws PageRenderBusyError when `userId` already has the per-user maximum of renders pending.
 */
export async function pageImage(document: PageDocument, page: number, userId: string): Promise<{ filePath: string; contentType: string } | null> {
  if (!Number.isInteger(page) || page < 1 || page > markablePages(document)) return null;
  const original = path.join(uploadDir(), document.storedFilename);
  const imageType = IMAGE_TYPES[document.format];
  if (imageType) return { filePath: original, contentType: imageType };
  const cacheDir = pageCacheDir();
  const target = path.join(cacheDir, `${document.id}-${page}.png`);
  try {
    const { mtimeMs } = await fs.stat(target);
    // The modification time doubles as last use for the cache sweep. Touching it rarely keeps the ETag stable,
    // so browsers still get 304s, while the hourly sweep sees a recent enough time to keep viewed pages.
    if (Date.now() - mtimeMs > LAST_USE_RESOLUTION_MS) {
      const now = new Date();
      await fs.utimes(target, now, now);
    }
    return { filePath: target, contentType: 'image/png' };
  } catch {
    // not rendered yet
  }
  let job = inflight.get(target);
  if (!job) {
    if (renderQueue.full(userId)) throw new PageRenderBusyError();
    job = renderQueue.run(userId, async () => {
      await fs.mkdir(cacheDir, { recursive: true });
      const prefix = path.join(cacheDir, `${document.id}-${page}.tmp-${process.pid}-${Date.now()}`);
      try {
        const longest = await longestSidePoints(original, page);
        const size = longest === null || (longest / 72) * PAGE_RENDER_DPI > PAGE_RENDER_MAX_PIXELS
          ? ['-scale-to', String(PAGE_RENDER_MAX_PIXELS)]
          : ['-r', String(PAGE_RENDER_DPI)];
        await execFileAsync('pdftoppm', ['-png', ...size, '-f', String(page), '-l', String(page), '-singlefile', original, prefix], { timeout: 30_000 });
        await fs.rename(`${prefix}.png`, target);
      } catch (error) {
        await fs.rm(`${prefix}.png`, { force: true });
        throw error;
      }
      return target;
    }).finally(() => inflight.delete(target));
    inflight.set(target, job);
  }
  await job;
  return { filePath: target, contentType: 'image/png' };
}

const CACHE_FILE = /^(.+?)-(\d+)(\.png|\.tmp-\d+-\d+\.png)$/;
/** Temp files older than this belong to a crashed or killed render. */
const STALE_TEMP_MS = 10 * 60_000;

export type PageCacheSweep = { removedOrphans: number; removedTemp: number; evicted: number; keptBytes: number };

/**
 * Deletes page renders whose document no longer exists, abandoned temp files, and then the least recently
 * used pages until the cache fits in `maxBytes`. Renders in flight in this process are left alone.
 */
export async function prunePageCache(options: {
  liveDocumentIds: (ids: string[]) => Promise<Set<string>>;
  maxBytes: number;
  dir?: string;
  now?: number;
}): Promise<PageCacheSweep> {
  const dir = options.dir ?? pageCacheDir();
  const now = options.now ?? Date.now();
  const sweep: PageCacheSweep = { removedOrphans: 0, removedTemp: 0, evicted: 0, keptBytes: 0 };
  const names = await fs.readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] as string[];
    throw error;
  });
  const files: Array<{ name: string; documentId: string; temp: boolean; size: number; mtimeMs: number }> = [];
  for (const name of names) {
    const match = CACHE_FILE.exec(name);
    if (!match) continue;
    const stat = await fs.stat(path.join(dir, name)).catch(() => null);
    if (!stat?.isFile()) continue;
    files.push({ name, documentId: match[1], temp: match[3] !== '.png', size: stat.size, mtimeMs: stat.mtimeMs });
  }
  const live = await options.liveDocumentIds([...new Set(files.map((file) => file.documentId))]);
  const remove = async (name: string) => {
    if (inflight.has(path.join(dir, name.replace(/\.tmp-.*$/, '.png')))) return false;
    await fs.rm(path.join(dir, name), { force: true });
    return true;
  };
  const kept: typeof files = [];
  for (const file of files) {
    if (file.temp) {
      if (now - file.mtimeMs > STALE_TEMP_MS && await remove(file.name)) sweep.removedTemp += 1;
    } else if (!live.has(file.documentId)) {
      if (await remove(file.name)) sweep.removedOrphans += 1;
    } else {
      kept.push(file);
    }
  }
  let total = kept.reduce((sum, file) => sum + file.size, 0);
  for (const file of kept.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
    if (total <= options.maxBytes) break;
    if (await remove(file.name)) {
      total -= file.size;
      sweep.evicted += 1;
    }
  }
  sweep.keptBytes = total;
  return sweep;
}
