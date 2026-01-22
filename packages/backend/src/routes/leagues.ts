import { Router } from 'express';
import { nanoid } from 'nanoid';
import { query } from '../database/db';
import { AuthRequest } from '../middleware/auth';
import { badRequest } from '../middleware/error-handler';
import { LeagueCreateRequest, LeagueCreateResponse } from '@fantasy-nhl/shared';
import manifest from '@fantasy-nhl/shared/src/manifest.json';

export const leaguesRouter = Router();

// GET /v1/leagues - List user's leagues
leaguesRouter.get('/', async (req: AuthRequest, res, next) => {
  try {
    const userId = req.userId!;

    const result = await query(
      `SELECT l.league_id, l.name, l.status, l.team_count, l.created_at_utc,
              t.team_id, t.name as team_name
       FROM leagues l
       LEFT JOIN teams t ON t.league_id = l.league_id AND t.owner_user_id = $1
       WHERE l.commissioner_user_id = $1 OR t.owner_user_id = $1
       ORDER BY l.created_at_utc DESC`,
      [userId]
    );

    res.json({ leagues: result.rows });
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues - Create new league
leaguesRouter.post('/', async (req: AuthRequest, res, next) => {
  try {
    const userId = req.userId!;
    const leagueData = req.body as LeagueCreateRequest;

    // Validate required fields
    if (!leagueData.name || !leagueData.team_count || !leagueData.timezone_iana) {
      throw badRequest('Missing required league configuration');
    }

    // Merge with defaults from manifest
    const settings = {
      ...manifest.defaults,
      ...leagueData
    };

    // Create league
    const league_id = `league_${nanoid()}`;
    const settings_version_id = `settings_${nanoid()}`;

    await query('BEGIN');

    try {
      // Insert league
      await query(
        `INSERT INTO leagues (league_id, name, commissioner_user_id, team_count, timezone_iana, current_settings_version_id, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'SETUP')`,
        [league_id, leagueData.name, userId, leagueData.team_count, leagueData.timezone_iana, settings_version_id]
      );

      // Insert settings version
      await query(
        `INSERT INTO league_settings_versions (version_id, league_id, settings, created_by_user_id, applied)
         VALUES ($1, $2, $3, $4, true)`,
        [settings_version_id, league_id, JSON.stringify(settings), userId]
      );

      await query('COMMIT');

      const response: LeagueCreateResponse = {
        league_id,
        settings_version_id,
        created_at_utc: new Date().toISOString()
      };

      res.status(201).json(response);
    } catch (error) {
      await query('ROLLBACK');
      throw error;
    }
  } catch (error) {
    next(error);
  }
});

// GET /v1/leagues/:league_id - Get league details
leaguesRouter.get('/:league_id', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;

    const result = await query(
      `SELECT l.*, s.settings
       FROM leagues l
       LEFT JOIN league_settings_versions s ON s.version_id = l.current_settings_version_id
       WHERE l.league_id = $1`,
      [league_id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        status: 404,
        code: 'NOT_FOUND',
        message: 'League not found'
      });
    }

    res.json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});

// GET /v1/leagues/:league_id/me - Get current user's info in league
leaguesRouter.get('/:league_id/me', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const userId = req.userId!;

    const result = await query(
      `SELECT
        l.league_id,
        l.commissioner_user_id = $2 as is_commissioner,
        t.team_id,
        t.name as team_name
       FROM leagues l
       LEFT JOIN teams t ON t.league_id = l.league_id AND t.owner_user_id = $2
       WHERE l.league_id = $1`,
      [league_id, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        status: 404,
        code: 'NOT_FOUND',
        message: 'League not found'
      });
    }

    res.json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});
