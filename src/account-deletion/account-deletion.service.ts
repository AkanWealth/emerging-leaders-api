import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import * as bcrypt from 'bcrypt';
import { randomInt } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';

export const GRACE_PERIOD_MS = 3 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 15 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

export type ConfirmResult =
  | { status: 'invalid' }
  | { status: 'admin' }
  | { status: 'scheduled'; deleteOn: Date };

export function formatDeletionDate(date: Date): string {
  return `${date.toLocaleString('en-GB', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'UTC',
  })} UTC`;
}

@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
  ) {}

  /**
   * Emails a code to the account owner. Returns nothing either way, so the
   * page never reveals whether an email or account id exists.
   */
  async requestCode(email: string, accountId?: string): Promise<void> {
    const user = await this.findAccount(email, accountId);
    if (!user) return;

    if (user.deletionCodeExpiresAt) {
      const remaining = user.deletionCodeExpiresAt.getTime() - Date.now();
      const justSent = remaining > CODE_TTL_MS - RESEND_COOLDOWN_MS;
      // A code with no attempts left stays in place until it expires,
      // so asking again doesn't buy more guesses.
      const lockedOut =
        remaining > 0 && user.deletionCodeAttempts >= MAX_ATTEMPTS;
      if (justSent || lockedOut) return;
    }

    const code = randomInt(100000, 1000000).toString();
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        deletionCodeHash: await bcrypt.hash(code, 10),
        deletionCodeExpiresAt: new Date(Date.now() + CODE_TTL_MS),
        deletionCodeAttempts: 0,
      },
    });

    // Not awaited: response time shouldn't depend on whether the account exists
    this.mailService
      .sendAccountDeletionCode(user.email, code)
      .catch((error) =>
        this.logger.error(`Deletion code email failed for ${user.id}`, error),
      );
  }

  /** Checks the code, then disables the account and schedules its deletion. */
  async confirm(
    email: string,
    code: string,
    accountId?: string,
  ): Promise<ConfirmResult> {
    const user = await this.findAccount(email, accountId);
    if (
      !user?.deletionCodeHash ||
      !user.deletionCodeExpiresAt ||
      user.deletionCodeExpiresAt < new Date()
    ) {
      return { status: 'invalid' };
    }

    // Count the attempt before comparing so parallel guesses can't skip the limit
    const { count } = await this.prisma.user.updateMany({
      where: { id: user.id, deletionCodeAttempts: { lt: MAX_ATTEMPTS } },
      data: { deletionCodeAttempts: { increment: 1 } },
    });
    if (!count || !(await bcrypt.compare(code, user.deletionCodeHash))) {
      return { status: 'invalid' };
    }

    // Admin accounts are managed from the admin panel
    if (user.isAdmin) return { status: 'admin' };

    // A second request keeps the original date
    const deleteOn =
      user.deletionScheduledAt ?? new Date(Date.now() + GRACE_PERIOD_MS);

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: {
          status: 'DEACTIVATED',
          deletionScheduledAt: deleteOn,
          refreshToken: null,
          deletionCodeHash: null,
          deletionCodeExpiresAt: null,
          deletionCodeAttempts: 0,
        },
      }),
      // Stop push notifications straight away
      this.prisma.fcmToken.deleteMany({ where: { userId: user.id } }),
      this.prisma.activityLog.create({
        data: {
          userId: user.id,
          action: 'DELETION_REQUESTED',
          metadata: `Account scheduled for deletion on ${deleteOn.toISOString()}`,
        },
      }),
    ]);

    this.mailService
      .sendAccountDeletionScheduled(user.email, formatDeletionDate(deleteOn))
      .catch((error) =>
        this.logger.error(`Deletion notice email failed for ${user.id}`, error),
      );

    return { status: 'scheduled', deleteOn };
  }

  @Cron(CronExpression.EVERY_HOUR)
  async deleteDueAccounts(): Promise<void> {
    const due = await this.prisma.user.findMany({
      where: { deletionScheduledAt: { lte: new Date() }, isAdmin: false },
      select: { id: true },
    });

    for (const { id } of due) {
      try {
        await this.deleteAccount(id);
        this.logger.log(`Deleted account ${id}`);
      } catch (error) {
        // Left in place, so the next run tries again
        this.logger.error(`Could not delete account ${id}`, error);
      }
    }
  }

  /**
   * Permanently removes a user and their data. Most relations don't cascade,
   * so children are deleted first. A new table that references User must be
   * added here.
   */
  async deleteAccount(userId: string): Promise<void> {
    const own = { userId };
    const ownProject = { userId };

    await this.prisma.$transaction(
      async (tx) => {
        // Re-check inside the transaction in case support just cancelled it
        const { count } = await tx.user.updateMany({
          where: { id: userId, deletionScheduledAt: { lte: new Date() } },
          data: { refreshToken: null },
        });
        if (!count) return;

        await tx.budgetNotification.deleteMany({
          where: { OR: [own, { Budget: own }, { SavingsGoal: { userId } }] },
        });
        await tx.goalNotification.deleteMany({
          where: { OR: [own, { project: ownProject }] },
        });
        await tx.userGoalProgress.deleteMany({
          where: { OR: [own, { goal: { projects: ownProject } }] },
        });
        await tx.userProjectProgress.deleteMany({
          where: { OR: [own, { project: ownProject }] },
        });
        await tx.userBudgetProgress.deleteMany({
          where: { OR: [own, { Budget: own }, { SavingsGoal: { userId } }] },
        });
        await tx.userMindsetProgress.deleteMany({ where: own });

        await tx.savingsTopUp.deleteMany({
          where: { OR: [own, { SavingsGoal: { userId } }] },
        });
        await tx.savingsGoal.deleteMany({ where: own });
        await tx.expense.deleteMany({ where: own });
        await tx.income.deleteMany({ where: own });
        await tx.budget.deleteMany({ where: own });

        await tx.recurringIncomeLog.deleteMany({
          where: {
            recurringIncome: { OR: [own, { wallet: { userId } }] },
          },
        });
        await tx.recurringIncome.deleteMany({
          where: { OR: [own, { wallet: { userId } }] },
        });
        await tx.wallet.deleteMany({ where: own });
        await tx.financeSetup.deleteMany({ where: own });

        await tx.goal.deleteMany({ where: { projects: ownProject } });
        await tx.project.deleteMany({ where: own });
        await tx.category.deleteMany({ where: own });

        await tx.module1.deleteMany({ where: own });
        await tx.module2.deleteMany({ where: own });
        await tx.module3.deleteMany({ where: own });
        await tx.note.deleteMany({ where: own });
        await tx.userAssessment.deleteMany({ where: own });
        await tx.ticket.deleteMany({ where: own });

        await tx.notification.deleteMany({
          where: { OR: [{ receiverId: userId }, { senderId: userId }] },
        });
        await tx.notificationPreference.deleteMany({ where: own });
        await tx.fcmToken.deleteMany({ where: own });
        await tx.otp.deleteMany({ where: own });
        await tx.activityLog.deleteMany({ where: own });

        // Published content belongs to the organisation, so it stays
        await tx.content.updateMany({
          where: { authorId: userId },
          data: { authorId: null },
        });

        await tx.user.delete({ where: { id: userId } });
      },
      { timeout: 30000 },
    );
  }

  /** The email must belong to the account in the link, when the link has an id. */
  private async findAccount(email: string, accountId?: string) {
    const user = await this.prisma.user.findFirst({
      where: { email: { equals: email.trim(), mode: 'insensitive' } },
    });
    if (!user || (accountId && user.id !== accountId)) return null;
    return user;
  }
}
