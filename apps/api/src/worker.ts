import { initSentry } from "./lib/sentry";
void initSentry();
import { connectDb, closeDb } from "./db";
import { connectRedis, redis, startRedisEvictionMonitor } from "./lib/redis";
import { createPayoutWorker } from "./queues/processors/payout.processor";
import { createArchiveWorker, scheduleArchiveJob } from "./queues/archive.queue";
import { createLeagueWorker } from "./queues/processors/league.processor";
import { createGdprErasureWorker } from "./queues/processors/gdpr-erasure.processor";
import { createReferralBonusWorker } from "./queues/processors/referral-bonus.processor";
import { ensureLeagueRepeatableJobs } from "./queues/league.queue";
import { createSessionTimeoutWorker } from "./queues/processors/session-timeout.processor";
import {
  createLeaderboardRefreshWorker,
  leaderboardRefreshQueue,
} from "./queues/leaderboard-refresh.queue";
import { createRecurringChallengesWorker } from "./queues/processors/recurring-challenges.processor";
import { createChallengeReminderWorker } from "./queues/processors/challenge-reminder.processor";
import { ensureRecurringChallengesRepeatableJobs } from "./queues/recurring-challenges.queue";
import { referralBonusQueue } from "./queues/referral-bonus.queue";
import { recurringChallengesQueue } from "./queues/recurring-challenges.queue";
import { challengeReminderQueue } from "./queues/challenge-reminder.queue";
import { ensureSessionTimeoutSweepJob, sessionTimeoutQueue } from "./queues/session-timeout.queue";
import {
  createDlqWorkers,
  payoutDlqQueue,
  referralBonusDlqQueue,
  leagueDlqQueue,
  recurringChallengesDlqQueue,
} from "./queues/dlq";
import { ensureBatchPayoutRepeatableJob } from "./queues/payout.queue";
import { drainSharedAgent } from "@brandblitz/stellar";
import { logger } from "./lib/logger";

async function startWorker(): Promise<void> {
  await connectDb();
  await connectRedis();

  const payoutWorker = createPayoutWorker();
  const archiveWorker = createArchiveWorker();
  const leagueWorker = createLeagueWorker();
  const gdprErasureWorker = createGdprErasureWorker();
  const referralBonusWorker = createReferralBonusWorker();
  const sessionTimeoutWorker = createSessionTimeoutWorker();
  const recurringChallengesWorker = createRecurringChallengesWorker();
  const challengeReminderWorker = createChallengeReminderWorker();
  const dlqWorkers = createDlqWorkers();
  await scheduleArchiveJob();
  await ensureLeagueRepeatableJobs();
  await ensureSessionTimeoutSweepJob();
  await ensureRecurringChallengesRepeatableJobs();
  await ensureBatchPayoutRepeatableJob();
  const evictionMonitor = startRedisEvictionMonitor();
  logger.info(
    "BullMQ worker started — processing payout + archive + league + gdpr-erasure + referral-bonus + session-timeout + recurring-challenges + challenge-reminders jobs + dead-letter queues"
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`${signal} received — closing worker`);

    const workers = [
      payoutWorker,
      archiveWorker,
      leagueWorker,
      gdprErasureWorker,
      referralBonusWorker,
      sessionTimeoutWorker,
      recurringChallengesWorker,
      challengeReminderWorker,
      ...dlqWorkers,
    ];

    const forceExit = setTimeout(() => {
      logger.error("Worker shutdown timed out, forcing worker close");
      void Promise.allSettled(workers.map((w) => w.close(true))).finally(() => {
        process.exit(1);
      });
    }, 60_000);
    forceExit.unref();

    try {
      clearInterval(evictionMonitor);
      const closeResults = await Promise.allSettled(workers.map((w) => w.close()));
      const failed = closeResults.filter((r) => r.status === "rejected");
      if (failed.length > 0) {
        logger.warn("Some workers did not close cleanly before timeout", {
          failedCount: failed.length,
        });
      }

      await Promise.allSettled([
        referralBonusQueue.close(),
        sessionTimeoutQueue.close(),
        recurringChallengesQueue.close(),
        challengeReminderQueue.close(),
        payoutDlqQueue.close(),
        referralBonusDlqQueue.close(),
        leagueDlqQueue.close(),
        recurringChallengesDlqQueue.close(),
      ]);
      await closeDb();
      await redis.disconnect();
      drainSharedAgent();
      logger.info("Worker shutdown complete", {
        drainedWorkers: closeResults.length - failed.length,
        totalWorkers: closeResults.length,
      });
      clearTimeout(forceExit);
      process.exit(0);
    } catch (err) {
      logger.error("Error during worker shutdown", { err });
      clearTimeout(forceExit);
      process.exit(1);
    }
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

startWorker().catch((err) => {
  logger.error("Worker failed to start", { err });
  process.exit(1);
});
