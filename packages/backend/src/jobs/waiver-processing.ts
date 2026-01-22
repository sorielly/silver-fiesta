import { Worker, Job } from 'bullmq';
import { query, transaction } from '../database/db';
import { nanoid } from 'nanoid';
import { lockEnforcer } from '../services/lock-enforcer';
import { redisClient } from '../database/db';
import { JobType } from './queue';

interface WaiverClaim {
  claim_id: string;
  league_id: string;
  team_id: string;
  player_id: string;
  target_pool: string;
  drop_player_id: string | null;
  priority_at_claim_time: number;
}

/**
 * J_WAIVER_PROCESSING_RUN
 *
 * Runs daily at 3am (league timezone) to process all pending waiver claims.
 *
 * Algorithm:
 * 1. Get all leagues
 * 2. For each league, get pending claims sorted by priority
 * 3. Process claims in priority order
 * 4. Award claim if player available and roster legal
 * 5. Update waiver priority (rolling)
 */
export async function processWaivers() {
  console.log('[J_WAIVER_PROCESSING_RUN] Starting waiver processing');

  // Get all leagues
  const leaguesResult = await query('SELECT league_id, timezone_iana FROM leagues');

  for (const league of leaguesResult.rows) {
    const { league_id, timezone_iana } = league;

    console.log(`[J_WAIVER_PROCESSING_RUN] Processing league ${league_id}`);

    // Get all pending claims for this league, sorted by priority
    const claimsResult = await query(
      `SELECT claim_id, league_id, team_id, player_id, target_pool, drop_player_id, priority_at_claim_time
       FROM waiver_claims
       WHERE league_id = $1 AND status = 'PENDING'
       ORDER BY priority_at_claim_time ASC, created_at_utc ASC`,
      [league_id]
    );

    const claims: WaiverClaim[] = claimsResult.rows;

    console.log(`[J_WAIVER_PROCESSING_RUN] Found ${claims.length} pending claims`);

    // Process each claim
    for (const claim of claims) {
      try {
        await processClaim(claim, timezone_iana);
      } catch (error) {
        console.error(`[J_WAIVER_PROCESSING_RUN] Error processing claim ${claim.claim_id}:`, error);
        // Mark claim as failed
        await query(
          `UPDATE waiver_claims SET status = 'FAILED', processed_at_utc = NOW() WHERE claim_id = $1`,
          [claim.claim_id]
        );
      }
    }

    // Update rolling waiver priority
    await updateWaiverPriority(league_id);
  }

  console.log('[J_WAIVER_PROCESSING_RUN] Waiver processing complete');
}

async function processClaim(claim: WaiverClaim, timezone_iana: string) {
  const { claim_id, league_id, team_id, player_id, target_pool, drop_player_id } = claim;

  // Check if player is still available
  const ownershipCheck = await query(
    'SELECT asset_id FROM roster_assets WHERE league_id = $1 AND player_id = $2',
    [league_id, player_id]
  );

  if (ownershipCheck.rows.length > 0) {
    // Player is not available
    console.log(`[J_WAIVER_PROCESSING_RUN] Claim ${claim_id} rejected - player not available`);
    await query(
      `UPDATE waiver_claims SET status = 'REJECTED', processed_at_utc = NOW() WHERE claim_id = $1`,
      [claim_id]
    );
    return;
  }

  // If conditional claim with drop player, verify ownership
  if (drop_player_id) {
    const dropAssetResult = await query(
      'SELECT asset_id FROM roster_assets WHERE league_id = $1 AND team_id = $2 AND player_id = $3',
      [league_id, team_id, drop_player_id]
    );

    if (dropAssetResult.rows.length === 0) {
      // Drop player not owned
      console.log(`[J_WAIVER_PROCESSING_RUN] Claim ${claim_id} rejected - drop player not owned`);
      await query(
        `UPDATE waiver_claims SET status = 'REJECTED', processed_at_utc = NOW() WHERE claim_id = $1`,
        [claim_id]
      );
      return;
    }
  }

  // Process the claim in a transaction
  await transaction(async (client) => {
    // Drop player if specified
    if (drop_player_id) {
      await client.query(
        'DELETE FROM roster_assets WHERE league_id = $1 AND team_id = $2 AND player_id = $3',
        [league_id, team_id, drop_player_id]
      );
    }

    // Calculate transaction effect
    const effectInfo = await lockEnforcer.calculateTransactionEffect(player_id, timezone_iana);

    // Add player to roster
    await client.query(
      `INSERT INTO roster_assets (asset_id, league_id, team_id, player_id, pool, acquisition_type, eligible_from_date_local)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        `asset_${nanoid()}`,
        league_id,
        team_id,
        player_id,
        target_pool,
        'WAIVER_CLAIM',
        effectInfo.effective_date_local
      ]
    );

    // Mark claim as awarded
    await client.query(
      `UPDATE waiver_claims SET status = 'AWARDED', processed_at_utc = NOW() WHERE claim_id = $1`,
      [claim_id]
    );

    // Create audit event
    await client.query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'WAIVER_CLAIM_AWARDED',
        null, // System action
        'Waiver claim awarded',
        JSON.stringify({ team_id, player_id, claim_id, drop_player_id })
      ]
    );
  });

  console.log(`[J_WAIVER_PROCESSING_RUN] Claim ${claim_id} awarded`);
}

async function updateWaiverPriority(league_id: string) {
  // Rolling waiver priority: teams that were awarded claims move to the back
  const awardedClaims = await query(
    `SELECT DISTINCT team_id FROM waiver_claims
     WHERE league_id = $1 AND status = 'AWARDED' AND processed_at_utc::date = CURRENT_DATE`,
    [league_id]
  );

  const awardedTeamIds = awardedClaims.rows.map(r => r.team_id);

  if (awardedTeamIds.length === 0) {
    return; // No changes needed
  }

  // Get all teams in priority order
  const teamsResult = await query(
    'SELECT team_id, waiver_priority FROM teams WHERE league_id = $1 ORDER BY waiver_priority ASC',
    [league_id]
  );

  const teams = teamsResult.rows;

  // Separate teams that got awards from those that didn't
  const awardedTeams = teams.filter(t => awardedTeamIds.includes(t.team_id));
  const otherTeams = teams.filter(t => !awardedTeamIds.includes(t.team_id));

  // Rebuild priority: other teams first, then awarded teams
  const newOrder = [...otherTeams, ...awardedTeams];

  // Update priorities
  for (let i = 0; i < newOrder.length; i++) {
    await query(
      'UPDATE teams SET waiver_priority = $1 WHERE team_id = $2',
      [i + 1, newOrder[i].team_id]
    );
  }

  console.log(`[J_WAIVER_PROCESSING_RUN] Updated waiver priorities for league ${league_id}`);
}

// Create worker
export const waiverProcessingWorker = new Worker(
  'fantasy-jobs',
  async (job: Job) => {
    if (job.name === JobType.WAIVER_PROCESSING) {
      await processWaivers();
    }
  },
  {
    connection: redisClient
  }
);

waiverProcessingWorker.on('completed', (job) => {
  console.log(`Job ${job.id} completed`);
});

waiverProcessingWorker.on('failed', (job, err) => {
  console.error(`Job ${job?.id} failed:`, err);
});
