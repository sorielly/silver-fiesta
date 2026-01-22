import { Worker, Job } from 'bullmq';
import { query, transaction } from '../database/db';
import { nanoid } from 'nanoid';
import { redisClient } from '../database/db';
import { JobType } from './queue';

/**
 * J_SCORING_CALCULATE
 *
 * Runs daily at 4am to calculate scoring for all active matchups.
 *
 * Algorithm:
 * 1. Find all matchups that are in progress or need finalization
 * 2. For each matchup:
 *    - Get each team's daily lineups
 *    - Calculate category totals (G, A, PTS, SOG, HIT, BLK, etc.)
 *    - Update matchup_daily_scores
 *    - Determine winner for completed matchups
 *    - Finalize if matchup period has ended
 */
export async function calculateScoring() {
  console.log('[J_SCORING_CALCULATE] Starting scoring calculation');

  // Get all active or pending matchups
  const matchupsResult = await query(
    `SELECT matchup_id, league_id, team_a_id, team_b_id, week_start_date_local, week_end_date_local, is_finalized
     FROM matchups
     WHERE week_end_date_local >= CURRENT_DATE - INTERVAL '1 day'
     AND is_finalized = false`
  );

  console.log(`[J_SCORING_CALCULATE] Found ${matchupsResult.rows.length} matchups to score`);

  for (const matchup of matchupsResult.rows) {
    try {
      await calculateMatchupScoring(matchup);
    } catch (error) {
      console.error(`[J_SCORING_CALCULATE] Error calculating matchup ${matchup.matchup_id}:`, error);
    }
  }

  console.log('[J_SCORING_CALCULATE] Scoring calculation complete');
}

interface Matchup {
  matchup_id: string;
  league_id: string;
  team_a_id: string;
  team_b_id: string;
  week_start_date_local: string;
  week_end_date_local: string;
  is_finalized: boolean;
}

async function calculateMatchupScoring(matchup: Matchup) {
  const { matchup_id, league_id, team_a_id, team_b_id, week_start_date_local, week_end_date_local } = matchup;

  console.log(`[J_SCORING_CALCULATE] Calculating scores for matchup ${matchup_id}`);

  // Get league settings for scoring categories
  const leagueResult = await query(
    `SELECT l.current_settings_version_id, s.settings
     FROM leagues l
     JOIN league_settings_versions s ON s.version_id = l.current_settings_version_id
     WHERE l.league_id = $1`,
    [league_id]
  );

  const settings = leagueResult.rows[0]?.settings || {};
  const scoringCategories = settings.scoring_categories || ['G', 'A', 'PTS', 'SOG', 'HIT', 'BLK'];

  // Calculate scores for each date in the matchup period
  const startDate = new Date(week_start_date_local);
  const endDate = new Date(week_end_date_local);

  for (let d = new Date(startDate); d <= endDate; d.setDate(d.getDate() + 1)) {
    const dateStr = d.toISOString().split('T')[0];
    await calculateDailyScores(matchup_id, league_id, team_a_id, team_b_id, dateStr, scoringCategories);
  }

  // Check if matchup should be finalized
  const today = new Date().toISOString().split('T')[0];
  if (week_end_date_local < today) {
    await finalizeMatchup(matchup_id, league_id, team_a_id, team_b_id, scoringCategories);
  }
}

async function calculateDailyScores(
  matchup_id: string,
  league_id: string,
  team_a_id: string,
  team_b_id: string,
  date: string,
  categories: string[]
) {
  // For each team, get their lineup for this date
  for (const team_id of [team_a_id, team_b_id]) {
    const lineupResult = await query(
      'SELECT entries FROM lineups WHERE league_id = $1 AND team_id = $2 AND date_local = $3',
      [league_id, team_id, date]
    );

    if (lineupResult.rows.length === 0) {
      continue; // No lineup set for this date
    }

    const entries = lineupResult.rows[0].entries;
    const playerIds = entries.filter((e: any) => e.player_id).map((e: any) => e.player_id);

    if (playerIds.length === 0) {
      continue;
    }

    // Calculate totals for each category
    // NOTE: In a real implementation, this would query player_game_stats table
    // For now, we'll use mock values
    for (const category of categories) {
      const mockValue = Math.floor(Math.random() * 10); // Mock stat value

      // Upsert daily score
      await query(
        `INSERT INTO matchup_daily_scores (score_id, matchup_id, team_id, date_local, category, value)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (matchup_id, team_id, date_local, category)
         DO UPDATE SET value = $6, updated_at_utc = NOW()`,
        [
          `score_${nanoid()}`,
          matchup_id,
          team_id,
          date,
          category,
          mockValue
        ]
      );
    }
  }
}

async function finalizeMatchup(
  matchup_id: string,
  league_id: string,
  team_a_id: string,
  team_b_id: string,
  categories: string[]
) {
  console.log(`[J_SCORING_CALCULATE] Finalizing matchup ${matchup_id}`);

  // Calculate total scores for each category
  const teamATotals: Record<string, number> = {};
  const teamBTotals: Record<string, number> = {};

  for (const category of categories) {
    const teamAResult = await query(
      `SELECT SUM(value) as total FROM matchup_daily_scores
       WHERE matchup_id = $1 AND team_id = $2 AND category = $3`,
      [matchup_id, team_a_id, category]
    );

    const teamBResult = await query(
      `SELECT SUM(value) as total FROM matchup_daily_scores
       WHERE matchup_id = $1 AND team_id = $2 AND category = $3`,
      [matchup_id, team_b_id, category]
    );

    teamATotals[category] = parseFloat(teamAResult.rows[0]?.total || '0');
    teamBTotals[category] = parseFloat(teamBResult.rows[0]?.total || '0');
  }

  // Determine winner (head-to-head categories)
  let teamAWins = 0;
  let teamBWins = 0;
  let ties = 0;

  for (const category of categories) {
    if (teamATotals[category] > teamBTotals[category]) {
      teamAWins++;
    } else if (teamBTotals[category] > teamATotals[category]) {
      teamBWins++;
    } else {
      ties++;
    }
  }

  // Determine overall winner
  let winner_team_id: string | null = null;
  if (teamAWins > teamBWins) {
    winner_team_id = team_a_id;
  } else if (teamBWins > teamAWins) {
    winner_team_id = team_b_id;
  }
  // else tie

  // Update matchup
  await query(
    `UPDATE matchups
     SET team_a_score = $1,
         team_b_score = $2,
         winner_team_id = $3,
         is_finalized = true,
         finalized_at_utc = NOW(),
         updated_at_utc = NOW()
     WHERE matchup_id = $4`,
    [teamAWins, teamBWins, winner_team_id, matchup_id]
  );

  // Create audit event
  await query(
    `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      `event_${nanoid()}`,
      league_id,
      'MATCHUP_FINALIZED',
      null, // System action
      'Matchup finalized',
      JSON.stringify({ matchup_id, winner_team_id, team_a_wins: teamAWins, team_b_wins: teamBWins })
    ]
  );

  console.log(`[J_SCORING_CALCULATE] Matchup ${matchup_id} finalized. Winner: ${winner_team_id || 'TIE'}`);
}

// Create worker
export const scoringCalculateWorker = new Worker(
  'fantasy-jobs',
  async (job: Job) => {
    if (job.name === JobType.SCORING_CALCULATE) {
      await calculateScoring();
    }
  },
  {
    connection: redisClient
  }
);

scoringCalculateWorker.on('completed', (job) => {
  console.log(`Job ${job.id} completed`);
});

scoringCalculateWorker.on('failed', (job, err) => {
  console.error(`Job ${job?.id} failed:`, err);
});
