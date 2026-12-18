import { createApp } from './app';
import { seedDemo } from './seed';
import { startWorker } from './worker';
import { refreshStaleAnalyses } from './services/aiAssessment';
import { backfillExcludedOffsets } from './services/similarity';
import { prunePageCache } from './services/pageImage';
import prisma from './db/prisma';

const port = Number(process.env.PORT || 3001);
const configuredCacheMb = Number(process.env.PAGE_CACHE_MB);
const PAGE_CACHE_BYTES = (Number.isFinite(configuredCacheMb) && configuredCacheMb >= 0 ? configuredCacheMb : 1024) * 1024 * 1024;
const PAGE_CACHE_SWEEP_MS = 60 * 60_000;

async function sweepPageCache(): Promise<void> {
  const sweep = await prunePageCache({
    maxBytes: PAGE_CACHE_BYTES,
    liveDocumentIds: async (ids) => new Set((await prisma.document.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((row) => row.id)),
  });
  if (sweep.removedOrphans || sweep.removedTemp || sweep.evicted) {
    console.log(JSON.stringify({ level: 'info', message: 'swept page render cache', ...sweep }));
  }
}

async function main(): Promise<void> {
  if (process.env.SEED_ON_BOOT === 'true') {
    await seedDemo();
  }
  const app = createApp();
  app.listen(port, '0.0.0.0', () => {
    console.log(JSON.stringify({ level: 'info', message: 'academic review lab listening', port }));
  });
  startWorker();
  const refreshed = await refreshStaleAnalyses();
  if (refreshed > 0) console.log(JSON.stringify({ level: 'info', message: 'rebuilt analyses from an older model version', count: refreshed }));
  const backfilled = await backfillExcludedOffsets();
  if (backfilled > 0) console.log(JSON.stringify({ level: 'info', message: 'stored excluded-region offsets for older similarity reports', count: backfilled }));
  const logSweepError = (error: Error) => console.error(JSON.stringify({ level: 'error', message: 'page cache sweep failed', error: error.message }));
  await sweepPageCache().catch(logSweepError);
  setInterval(() => sweepPageCache().catch(logSweepError), PAGE_CACHE_SWEEP_MS).unref();
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
