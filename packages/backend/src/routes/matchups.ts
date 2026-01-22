import { Router } from 'express';
import { query } from '../database/db';
import { AuthRequest } from '../middleware/auth';
import { notFound, badRequest } from '../middleware/error-handler';

export const matchupsRouter = Router();

/**
 * GET /v1/leagues/:league_id/matchups/current
 *
 * Returns the current matchup for the authenticated user's team
 */
matchupsRouter.get('/current', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const userId = req.userId!;

    // Get user's team
    const teamResult = await query(
      'SELECT team_id FROM teams WHERE league_id = $1 AND owner_user_id = $2',
      [league_id, userId]
    );

    if (teamResult.rows.length === 0) {
      throw badRequest('You do not have a team in this league');
    }

    const team_id = teamResult.rows[0].team_id;

    // Get current matchup
    const matchupResult = await query(
      `SELECT m.*,
              ta.name as team_a_name, tb.name as team_b_name,
              ta.owner_user_id as team_a_owner_id, tb.owner_user_id as team_b_owner_id
       FROM matchups m
       JOIN teams ta ON ta.team_id = m.team_a_id
       JOIN teams tb ON tb.team_id = m.team_b_id
       WHERE m.league_id = $1
       AND (m.team_a_id = $2 OR m.team_b_id = $2)
       AND m.week_start_date_local <= CURRENT_DATE
       AND m.week_end_date_local >= CURRENT_DATE
       LIMIT 1`,
      [league_id, team_id]
    );

    if (matchupResult.rows.length === 0) {
      return res.json({ matchup: null });
    }

    res.json({ matchup: matchupResult.rows[0] });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /v1/leagues/:league_id/matchups/schedule
 *
 * Returns the full matchup schedule for the league
 */
matchupsRouter.get('/schedule', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { week } = req.query;

    let queryStr = `
      SELECT m.*,
             ta.name as team_a_name, tb.name as team_b_name,
             ta.owner_user_id as team_a_owner_id, tb.owner_user_id as team_b_owner_id
      FROM matchups m
      JOIN teams ta ON ta.team_id = m.team_a_id
      JOIN teams tb ON tb.team_id = m.team_b_id
      WHERE m.league_id = $1
    `;
    const params: any[] = [league_id];

    if (week) {
      queryStr += ` AND m.week_number = $2`;
      params.push(parseInt(week as string));
    }

    queryStr += ` ORDER BY m.week_number ASC, m.matchup_id ASC`;

    const result = await query(queryStr, params);

    res.json({
      matchups: result.rows
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /v1/leagues/:league_id/matchups/:matchup_id
 *
 * Returns detailed matchup info including daily scores
 */
matchupsRouter.get('/:matchup_id', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, matchup_id } = req.params;

    // Get matchup
    const matchupResult = await query(
      `SELECT m.*,
              ta.name as team_a_name, tb.name as team_b_name,
              ta.owner_user_id as team_a_owner_id, tb.owner_user_id as team_b_owner_id
       FROM matchups m
       JOIN teams ta ON ta.team_id = m.team_a_id
       JOIN teams tb ON tb.team_id = m.team_b_id
       WHERE m.matchup_id = $1 AND m.league_id = $2`,
      [matchup_id, league_id]
    );

    if (matchupResult.rows.length === 0) {
      throw notFound('Matchup not found');
    }

    const matchup = matchupResult.rows[0];

    // Get daily scores
    const scoresResult = await query(
      `SELECT date_local, team_id, category, value
       FROM matchup_daily_scores
       WHERE matchup_id = $1
       ORDER BY date_local ASC, category ASC`,
      [matchup_id]
    );

    res.json({
      matchup,
      daily_scores: scoresResult.rows
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /v1/leagues/:league_id/standings
 *
 * Returns league standings (wins, losses, ties, points)
 */
matchupsRouter.get('/../standings', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;

    const standingsResult = await query(
      `SELECT t.team_id, t.name, t.owner_user_id,
              COUNT(CASE WHEN m.winner_team_id = t.team_id THEN 1 END) as wins,
              COUNT(CASE WHEN m.winner_team_id IS NULL AND (m.team_a_id = t.team_id OR m.team_b_id = t.team_id) THEN 1 END) as ties,
              COUNT(CASE WHEN m.winner_team_id IS NOT NULL AND m.winner_team_id != t.team_id AND (m.team_a_id = t.team_id OR m.team_b_id = t.team_id) THEN 1 END) as losses,
              COUNT(CASE WHEN m.winner_team_id = t.team_id THEN 1 END) * 2 +
              COUNT(CASE WHEN m.winner_team_id IS NULL AND (m.team_a_id = t.team_id OR m.team_b_id = t.team_id) THEN 1 END) as points
       FROM teams t
       LEFT JOIN matchups m ON (m.team_a_id = t.team_id OR m.team_b_id = t.team_id) AND m.league_id = t.league_id AND m.is_finalized = true
       WHERE t.league_id = $1
       GROUP BY t.team_id, t.name, t.owner_user_id
       ORDER BY points DESC, wins DESC, t.name ASC`,
      [league_id]
    );

    res.json({
      standings: standingsResult.rows
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /v1/leagues/:league_id/matchups/:matchup_id/lineups/:date
 *
 * Returns both teams' lineups for a specific date in the matchup
 */
matchupsRouter.get('/:matchup_id/lineups/:date', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, matchup_id, date } = req.params;

    // Get matchup teams
    const matchupResult = await query(
      'SELECT team_a_id, team_b_id FROM matchups WHERE matchup_id = $1 AND league_id = $2',
      [matchup_id, league_id]
    );

    if (matchupResult.rows.length === 0) {
      throw notFound('Matchup not found');
    }

    const { team_a_id, team_b_id } = matchupResult.rows[0];

    // Get lineups for both teams
    const lineupAResult = await query(
      'SELECT * FROM lineups WHERE league_id = $1 AND team_id = $2 AND date_local = $3',
      [league_id, team_a_id, date]
    );

    const lineupBResult = await query(
      'SELECT * FROM lineups WHERE league_id = $1 AND team_id = $2 AND date_local = $3',
      [league_id, team_b_id, date]
    );

    res.json({
      date,
      team_a_lineup: lineupAResult.rows[0] || null,
      team_b_lineup: lineupBResult.rows[0] || null
    });
  } catch (error) {
    next(error);
  }
});
