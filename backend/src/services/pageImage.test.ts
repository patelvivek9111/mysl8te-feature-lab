import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { createRenderQueue, PageRenderBusyError, prunePageCache } from './pageImage';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('render queue', () => {
  it('caps renders pending per user without blocking other users, and frees the share when work ends', async () => {
    const queue = createRenderQueue({ concurrency: 1, perUser: 2 });
    const gates = [deferred(), deferred(), deferred()];
    const order: string[] = [];
    const first = queue.run('ada', async () => { order.push('ada-1'); await gates[0].promise; });
    const second = queue.run('ada', async () => { order.push('ada-2'); await gates[1].promise; });
    expect(queue.full('ada')).toBe(true);
    await expect(queue.run('ada', async () => 'never')).rejects.toBeInstanceOf(PageRenderBusyError);
    const other = queue.run('grace', async () => { order.push('grace-1'); await gates[2].promise; });
    expect(queue.full('grace')).toBe(false);
    await Promise.resolve();
    expect(order).toEqual(['ada-1']);
    gates[0].resolve();
    await first;
    expect(queue.full('ada')).toBe(false);
    gates[1].resolve();
    await second;
    gates[2].resolve();
    await other;
    expect(order).toEqual(['ada-1', 'ada-2', 'grace-1']);
    await expect(queue.run('ada', async () => 'again')).resolves.toBe('again');
  });

  it('releases the share when the work throws', async () => {
    const queue = createRenderQueue({ concurrency: 1, perUser: 1 });
    await expect(queue.run('ada', async () => { throw new Error('pdftoppm failed'); })).rejects.toThrow('pdftoppm failed');
    expect(queue.full('ada')).toBe(false);
    await expect(queue.run('ada', async () => 1)).resolves.toBe(1);
  });
});

describe('page cache sweep', () => {
  let dir = '';
  const live = 'aaaaaaaa-1111-4111-8111-111111111111';
  const gone = 'bbbbbbbb-2222-4222-8222-222222222222';
  const now = Date.now();

  async function file(name: string, bytes: number, ageMs: number) {
    const target = path.join(dir, name);
    await fs.writeFile(target, Buffer.alloc(bytes));
    const when = new Date(now - ageMs);
    await fs.utimes(target, when, when);
  }

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'page-cache-'));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('removes pages of removed documents, stale temp files, and the least recently used pages over the cap', async () => {
    await file(`${live}-1.png`, 100, 5_000);
    await file(`${live}-2.png`, 100, 60_000);
    await file(`${live}-3.png`, 100, 1_000);
    await file(`${gone}-1.png`, 100, 1_000);
    await file(`${live}-4.tmp-123-456.png`, 50, 11 * 60_000);
    await file(`${live}-5.tmp-123-789.png`, 50, 1_000);
    await file('README.txt', 10, 0);
    const asked: string[][] = [];
    const sweep = await prunePageCache({
      dir,
      now,
      maxBytes: 250,
      liveDocumentIds: async (ids) => {
        asked.push([...ids].sort());
        return new Set(ids.filter((id) => id === live));
      },
    });
    expect(asked).toEqual([[live, gone].sort()]);
    expect(sweep).toEqual({ removedOrphans: 1, removedTemp: 1, evicted: 1, keptBytes: 200 });
    expect((await fs.readdir(dir)).sort()).toEqual([`${live}-1.png`, `${live}-3.png`, `${live}-5.tmp-123-789.png`, 'README.txt'].sort());
  });

  it('does nothing when the cache folder does not exist yet', async () => {
    const sweep = await prunePageCache({ dir: path.join(dir, 'missing'), maxBytes: 0, liveDocumentIds: async () => new Set() });
    expect(sweep).toEqual({ removedOrphans: 0, removedTemp: 0, evicted: 0, keptBytes: 0 });
  });
});
