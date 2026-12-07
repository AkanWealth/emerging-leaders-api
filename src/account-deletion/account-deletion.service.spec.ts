/// <reference types="jest" />
import * as bcrypt from 'bcrypt';
import {
  AccountDeletionService,
  GRACE_PERIOD_MS,
} from './account-deletion.service';

describe('AccountDeletionService', () => {
  let prisma: any;
  let mail: any;
  let service: AccountDeletionService;
  let user: any;

  beforeEach(async () => {
    user = {
      id: 'u1',
      email: 'a@b.com',
      isAdmin: false,
      deletionScheduledAt: null,
      deletionCodeHash: await bcrypt.hash('123456', 4),
      deletionCodeExpiresAt: new Date(Date.now() + 60_000),
      deletionCodeAttempts: 0,
    };
    prisma = {
      user: {
        findFirst: jest.fn().mockImplementation(async () => user),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      fcmToken: { deleteMany: jest.fn() },
      activityLog: { create: jest.fn() },
      $transaction: jest.fn(),
    };
    mail = {
      sendAccountDeletionCode: jest.fn().mockResolvedValue(undefined),
      sendAccountDeletionScheduled: jest.fn().mockResolvedValue(undefined),
    };
    service = new AccountDeletionService(prisma, mail);
  });

  it('disables the account and schedules deletion 3 days out', async () => {
    const before = Date.now();
    const result = await service.confirm('a@b.com', '123456', 'u1');

    expect(result.status).toBe('scheduled');
    const { data } = prisma.user.update.mock.calls[0][0];
    expect(data.status).toBe('DEACTIVATED');
    expect(data.refreshToken).toBeNull();
    expect(data.deletionScheduledAt.getTime()).toBeGreaterThanOrEqual(
      before + GRACE_PERIOD_MS,
    );
  });

  it('does nothing when the link id belongs to another account', async () => {
    expect(await service.confirm('a@b.com', '123456', 'other')).toEqual({
      status: 'invalid',
    });
    await service.requestCode('a@b.com', 'other');
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(mail.sendAccountDeletionCode).not.toHaveBeenCalled();
  });

  it('rejects a wrong, expired or used-up code', async () => {
    expect((await service.confirm('a@b.com', '000000')).status).toBe('invalid');

    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    expect((await service.confirm('a@b.com', '123456')).status).toBe('invalid');

    user.deletionCodeExpiresAt = new Date(Date.now() - 1);
    expect((await service.confirm('a@b.com', '123456')).status).toBe('invalid');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses admin accounts', async () => {
    user.isAdmin = true;
    expect((await service.confirm('a@b.com', '123456')).status).toBe('admin');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('emails a new code, but not twice within a minute', async () => {
    user.deletionCodeExpiresAt = null;
    await service.requestCode('a@b.com', 'u1');
    expect(mail.sendAccountDeletionCode).toHaveBeenCalledTimes(1);

    user.deletionCodeExpiresAt = new Date(Date.now() + 15 * 60_000);
    await service.requestCode('a@b.com', 'u1');
    expect(mail.sendAccountDeletionCode).toHaveBeenCalledTimes(1);
  });
});
