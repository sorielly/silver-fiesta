import { Router } from 'express';
import { AuthRequest } from '../middleware/auth';
import { getProvider } from '../services/provider-adapter';
import { query } from '../database/db';

export const providerRouter = Router();

/**
 * GET /v1/provider/status
 *
 * Returns provider status including:
 * - Last sync time
 * - Next sync time
 * - Number of games with unknown start times
 * - Any errors
 */
providerRouter.get('/status', async (req: AuthRequest, res, next) => {
  try {
    const provider = getProvider();
    const status = await provider.getStatus();

    // Get games with unknown start times from DB
    const unknownGamesResult = await query(
      `SELECT COUNT(*) as count
       FROM games
       WHERE game_start_known = false
       AND DATE(game_start_utc) >= CURRENT_DATE
       AND DATE(game_start_utc) <= CURRENT_DATE + INTERVAL '7 days'`
    );

    const unknownGamesCount = parseInt(unknownGamesResult.rows[0]?.count || '0');

    // Get last sync times
    const lastSyncResult = await query(
      `SELECT sync_type, last_sync_utc, records_synced
       FROM provider_sync_log
       ORDER BY last_sync_utc DESC
       LIMIT 5`
    );

    res.json({
      provider_status: status,
      games_with_unknown_start: unknownGamesCount,
      recent_syncs: lastSyncResult.rows
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /v1/provider/games
 *
 * Returns upcoming games from the database
 */
providerRouter.get('/games', async (req: AuthRequest, res, next) => {
  try {
    const { start_date, end_date, team } = req.query;

    let queryStr = `
      SELECT game_id, home_team, away_team, game_start_utc, game_start_known, status
      FROM games
      WHERE 1=1
    `;
    const params: any[] = [];
    let paramCount = 1;

    if (start_date) {
      queryStr += ` AND DATE(game_start_utc) >= $${paramCount}`;
      params.push(start_date);
      paramCount++;
    }

    if (end_date) {
      queryStr += ` AND DATE(game_start_utc) <= $${paramCount}`;
      params.push(end_date);
      paramCount++;
    }

    if (team) {
      queryStr += ` AND (home_team = $${paramCount} OR away_team = $${paramCount})`;
      params.push(team);
      paramCount++;
    }

    queryStr += ` ORDER BY game_start_utc ASC LIMIT 100`;

    const result = await query(queryStr, params);

    res.json({
      games: result.rows
    });
  } catch (error) {
    next(error);
  }
});
