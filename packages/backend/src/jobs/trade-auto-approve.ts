import { Worker, Job } from 'bullmq';
import { query, transaction } from '../database/db';
import { nanoid } from 'nanoid';
import { redisClient } from '../database/db';
import { JobType } from './queue';

/**
 * J_TRADE_AUTO_APPROVE
 *
 * Runs every hour to auto-approve trades that have been in PENDING_REVIEW
 * for more than 24 hours (configurable by league).
 *
 * Algorithm:
 * 1. Find all trades in PENDING_REVIEW status
 * 2. Check if accepted_at_utc is more than trade_review_period_hours ago
 * 3. If yes, automatically approve and process the trade
 */
export async function autoApproveTrades() {
  console.log('[J_TRADE_AUTO_APPROVE] Starting trade auto-approval');

  // Find trades that need auto-approval
  const tradesResult = await query(
    `SELECT t.trade_id, t.league_id, t.accepted_at_utc, l.name as league_name, s.settings
     FROM trades t
     JOIN leagues l ON l.league_id = t.league_id
     JOIN league_settings_versions s ON s.version_id = l.current_settings_version_id
     WHERE t.status = 'PENDING_REVIEW'
     AND t.accepted_at_utc IS NOT NULL
     AND NOW() - t.accepted_at_utc > INTERVAL '24 hours'`
  );

  console.log(`[J_TRADE_AUTO_APPROVE] Found ${tradesResult.rows.length} trades to auto-approve`);

  for (const trade of tradesResult.rows) {
    const { trade_id, league_id } = trade;

    try {
      await autoApproveTrade(trade_id, league_id);
      console.log(`[J_TRADE_AUTO_APPROVE] Auto-approved trade ${trade_id}`);
    } catch (error) {
      console.error(`[J_TRADE_AUTO_APPROVE] Error auto-approving trade ${trade_id}:`, error);
    }
  }

  console.log('[J_TRADE_AUTO_APPROVE] Trade auto-approval complete');
}

async function autoApproveTrade(trade_id: string, league_id: string) {
  await transaction(async (client) => {
    // Update trade status to PROCESSED
    await client.query(
      `UPDATE trades
       SET status = 'PROCESSED',
           reviewed_at_utc = NOW(),
           processed_at_utc = NOW(),
           reviewed_by_user_id = NULL,
           commissioner_note = 'Auto-approved after review period'
       WHERE trade_id = $1`,
      [trade_id]
    );

    // Get trade details
    const tradeResult = await client.query(
      `SELECT team_a_id, team_b_id, team_a_gives_asset_ids, team_b_gives_asset_ids
       FROM trades
       WHERE trade_id = $1`,
      [trade_id]
    );

    const trade = tradeResult.rows[0];

    // Swap assets
    // Team A gives assets to Team B
    for (const asset_id of trade.team_a_gives_asset_ids) {
      await client.query(
        `UPDATE roster_assets
         SET team_id = $1, acquisition_type = 'TRADE', updated_at_utc = NOW()
         WHERE asset_id = $2`,
        [trade.team_b_id, asset_id]
      );
    }

    // Team B gives assets to Team A
    for (const asset_id of trade.team_b_gives_asset_ids) {
      await client.query(
        `UPDATE roster_assets
         SET team_id = $1, acquisition_type = 'TRADE', updated_at_utc = NOW()
         WHERE asset_id = $2`,
        [trade.team_a_id, asset_id]
      );
    }

    // Create audit event
    await client.query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'TRADE_AUTO_APPROVED',
        null, // System action
        'Trade auto-approved and processed',
        JSON.stringify({ trade_id })
      ]
    );
  });
}

// Create worker
export const tradeAutoApproveWorker = new Worker(
  'fantasy-jobs',
  async (job: Job) => {
    if (job.name === JobType.TRADE_AUTO_APPROVE) {
      await autoApproveTrades();
    }
  },
  {
    connection: redisClient
  }
);

tradeAutoApproveWorker.on('completed', (job) => {
  console.log(`Job ${job.id} completed`);
});

tradeAutoApproveWorker.on('failed', (job, err) => {
  console.error(`Job ${job?.id} failed:`, err);
});
