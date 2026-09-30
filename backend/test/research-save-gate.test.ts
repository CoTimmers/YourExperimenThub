import net from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, createTestUser, type TestUser } from './helpers/integration.js';

// The per-replica gate of sizeable `PUT …/database` bodies (REVIEW-1B B1 and
// risks 1–2), exercised with real sockets: `app.inject` never closes a
// connection, so it cannot show a slot leaking on a client disconnect.

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, timeoutMs = 3_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition not met in time');
    await sleep(20);
  }
}

describe('large-save gate', () => {
  let app: FastifyInstance;
  let owner: TestUser;
  let port: number;
  let gate: typeof import('../src/modules/research/sync-body-gate.js');
  const sockets: net.Socket[] = [];

  beforeAll(async () => {
    app = await buildTestApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    port = (app.server.address() as net.AddressInfo).port;
    gate = await import('../src/modules/research/sync-body-gate.js');
    owner = await createTestUser({ accountType: 'researcher' });
  });

  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.destroy();
    gate.syncGateTiming.waitMs = gate.LARGE_SYNC_WAIT_MS;
    gate.syncGateTiming.bodyDeadlineMs = gate.SYNC_BODY_DEADLINE_MS;
  });

  afterAll(async () => {
    await app.close();
  });

  async function openPut(contentLength: number, firstBodyBytes = ''): Promise<net.Socket> {
    const socket = net.connect(port, '127.0.0.1');
    sockets.push(socket);
    socket.on('error', () => {});
    await new Promise((resolve) => socket.once('connect', resolve));
    socket.write(
      [
        'PUT /api/v1/research/experiments/exp-gate/database HTTP/1.1',
        'Host: 127.0.0.1',
        `Authorization: ${owner.headers.authorization}`,
        'Content-Type: application/json',
        `Content-Length: ${contentLength}`,
        '',
        firstBodyBytes,
      ].join('\r\n'),
    );
    return socket;
  }

  it('drops a queued save whose client disconnects, so its slot is never granted to a dead request (B1)', async () => {
    const r1 = (await gate.acquireLargeSyncSlot())!;
    const r2 = (await gate.acquireLargeSyncSlot())!;
    const socket = await openPut(5_000_000);
    await until(() => gate.largeSyncGateState().waiting === 1);
    socket.destroy();
    await until(() => gate.largeSyncGateState().waiting === 0);
    r1();
    expect(gate.largeSyncGateState()).toEqual({ active: 1, waiting: 0 });
    r2();
    expect(gate.largeSyncGateState()).toEqual({ active: 0, waiting: 0 });
  });

  it('releases the slot of a save aborted mid-body after the grant', async () => {
    const socket = await openPut(5_000_000, '{"a":"');
    await until(() => gate.largeSyncGateState().active === 1);
    socket.destroy();
    await until(() => gate.largeSyncGateState().active === 0);
  });

  it('closes a trickled body at the body deadline and frees its slot (risk 1)', async () => {
    gate.syncGateTiming.bodyDeadlineMs = 300;
    const socket = await openPut(5_000_000, '{"a":"');
    const closed = new Promise((resolve) => socket.once('close', resolve));
    await until(() => gate.largeSyncGateState().active === 1);
    const trickle = setInterval(() => socket.write('a'), 50);
    await closed;
    clearInterval(trickle);
    await until(() => gate.largeSyncGateState().active === 0);
  });

  it('gates medium bodies too (risk 2) and answers 503 SAVE_BUSY when no slot frees up', async () => {
    gate.syncGateTiming.waitMs = 100;
    const held: Array<() => void> = [];
    for (let i = 0; i < gate.MAX_CONCURRENT_MEDIUM_SYNCS; i += 1) held.push((await gate.acquireMediumSyncSlot())!);
    const body = JSON.stringify({ pad: 'a'.repeat(300 * 1024) });
    const busy = await fetch(`http://127.0.0.1:${port}/api/v1/research/experiments/exp-gate/database`, {
      method: 'PUT',
      headers: { ...owner.headers, 'content-type': 'application/json' },
      body,
    });
    expect(busy.status).toBe(503);
    expect(busy.headers.get('retry-after')).toBe('5');
    expect((await busy.json()).error.code).toBe('SAVE_BUSY');
    for (const release of held) release();
    // A small body is never gated.
    held.push(...(await Promise.all(Array.from({ length: gate.MAX_CONCURRENT_MEDIUM_SYNCS }, () => gate.acquireMediumSyncSlot()))).map((r) => r!));
    const small = await fetch(`http://127.0.0.1:${port}/api/v1/research/experiments/exp-gate/database`, {
      method: 'PUT',
      headers: { ...owner.headers, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(small.status).toBe(400);
    for (const release of held.splice(0)) release();
    expect(gate.mediumSyncGateState()).toEqual({ active: 0, waiting: 0 });
  });

  it('serves waiters in order and skips a waiter that aborted', async () => {
    const first = (await gate.acquireLargeSyncSlot())!;
    const second = (await gate.acquireLargeSyncSlot())!;
    const leaving = new AbortController();
    const a = gate.acquireLargeSyncSlot(5_000, leaving.signal);
    const b = gate.acquireLargeSyncSlot(5_000);
    expect(gate.largeSyncGateState().waiting).toBe(2);
    leaving.abort();
    expect(await a).toBeNull();
    first();
    const third = await b;
    expect(third).toEqual(expect.any(Function));
    second();
    third!();
    expect(gate.largeSyncGateState()).toEqual({ active: 0, waiting: 0 });
  });
});
