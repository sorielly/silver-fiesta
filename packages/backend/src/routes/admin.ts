import { Router } from 'express';
import { nanoid } from 'nanoid';
import { query } from '../database/db';
import { AuthRequest } from '../middleware/auth';
import { badRequest, notFound, forbidden } from '../middleware/error-handler';

export const adminRouter = Router();

/**
 * GET /v1/leagues/:league_id/settings - Get current settings
 */
adminRouter.get('/settings', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;

    const result = await query(
      `SELECT l.current_settings_version_id, s.settings, s.created_at_utc, s.applied
       FROM leagues l
       JOIN league_settings_versions s ON s.version_id = l.current_settings_version_id
       WHERE l.league_id = $1`,
      [league_id]
    );

    if (result.rows.length === 0) {
      throw notFound('League not found');
    }

    res.json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});

/**
 * GET /v1/leagues/:league_id/settings/history - Get settings history
 */
adminRouter.get('/settings/history', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;

    const result = await query(
      `SELECT version_id, settings, created_by_user_id, created_at_utc, applied
       FROM league_settings_versions
       WHERE league_id = $1
       ORDER BY created_at_utc DESC`,
      [league_id]
    );

    res.json({
      versions: result.rows
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /v1/leagues/:league_id/settings - Create new settings version
 *
 * Commissioner only. Creates a new settings version.
 */
adminRouter.post('/settings', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { settings, apply_immediately } = req.body;
    const userId = req.userId!;

    // Verify user is commissioner
    const leagueResult = await query(
      'SELECT commissioner_user_id FROM leagues WHERE league_id = $1',
      [league_id]
    );

    if (leagueResult.rows.length === 0) {
      throw notFound('League not found');
    }

    if (leagueResult.rows[0].commissioner_user_id !== userId) {
      throw forbidden('Only commissioner can modify settings');
    }

    // Create new version
    const version_id = `settings_${nanoid()}`;

    await query(
      `INSERT INTO league_settings_versions (version_id, league_id, settings, created_by_user_id, applied)
       VALUES ($1, $2, $3, $4, $5)`,
      [version_id, league_id, JSON.stringify(settings), userId, apply_immediately]
    );

    // If apply immediately, update league
    if (apply_immediately) {
      await query(
        `UPDATE leagues SET current_settings_version_id = $1, updated_at_utc = NOW() WHERE league_id = $2`,
        [version_id, league_id]
      );
    }

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'SETTINGS_UPDATED',
        userId,
        'League settings updated',
        JSON.stringify({ version_id, applied: apply_immediately })
      ]
    );

    res.status(201).json({
      version_id,
      applied: apply_immediately
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /v1/leagues/:league_id/events - Get league event log
 */
adminRouter.get('/events', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { limit = 100, offset = 0, event_type } = req.query;

    let queryStr = `
      SELECT e.*, u.email as actor_email
      FROM league_events e
      LEFT JOIN users u ON u.user_id = e.actor_user_id
      WHERE e.league_id = $1
    `;
    const params: any[] = [league_id];
    let paramCount = 2;

    if (event_type) {
      queryStr += ` AND e.event_type = $${paramCount}`;
      params.push(event_type);
      paramCount++;
    }

    queryStr += ` ORDER BY e.created_at_utc DESC LIMIT $${paramCount} OFFSET $${paramCount + 1}`;
    params.push(parseInt(limit as string), parseInt(offset as string));

    const result = await query(queryStr, params);

    res.json({
      events: result.rows,
      limit: parseInt(limit as string),
      offset: parseInt(offset as string)
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /v1/leagues/:league_id/admin/force_add - Force add player (commissioner override)
 */
adminRouter.post('/admin/force_add', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { team_id, player_id, pool } = req.body;
    const userId = req.userId!;

    // Verify user is commissioner
    const leagueResult = await query(
      'SELECT commissioner_user_id FROM leagues WHERE league_id = $1',
      [league_id]
    );

    if (leagueResult.rows[0].commissioner_user_id !== userId) {
      throw forbidden('Only commissioner can force actions');
    }

    // Add player (even if already owned)
    await query(
      `INSERT INTO roster_assets (asset_id, league_id, team_id, player_id, pool, acquisition_type)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `asset_${nanoid()}`,
        league_id,
        team_id,
        player_id,
        pool,
        'COMMISSIONER_OVERRIDE'
      ]
    );

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'COMMISSIONER_FORCE_ADD',
        userId,
        'Commissioner force added player',
        JSON.stringify({ team_id, player_id, pool })
      ]
    );

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /v1/leagues/:league_id/admin/force_drop - Force drop player (commissioner override)
 */
adminRouter.post('/admin/force_drop', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { team_id, player_id, reason } = req.body;
    const userId = req.userId!;

    // Verify user is commissioner
    const leagueResult = await query(
      'SELECT commissioner_user_id FROM leagues WHERE league_id = $1',
      [league_id]
    );

    if (leagueResult.rows[0].commissioner_user_id !== userId) {
      throw forbidden('Only commissioner can force actions');
    }

    // Drop player
    await query(
      'DELETE FROM roster_assets WHERE league_id = $1 AND team_id = $2 AND player_id = $3',
      [league_id, team_id, player_id]
    );

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'COMMISSIONER_FORCE_DROP',
        userId,
        'Commissioner force dropped player',
        JSON.stringify({ team_id, player_id, reason })
      ]
    );

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /v1/leagues/:league_id/admin/adjust_waiver_priority - Manually adjust waiver priority
 */
adminRouter.post('/admin/adjust_waiver_priority', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { team_id, new_priority } = req.body;
    const userId = req.userId!;

    // Verify user is commissioner
    const leagueResult = await query(
      'SELECT commissioner_user_id FROM leagues WHERE league_id = $1',
      [league_id]
    );

    if (leagueResult.rows[0].commissioner_user_id !== userId) {
      throw forbidden('Only commissioner can adjust waiver priority');
    }

    // Update priority
    await query(
      'UPDATE teams SET waiver_priority = $1 WHERE team_id = $2 AND league_id = $3',
      [new_priority, team_id, league_id]
    );

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'WAIVER_PRIORITY_ADJUSTED',
        userId,
        'Waiver priority manually adjusted',
        JSON.stringify({ team_id, new_priority })
      ]
    );

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /v1/leagues/:league_id/admin/reset_matchup - Reset matchup (commissioner override)
 */
adminRouter.post('/admin/reset_matchup', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { matchup_id } = req.body;
    const userId = req.userId!;

    // Verify user is commissioner
    const leagueResult = await query(
      'SELECT commissioner_user_id FROM leagues WHERE league_id = $1',
      [league_id]
    );

    if (leagueResult.rows[0].commissioner_user_id !== userId) {
      throw forbidden('Only commissioner can reset matchups');
    }

    // Reset matchup
    await query(
      `UPDATE matchups
       SET team_a_score = 0,
           team_b_score = 0,
           winner_team_id = NULL,
           is_finalized = false,
           finalized_at_utc = NULL,
           updated_at_utc = NOW()
       WHERE matchup_id = $1 AND league_id = $2`,
      [matchup_id, league_id]
    );

    // Delete daily scores
    await query(
      'DELETE FROM matchup_daily_scores WHERE matchup_id = $1',
      [matchup_id]
    );

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'MATCHUP_RESET',
        userId,
        'Matchup reset by commissioner',
        JSON.stringify({ matchup_id })
      ]
    );

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});
