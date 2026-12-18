import { Prisma } from '@prisma/client';

/**
 * PostgreSQL lock_timeout (55P03) or a deadlock (40P01). Raw queries report the SQLSTATE in `meta.code` (P2010);
 * ORM statements report deadlocks as P2034 and lock timeouts only in the message of an unknown-request error.
 */
export function isLockConflict(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2034') return true;
    const meta = error.meta as { code?: unknown } | undefined;
    return error.code === 'P2010' && (meta?.code === '55P03' || meta?.code === '40P01');
  }
  return error instanceof Prisma.PrismaClientUnknownRequestError && /\b(55P03|40P01)\b|lock timeout|deadlock detected/.test(error.message);
}

/** A transaction that ran past Prisma's timeout (P2028), or a query that never got a pooled connection (P2024). */
export const isTransactionTimeout = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2028' || error.code === 'P2024');
