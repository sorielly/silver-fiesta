import { Worker, Job } from 'bullmq';
import { query, transaction } from '../database/db';
import { nanoid } from 'nanoid';
import { redisClient } from '../database/db';
import { getProvider } from '../services/provider-adapter';
import { JobType } from './queue';

/**
 * J_PROVIDER_SYNC
 *
 * Runs every 15 minutes to sync NHL data from the provider.
 *
 * Syncs:
 * - Game schedules (next 7 days)
 * - Player eligibility changes
 * - Player status/injury updates
 */
export async function syncProviderData() {
  console.log('[J_PROVIDER_SYNC] Starting provider sync');

  const provider = getProvider();

  try {
    // 1. Sync games for next 7 days
    const today = new Date().toISOString().split('T')[0];
    const endDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

    const games = await provider.fetchGames(today, endDate);
    console.log(`[J_PROVIDER_SYNC] Fetched ${games.length} games`);

    for (const game of games) {
      await query(
        `INSERT INTO games (game_id, home_team, away_team, game_start_utc, game_start_known, status)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (game_id)
         DO UPDATE SET
           game_start_utc = $3,
           game_start_known = $5,
           status = $6,
           updated_at_utc = NOW()`,
        [game.game_id, game.home_team, game.away_team, game.game_start_utc, game.game_start_known, game.status]
      );
    }

    // 2. Sync player eligibility changes
    const lastSyncResult = await query(
      `SELECT last_sync_utc FROM provider_sync_log
       WHERE sync_type = 'ELIGIBILITY'
       ORDER BY last_sync_utc DESC
       LIMIT 1`
    );

    const lastSync = lastSyncResult.rows[0]?.last_sync_utc || new Date(0).toISOString();
    const eligibilityUpdates = await provider.fetchPlayerEligibility(lastSync);
    console.log(`[J_PROVIDER_SYNC] Fetched ${eligibilityUpdates.length} eligibility updates`);

    for (const update of eligibilityUpdates) {
      // End previous eligibility version
      await query(
        `UPDATE player_eligibility_versions
         SET effective_end_utc = $1
         WHERE player_id = $2
         AND effective_end_utc IS NULL`,
        [update.effective_start_utc, update.player_id]
      );

      // Insert new eligibility version
      await query(
        `INSERT INTO player_eligibility_versions (version_id, player_id, positions, source, effective_start_utc)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          `elig_${nanoid()}`,
          update.player_id,
          update.positions,
          update.source,
          update.effective_start_utc
        ]
      );
    }

    // 3. Sync player statuses
    const statusUpdates = await provider.fetchPlayerStatuses(lastSync);
    console.log(`[J_PROVIDER_SYNC] Fetched ${statusUpdates.length} status updates`);

    for (const update of statusUpdates) {
      // End previous status
      await query(
        `UPDATE player_statuses
         SET effective_end_utc = $1
         WHERE player_id = $2
         AND effective_end_utc IS NULL`,
        [update.effective_start_utc, update.player_id]
      );

      // Insert new status
      await query(
        `INSERT INTO player_statuses (status_id, player_id, status, source, effective_start_utc)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          `status_${nanoid()}`,
          update.player_id,
          update.status,
          update.source,
          update.effective_start_utc
        ]
      );
    }

    // 4. Log sync
    await query(
      `INSERT INTO provider_sync_log (sync_id, sync_type, last_sync_utc, records_synced)
       VALUES ($1, $2, $3, $4)`,
      [
        `sync_${nanoid()}`,
        'FULL',
        new Date().toISOString(),
        games.length + eligibilityUpdates.length + statusUpdates.length
      ]
    );

    console.log('[J_PROVIDER_SYNC] Provider sync complete');
  } catch (error) {
    console.error('[J_PROVIDER_SYNC] Error syncing provider data:', error);
    throw error;
  }
}

// Create worker
export const providerSyncWorker = new Worker(
  'fantasy-jobs',
  async (job: Job) => {
    if (job.name === JobType.PROVIDER_SYNC) {
      await syncProviderData();
    }
  },
  {
    connection: redisClient
  }
);

providerSyncWorker.on('completed', (job) => {
  console.log(`Job ${job.id} completed`);
});

providerSyncWorker.on('failed', (job, err) => {
  console.error(`Job ${job?.id} failed:`, err);
});
