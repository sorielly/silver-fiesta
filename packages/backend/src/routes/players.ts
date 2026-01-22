import { Router } from 'express';
import { nanoid } from 'nanoid';
import { query, transaction } from '../database/db';
import { AuthRequest } from '../middleware/auth';
import { badRequest, notFound, ruleViolation } from '../middleware/error-handler';
import { lockEnforcer } from '../services/lock-enforcer';
import { legalityComparator, RosterState } from '../services/legality-comparator';
import {
  FAAddRequest,
  DropRequest,
  AddDropRequest,
  RosterMoveRequest,
  MutationResponse,
  RuleViolationCode,
  RosterPool
} from '@fantasy-nhl/shared';

export const playersRouter = Router();

// GET /v1/players - Search/list players
playersRouter.get('/', async (req: AuthRequest, res, next) => {
  try {
    const { q, position, team, limit = 50 } = req.query;

    let queryStr = 'SELECT * FROM players WHERE 1=1';
    const params: any[] = [];
    let paramCount = 1;

    if (q) {
      queryStr += ` AND full_name ILIKE $${paramCount}`;
      params.push(`%${q}%`);
      paramCount++;
    }

    if (team) {
      queryStr += ` AND nhl_team = $${paramCount}`;
      params.push(team);
      paramCount++;
    }

    queryStr += ` ORDER BY player_rank_global NULLS LAST, full_name LIMIT $${paramCount}`;
    params.push(parseInt(limit as string));

    const result = await query(queryStr, params);

    res.json({ players: result.rows });
  } catch (error) {
    next(error);
  }
});

// GET /v1/players/:player_id - Get player detail
playersRouter.get('/:player_id', async (req: AuthRequest, res, next) => {
  try {
    const { player_id } = req.params;

    const playerResult = await query(
      'SELECT * FROM players WHERE player_id = $1',
      [player_id]
    );

    if (playerResult.rows.length === 0) {
      throw notFound('Player not found');
    }

    // Get current eligibility
    const eligResult = await query(
      `SELECT positions, source, effective_start_utc
       FROM player_eligibility_versions
       WHERE player_id = $1
       AND effective_start_utc <= NOW()
       AND (effective_end_utc IS NULL OR effective_end_utc > NOW())
       ORDER BY effective_start_utc DESC
       LIMIT 1`,
      [player_id]
    );

    // Get current status
    const statusResult = await query(
      `SELECT status, source
       FROM player_statuses
       WHERE player_id = $1
       AND effective_start_utc <= NOW()
       AND (effective_end_utc IS NULL OR effective_end_utc > NOW())
       ORDER BY effective_start_utc DESC
       LIMIT 1`,
      [player_id]
    );

    res.json({
      player: playerResult.rows[0],
      eligibility: eligResult.rows[0] || null,
      status: statusResult.rows[0] || null
    });
  } catch (error) {
    next(error);
  }
});

