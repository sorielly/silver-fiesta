import { Queue, Worker, QueueScheduler } from 'bullmq';
import { redisClient } from '../database/db';

// Create queue for background jobs
export const jobQueue = new Queue('fantasy-jobs', {
  connection: redisClient
});

// Create scheduler for recurring jobs
export const jobScheduler = new QueueScheduler('fantasy-jobs', {
  connection: redisClient
});

// Job types
export enum JobType {
  WAIVER_PROCESSING = 'J_WAIVER_PROCESSING_RUN',
  TRADE_AUTO_APPROVE = 'J_TRADE_AUTO_APPROVE',
  SCORING_CALCULATE = 'J_SCORING_CALCULATE',
  PROVIDER_SYNC = 'J_PROVIDER_SYNC'
}

// Helper to add recurring jobs
export async function scheduleRecurringJobs() {
  // Waiver processing - runs daily at 3am in each league's timezone
  // Note: We'll trigger this per-league rather than globally
  await jobQueue.add(
    JobType.WAIVER_PROCESSING,
    {},
    {
      repeat: {
        pattern: '0 3 * * *' // Every day at 3am
      }
    }
  );

  // Trade auto-approve - runs every hour
  await jobQueue.add(
    JobType.TRADE_AUTO_APPROVE,
    {},
    {
      repeat: {
        pattern: '0 * * * *' // Every hour
      }
    }
  );

  // Provider sync - runs every 15 minutes
  await jobQueue.add(
    JobType.PROVIDER_SYNC,
    {},
    {
      repeat: {
        pattern: '*/15 * * * *' // Every 15 minutes
      }
    }
  );

  // Scoring calculation - runs daily at 4am
  await jobQueue.add(
    JobType.SCORING_CALCULATE,
    {},
    {
      repeat: {
        pattern: '0 4 * * *' // Every day at 4am
      }
    }
  );

  console.log('Recurring jobs scheduled');
}
