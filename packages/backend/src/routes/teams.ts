import { Router } from 'express';
import { nanoid } from 'nanoid';
import { query, transaction } from '../database/db';
import { AuthRequest } from '../middleware/auth';
import { badRequest, forbidden, notFound, ruleViolation } from '../middleware/error-handler';
import {
  TeamsBulkCreateRequest,
  TeamAssignOwnerRequest,
  TeamSetNameRequest,
  MutationResponse,
  StandardSuccessResponse,
  RuleViolationCode
} from '@fantasy-nhl/shared';

export const teamsRouter = Router();

// GET /v1/leagues/:league_id/teams - List teams
teamsRouter.get('/', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;

    const result = await query(
      `SELECT t.team_id, t.name, t.owner_user_id, t.waiver_priority,
              u.display_name as owner_display_name,
              t.created_at_utc
       FROM teams t
       LEFT JOIN users u ON u.user_id = t.owner_user_id
       WHERE t.league_id = $1
       ORDER BY t.created_at_utc ASC`,
      [league_id]
    );

    res.json({ teams: result.rows });
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/teams/bulk_create - Create multiple teams
teamsRouter.post('/bulk_create', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { team_count } = req.body as TeamsBulkCreateRequest;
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
      throw forbidden('Only commissioner can bulk create teams');
    }

    // Check if teams already exist
    const existingTeams = await query(
      'SELECT COUNT(*) as count FROM teams WHERE league_id = $1',
      [league_id]
    );

    if (parseInt(existingTeams.rows[0].count) > 0) {
      throw badRequest('Teams already exist for this league');
    }

    // Validate team count
    if (team_count < 2 || team_count > 32) {
      throw badRequest('Team count must be between 2 and 32');
    }

    // Create teams
    await transaction(async (client) => {
      for (let i = 1; i <= team_count; i++) {
        const team_id = `team_${nanoid()}`;
        await client.query(
          `INSERT INTO teams (team_id, league_id, name, waiver_priority)
           VALUES ($1, $2, $3, $4)`,
          [team_id, league_id, `Team ${i}`, i]
        );
      }
    });

    const response: StandardSuccessResponse = { ok: true };
    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/teams/:team_id/assign_owner - Assign owner to team
teamsRouter.post('/:team_id/assign_owner', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, team_id } = req.params;
    const { owner_user_id } = req.body as TeamAssignOwnerRequest;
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
      throw forbidden('Only commissioner can assign team owners');
    }

    // Verify team exists
    const teamResult = await query(
      'SELECT team_id FROM teams WHERE team_id = $1 AND league_id = $2',
      [team_id, league_id]
    );

    if (teamResult.rows.length === 0) {
      throw notFound('Team not found');
    }

    // Verify user exists
    const userResult = await query(
      'SELECT user_id FROM users WHERE user_id = $1',
      [owner_user_id]
    );

    if (userResult.rows.length === 0) {
      throw badRequest('User not found');
    }

    // Check if user already owns a team in this league
    const existingOwnership = await query(
      'SELECT team_id FROM teams WHERE league_id = $1 AND owner_user_id = $2',
      [league_id, owner_user_id]
    );

    if (existingOwnership.rows.length > 0) {
      throw badRequest('User already owns a team in this league');
    }

    // Assign owner
    await query(
      'UPDATE teams SET owner_user_id = $1, updated_at_utc = NOW() WHERE team_id = $2',
      [owner_user_id, team_id]
    );

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'TEAM_OWNER_ASSIGNED',
        userId,
        `Team owner assigned`,
        JSON.stringify({ team_id, owner_user_id })
      ]
    );

    const response: MutationResponse = {
      result: 'SUCCESS',
      effective_date_local: new Date().toISOString().split('T')[0],
      eligibility_deferred: false,
      defer_reason: null,
      league_event_id: `event_${nanoid()}`,
      state: { team_id, owner_user_id }
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/teams/:team_id/claim - Claim unclaimed team
teamsRouter.post('/:team_id/claim', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, team_id } = req.params;
    const userId = req.userId!;

    // Verify team exists and is unclaimed
    const teamResult = await query(
      'SELECT team_id, owner_user_id FROM teams WHERE team_id = $1 AND league_id = $2',
      [team_id, league_id]
    );

    if (teamResult.rows.length === 0) {
      throw notFound('Team not found');
    }

    if (teamResult.rows[0].owner_user_id) {
      throw badRequest('Team already claimed');
    }

    // Check if user already owns a team in this league
    const existingOwnership = await query(
      'SELECT team_id FROM teams WHERE league_id = $1 AND owner_user_id = $2',
      [league_id, userId]
    );

    if (existingOwnership.rows.length > 0) {
      throw badRequest('You already own a team in this league');
    }

    // Claim team
    await query(
      'UPDATE teams SET owner_user_id = $1, updated_at_utc = NOW() WHERE team_id = $2',
      [userId, team_id]
    );

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'TEAM_CLAIMED',
        userId,
        `Team claimed by user`,
        JSON.stringify({ team_id, user_id: userId })
      ]
    );

    const response: MutationResponse = {
      result: 'SUCCESS',
      effective_date_local: new Date().toISOString().split('T')[0],
      eligibility_deferred: false,
      defer_reason: null,
      league_event_id: `event_${nanoid()}`,
      state: { team_id, owner_user_id: userId }
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/teams/:team_id/set_name - Set team name
teamsRouter.post('/:team_id/set_name', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, team_id } = req.params;
    const { name } = req.body as TeamSetNameRequest;
    const userId = req.userId!;

    if (!name || name.length < 1 || name.length > 40) {
      throw badRequest('Team name must be 1-40 characters');
    }

    // Verify team exists and user is owner or commissioner
    const teamResult = await query(
      `SELECT t.team_id, t.owner_user_id, l.commissioner_user_id
       FROM teams t
       JOIN leagues l ON l.league_id = t.league_id
       WHERE t.team_id = $1 AND t.league_id = $2`,
      [team_id, league_id]
    );

    if (teamResult.rows.length === 0) {
      throw notFound('Team not found');
    }

    const team = teamResult.rows[0];
    const isOwner = team.owner_user_id === userId;
    const isCommissioner = team.commissioner_user_id === userId;

    if (!isOwner && !isCommissioner) {
      throw forbidden('Only team owner or commissioner can set team name');
    }

    // Check for duplicate name in league
    const duplicateCheck = await query(
      'SELECT team_id FROM teams WHERE league_id = $1 AND name = $2 AND team_id != $3',
      [league_id, name, team_id]
    );

    if (duplicateCheck.rows.length > 0) {
      throw badRequest('Team name already in use in this league');
    }

    // Update team name
    await query(
      'UPDATE teams SET name = $1, updated_at_utc = NOW() WHERE team_id = $2',
      [name, team_id]
    );

    const response: StandardSuccessResponse = { ok: true };
    res.json(response);
  } catch (error) {
    next(error);
  }
});