// GET /v1/players/:player_id/eligibility - Get eligibility history
playersRouter.get('/:player_id/eligibility', async (req: AuthRequest, res, next) => {
  try {
    const { player_id } = req.params;

    const result = await query(
      `SELECT positions, source, effective_start_utc, effective_end_utc, created_at_utc
       FROM player_eligibility_versions
       WHERE player_id = $1
       ORDER BY effective_start_utc DESC`,
      [player_id]
    );

    res.json({
      player_id,
      eligibility_versions: result.rows
    });
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/transactions/add - Add FA
playersRouter.post('/add', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { player_id, target_pool } = req.body as FAAddRequest;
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

    // Check if player is available
    const ownershipCheck = await query(
      'SELECT asset_id FROM roster_assets WHERE league_id = $1 AND player_id = $2',
      [league_id, player_id]
    );

    if (ownershipCheck.rows.length > 0) {
      throw ruleViolation('Player not available', [RuleViolationCode.ASSET_UNAVAILABLE]);
    }

    // Get league timezone
    const leagueResult = await query(
      'SELECT timezone_iana FROM leagues WHERE league_id = $1',
      [league_id]
    );

    const timezone_iana = leagueResult.rows[0].timezone_iana;

    // Calculate transaction effect
    const effectInfo = await lockEnforcer.calculateTransactionEffect(player_id, timezone_iana);

    // Add player to roster
    await query(
      `INSERT INTO roster_assets (asset_id, league_id, team_id, player_id, pool, acquisition_type, eligible_from_date_local)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        `asset_${nanoid()}`,
        league_id,
        team_id,
        player_id,
        target_pool,
        'FA_ADD',
        effectInfo.effective_date_local
      ]
    );

    // Create audit event
    const event_id = `event_${nanoid()}`;
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        event_id,
        league_id,
        'FA_ADD',
        userId,
        'Free agent added',
        JSON.stringify({ team_id, player_id, target_pool })
      ]
    );

    const response: MutationResponse = {
      result: 'SUCCESS',
      effective_date_local: effectInfo.effective_date_local,
      eligibility_deferred: effectInfo.eligibility_deferred,
      defer_reason: effectInfo.defer_reason,
      league_event_id: event_id,
      state: { team_id, player_id, pool: target_pool }
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/transactions/drop - Drop player
playersRouter.post('/drop', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { player_id, from_pool } = req.body as DropRequest;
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

    // Verify ownership
    const assetResult = await query(
      'SELECT asset_id FROM roster_assets WHERE league_id = $1 AND team_id = $2 AND player_id = $3',
      [league_id, team_id, player_id]
    );

    if (assetResult.rows.length === 0) {
      throw badRequest('You do not own this player');
    }

    // Delete asset
    await query(
      'DELETE FROM roster_assets WHERE asset_id = $1',
      [assetResult.rows[0].asset_id]
    );

    // Create audit event
    const event_id = `event_${nanoid()}`;
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        event_id,
        league_id,
        'PLAYER_DROPPED',
        userId,
        'Player dropped',
        JSON.stringify({ team_id, player_id })
      ]
    );

    const response: MutationResponse = {
      result: 'SUCCESS',
      effective_date_local: new Date().toISOString().split('T')[0],
      eligibility_deferred: false,
      defer_reason: null,
      league_event_id: event_id,
      state: { team_id, player_id }
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/transactions/add_drop - Atomic add/drop
playersRouter.post('/add_drop', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { add_player_id, drop_player_id, add_target_pool, drop_from_pool } = req.body as AddDropRequest;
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

    // Perform atomic add/drop in transaction
    await transaction(async (client) => {
      // Drop player
      const assetResult = await client.query(
        'SELECT asset_id FROM roster_assets WHERE league_id = $1 AND team_id = $2 AND player_id = $3',
        [league_id, team_id, drop_player_id]
      );

      if (assetResult.rows.length === 0) {
        throw badRequest('You do not own the drop player');
      }

      await client.query(
        'DELETE FROM roster_assets WHERE asset_id = $1',
        [assetResult.rows[0].asset_id]
      );

      // Add player
      const leagueResult = await client.query(
        'SELECT timezone_iana FROM leagues WHERE league_id = $1',
        [league_id]
      );

      const timezone_iana = leagueResult.rows[0].timezone_iana;
      const effectInfo = await lockEnforcer.calculateTransactionEffect(add_player_id, timezone_iana);

      await client.query(
        `INSERT INTO roster_assets (asset_id, league_id, team_id, player_id, pool, acquisition_type, eligible_from_date_local)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          `asset_${nanoid()}`,
          league_id,
          team_id,
          add_player_id,
          add_target_pool,
          'FA_ADD_DROP',
          effectInfo.effective_date_local
        ]
      );
    });

    // Create audit event
    const event_id = `event_${nanoid()}`;
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        event_id,
        league_id,
        'ADD_DROP',
        userId,
        'Add/drop completed',
        JSON.stringify({ team_id, add_player_id, drop_player_id })
      ]
    );

    const response: MutationResponse = {
      result: 'SUCCESS',
      effective_date_local: new Date().toISOString().split('T')[0],
      eligibility_deferred: false,
      defer_reason: null,
      league_event_id: event_id,
      state: { team_id, add_player_id, drop_player_id }
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/teams/:team_id/roster/move - Move player between pools
playersRouter.post('/move', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, team_id } = req.params;
    const { player_id, from_pool, to_pool } = req.body as RosterMoveRequest;
    const userId = req.userId!;

    // Verify ownership
    const teamResult = await query(
      'SELECT owner_user_id FROM teams WHERE team_id = $1 AND league_id = $2',
      [team_id, league_id]
    );

    if (teamResult.rows.length === 0) {
      throw notFound('Team not found');
    }

    if (teamResult.rows[0].owner_user_id !== userId) {
      throw badRequest('You do not own this team');
    }

    // Move player
    await query(
      `UPDATE roster_assets
       SET pool = $1, updated_at_utc = NOW()
       WHERE league_id = $2 AND team_id = $3 AND player_id = $4 AND pool = $5`,
      [to_pool, league_id, team_id, player_id, from_pool]
    );

    // Create audit event
    const event_id = `event_${nanoid()}`;
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        event_id,
        league_id,
        'ROSTER_MOVE',
        userId,
        'Player moved between pools',
        JSON.stringify({ team_id, player_id, from_pool, to_pool })
      ]
    );

    const response: MutationResponse = {
      result: 'SUCCESS',
      effective_date_local: new Date().toISOString().split('T')[0],
      eligibility_deferred: false,
      defer_reason: null,
      league_event_id: event_id,
      state: { team_id, player_id, pool: to_pool }
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});
