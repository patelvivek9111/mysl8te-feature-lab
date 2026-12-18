import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { isLockConflict, isTransactionTimeout } from './dbErrors';

const known = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('failed', { code, clientVersion: 'test', meta });
const unknown = (message: string) => new Prisma.PrismaClientUnknownRequestError(message, { clientVersion: 'test' });

describe('database error classification', () => {
  it('treats lock timeouts and deadlocks from raw and ORM queries as lock conflicts', () => {
    expect(isLockConflict(known('P2010', { code: '55P03' }))).toBe(true);
    expect(isLockConflict(known('P2010', { code: '40P01' }))).toBe(true);
    expect(isLockConflict(known('P2034'))).toBe(true);
    expect(isLockConflict(unknown('Error occurred during query execution: ... code: "55P03", message: "canceling statement due to lock timeout"'))).toBe(true);
    expect(isLockConflict(unknown('Error occurred during query execution: ... code: "40P01", message: "deadlock detected"'))).toBe(true);
  });

  it('matches only the SQLSTATE in ORM error messages, not words that user data could contain', () => {
    expect(isLockConflict(unknown('ERROR: deadlock detected'))).toBe(false);
    expect(isLockConflict(unknown('Unique constraint failed on value "lock timeout 55P03"'))).toBe(false);
    expect(isLockConflict(unknown('... code: "23505", message: "duplicate key 55P03"'))).toBe(false);
  });

  it('does not report other failures as lock conflicts', () => {
    expect(isLockConflict(known('P2010', { code: '23505' }))).toBe(false);
    expect(isLockConflict(known('P2002'))).toBe(false);
    expect(isLockConflict(known('P2028'))).toBe(false);
    expect(isLockConflict(unknown('connection reset'))).toBe(false);
    expect(isLockConflict(new Error('lock timeout'))).toBe(false);
  });

  it('recognizes transaction timeouts separately', () => {
    expect(isTransactionTimeout(known('P2028'))).toBe(true);
    expect(isTransactionTimeout(known('P2024'))).toBe(true);
    expect(isTransactionTimeout(known('P2034'))).toBe(false);
    expect(isTransactionTimeout(new Error('P2028'))).toBe(false);
  });
});
