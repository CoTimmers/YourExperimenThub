import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const refreshToken = {
    create: vi.fn(),
    findUnique: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
  };
  const prisma = {
    refreshToken,
    $transaction: vi.fn(),
  };
  return { prisma, refreshToken, signAccessToken: vi.fn() };
});

vi.mock('../src/lib/prisma.js', () => ({ prisma: mocks.prisma }));
vi.mock('../src/plugins/auth.js', () => ({
  signAccessToken: mocks.signAccessToken,
}));

import { deleteRefreshToken, issueTokenPair, rotateRefreshToken } from '../src/modules/auth/tokens.js';

const user = {
  id: 'user-1',
  handle: 'researcher',
  accountType: 'researcher' as const,
  authVersion: 4,
};

describe('refresh-token lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.signAccessToken.mockImplementation((value: typeof user) => `access-v${value.authVersion}`);
    mocks.refreshToken.create.mockResolvedValue({});
  });

  it('issues a hashed refresh credential and a versioned access token', async () => {
    const pair = await issueTokenPair(user);

    expect(pair.accessToken).toBe('access-v4');
    expect(pair.refreshToken.length).toBeGreaterThan(20);
    expect(mocks.refreshToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: user.id,
        tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        expiresAt: expect.any(Date),
      }),
    });
    expect(mocks.refreshToken.create.mock.calls[0]?.[0]?.data.tokenHash).not.toBe(pair.refreshToken);
  });

  it('writes the refresh row through the transaction client it is given', async () => {
    const tx = { refreshToken: { create: vi.fn().mockResolvedValue({}) } };

    const pair = await issueTokenPair(user, tx as never);

    expect(pair.accessToken).toBe('access-v4');
    expect(tx.refreshToken.create).toHaveBeenCalledOnce();
    expect(mocks.refreshToken.create).not.toHaveBeenCalled();
  });

  it('deletes (never merely revokes) the token presented at logout', async () => {
    mocks.refreshToken.deleteMany.mockResolvedValue({ count: 1 });

    await deleteRefreshToken('logged-out-refresh-token');

    expect(mocks.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { tokenHash: expect.stringMatching(/^[a-f0-9]{64}$/) },
    });
    expect(mocks.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it('claims the old token and creates its successor in one transaction', async () => {
    const tx = {
      refreshToken: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'old-token',
          userId: user.id,
          expiresAt: new Date(Date.now() + 60_000),
          revokedAt: null,
          user,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({}),
      },
    };
    mocks.prisma.$transaction.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));

    const result = await rotateRefreshToken('old-refresh-token-value');

    expect(result.user).toEqual(user);
    expect(result.pair.accessToken).toBe('access-v4');
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'old-token', revokedAt: null },
    }));
    expect(tx.refreshToken.create).toHaveBeenCalledOnce();
    expect(result.pair.refreshToken).not.toBe('old-refresh-token-value');
  });

  it('commits family revocation before rejecting reuse of a rotated token', async () => {
    const tx = {
      refreshToken: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'reused-token',
          userId: user.id,
          expiresAt: new Date(Date.now() + 60_000),
          revokedAt: new Date(),
          user,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 2 }),
        create: vi.fn(),
      },
    };
    mocks.prisma.$transaction.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));

    await expect(rotateRefreshToken('reused-refresh-token')).rejects.toMatchObject({ statusCode: 401 });
    expect(tx.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(tx.refreshToken.create).not.toHaveBeenCalled();
  });

  it('does not mint a successor when another request already claimed the token', async () => {
    const tx = {
      refreshToken: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'racing-token',
          userId: user.id,
          expiresAt: new Date(Date.now() + 60_000),
          revokedAt: null,
          user,
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        create: vi.fn(),
      },
    };
    mocks.prisma.$transaction.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));

    await expect(rotateRefreshToken('racing-refresh-token')).rejects.toMatchObject({ statusCode: 401 });
    expect(tx.refreshToken.create).not.toHaveBeenCalled();
  });
});