// GET /v1/leagues/:league_id/teams/:team_id/roster - Get team roster
teamsRouter.get('/:team_id/roster', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, team_id } = req.params;

    const result = await query(
      `SELECT
        ra.asset_id,
        ra.player_id,
        ra.pool,
        ra.acquisition_type,
        ra.acquired_at_utc,
        ra.eligible_from_date_local,
        p.full_name,
        p.nhl_team,
        p.is_goalie,
        p.nhl_games_played
       FROM roster_assets ra
       JOIN players p ON p.player_id = ra.player_id
       WHERE ra.team_id = $1 AND ra.league_id = $2
       ORDER BY ra.acquired_at_utc DESC`,
      [team_id, league_id]
    );

    res.json({ team_id, league_id, assets: result.rows });
  } catch (error) {
    next(error);
  }
});

// GET /v1/leagues/:league_id/teams/:team_id/assets - Get team assets (roster + picks)
teamsRouter.get('/:team_id/assets', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, team_id } = req.params;

    // Get roster assets
    const rosterResult = await query(
      `SELECT
        ra.asset_id,
        ra.player_id,
        ra.pool,
        p.full_name,
        p.nhl_team,
        p.is_goalie
       FROM roster_assets ra
       JOIN players p ON p.player_id = ra.player_id
       WHERE ra.team_id = $1 AND ra.league_id = $2`,
      [team_id, league_id]
    );

    // Get picks
    const picksResult = await query(
      `SELECT
        pick_id,
        season_year,
        round,
        original_team_id
       FROM picks
       WHERE current_owner_team_id = $1 AND league_id = $2
       ORDER BY season_year, round`,
      [team_id, league_id]
    );

    res.json({
      team_id,
      league_id,
      roster_assets: rosterResult.rows,
      picks: picksResult.rows
    });
  } catch (error) {
    next(error);
  }
});
