import { Router } from 'express';
import { nanoid } from 'nanoid';
import { query } from '../database/db';
import { AuthRequest } from '../middleware/auth';
import { badRequest, notFound, forbidden, ruleViolation } from '../middleware/error-handler';
import {
  LeagueCreateRequest,
  LeagueCreateResponse,
  StandardSuccessResponse,
  RuleViolationCode
} from '@fantasy-nhl/shared';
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

// POST /v1/leagues/:league_id/join - Join league via invite
leaguesRouter.post('/:league_id/join', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { invite_code } = req.body;
    const userId = req.userId!;

    if (!invite_code) {
      throw badRequest('Invite code required');
    }

    // Validate invite
    const inviteResult = await query(
      `SELECT invite_id, max_uses, current_uses, expires_at_utc, revoked_at_utc
       FROM invites
       WHERE invite_code = $1 AND league_id = $2`,
      [invite_code, league_id]
    );

    if (inviteResult.rows.length === 0) {
      throw ruleViolation('Invalid invite code', [RuleViolationCode.INVITE_INVALID]);
    }

    const invite = inviteResult.rows[0];

    // Check invite validity
    if (invite.revoked_at_utc) {
      throw ruleViolation('Invite has been revoked', [RuleViolationCode.INVITE_INVALID]);
    }

    if (invite.expires_at_utc && new Date(invite.expires_at_utc) < new Date()) {
      throw ruleViolation('Invite has expired', [RuleViolationCode.INVITE_EXPIRED]);
    }

    if (invite.max_uses && invite.current_uses >= invite.max_uses) {
      throw ruleViolation('Invite has reached maximum uses', [RuleViolationCode.INVITE_INVALID]);
    }

    // Check if user already in league
    const memberCheck = await query(
      `SELECT team_id FROM teams WHERE league_id = $1 AND owner_user_id = $2`,
      [league_id, userId]
    );

    if (memberCheck.rows.length > 0) {
      throw badRequest('You are already a member of this league');
    }

    // Increment invite usage
    await query(
      'UPDATE invites SET current_uses = current_uses + 1 WHERE invite_id = $1',
      [invite.invite_id]
    );

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'USER_JOINED_LEAGUE',
        userId,
        'User joined league',
        JSON.stringify({ user_id: userId, invite_code })
      ]
    );

    const response: StandardSuccessResponse = { ok: true };
    res.json(response);
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/status/set_ready_to_draft - Mark league as ready
leaguesRouter.post('/:league_id/status/set_ready_to_draft', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const userId = req.userId!;

    // Verify user is commissioner
    const leagueResult = await query(
      'SELECT commissioner_user_id, status, team_count FROM leagues WHERE league_id = $1',
      [league_id]
    );

    if (leagueResult.rows.length === 0) {
      throw notFound('League not found');
    }

    const league = leagueResult.rows[0];

    if (league.commissioner_user_id !== userId) {
      throw forbidden('Only commissioner can set league as ready');
    }

    // Verify all teams have owners
    const teamsResult = await query(
      'SELECT COUNT(*) as owned_count FROM teams WHERE league_id = $1 AND owner_user_id IS NOT NULL',
      [league_id]
    );

    const ownedCount = parseInt(teamsResult.rows[0].owned_count);

    if (ownedCount < league.team_count) {
      throw badRequest(`All ${league.team_count} teams must have owners before league can be ready`);
    }

    // Update status
    await query(
      `UPDATE leagues SET status = 'READY_TO_DRAFT', updated_at_utc = NOW() WHERE league_id = $1`,
      [league_id]
    );

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'LEAGUE_READY_TO_DRAFT',
        userId,
        'League marked as ready to draft',
        JSON.stringify({ league_id })
      ]
    );

    const response: StandardSuccessResponse = { ok: true };
    res.json(response);
  } catch (error) {
    next(error);
  }
});

// GET /v1/leagues/:league_id/home - League home aggregated data
leaguesRouter.get('/:league_id/home', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const userId = req.userId!;

    // Get league info
    const leagueResult = await query(
      'SELECT * FROM leagues WHERE league_id = $1',
      [league_id]
    );

    if (leagueResult.rows.length === 0) {
      throw notFound('League not found');
    }

    // Get user's team
    const teamResult = await query(
      'SELECT team_id, name FROM teams WHERE league_id = $1 AND owner_user_id = $2',
      [league_id, userId]
    );

    // Get current matchup (if any)
    const matchupResult = await query(
      `SELECT * FROM matchups
       WHERE league_id = $1
       AND (team_a_id = $2 OR team_b_id = $2)
       AND week_start_date_local <= CURRENT_DATE
       AND week_end_date_local >= CURRENT_DATE
       LIMIT 1`,
      [league_id, teamResult.rows[0]?.team_id]
    );

    res.json({
      league: leagueResult.rows[0],
      my_team: teamResult.rows[0] || null,
      current_matchup: matchupResult.rows[0] || null
    });
  } catch (error) {
    next(error);
  }
});
