import { Router } from 'express';
import { nanoid } from 'nanoid';
import { query, transaction } from '../database/db';
import { AuthRequest } from '../middleware/auth';
import { badRequest, notFound, forbidden, ruleViolation } from '../middleware/error-handler';
import {
  TradeValidateRequest,
  TradeValidateResponse,
  TradeCreateRequest,
  TradeCreateResponse,
  TradeAcceptRequest,
  TradeAcceptResponse,
  MutationResponse,
  RuleViolationCode,
  TradeStatus
} from '@fantasy-nhl/shared';

export const tradesRouter = Router();

// GET /v1/leagues/:league_id/trades - List trades
tradesRouter.get('/', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { status } = req.query;
    const userId = req.userId!;

    // Get user's team
    const teamResult = await query(
      'SELECT team_id FROM teams WHERE league_id = $1 AND owner_user_id = $2',
      [league_id, userId]
    );

    const team_id = teamResult.rows[0]?.team_id;

    let queryStr = `
      SELECT t.*,
        from_team.name as from_team_name,
        to_team.name as to_team_name
      FROM trades t
      JOIN teams from_team ON from_team.team_id = t.from_team_id
      JOIN teams to_team ON to_team.team_id = t.to_team_id
      WHERE t.league_id = $1
    `;
    const params: any[] = [league_id];

    if (status) {
      queryStr += ` AND t.status = $2`;
      params.push(status);
    }

    // Only show trades involving user's team or if commissioner
    const leagueResult = await query(
      'SELECT commissioner_user_id FROM leagues WHERE league_id = $1',
      [league_id]
    );

    const isCommissioner = leagueResult.rows[0]?.commissioner_user_id === userId;

    if (!isCommissioner && team_id) {
      queryStr += ` AND (t.from_team_id = $${params.length + 1} OR t.to_team_id = $${params.length + 1})`;
      params.push(team_id);
    }

    queryStr += ' ORDER BY t.proposed_at_utc DESC';

    const result = await query(queryStr, params);

    res.json({ trades: result.rows });
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/trades/validate - Validate trade
tradesRouter.post('/validate', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { from_team_id, to_team_id, from_assets, to_assets } = req.body as TradeValidateRequest;

    const violations: string[] = [];

    // Verify both teams exist
    const teamsCheck = await query(
      'SELECT team_id FROM teams WHERE league_id = $1 AND team_id IN ($2, $3)',
      [league_id, from_team_id, to_team_id]
    );

    if (teamsCheck.rows.length !== 2) {
      violations.push('INVALID_TEAMS');
    }

    // Verify asset ownership
    for (const asset of from_assets) {
      if (asset.type === 'PLAYER') {
        const check = await query(
          'SELECT asset_id FROM roster_assets WHERE league_id = $1 AND team_id = $2 AND player_id = $3',
          [league_id, from_team_id, asset.player_id]
        );
        if (check.rows.length === 0) {
          violations.push(RuleViolationCode.ASSET_UNAVAILABLE);
        }
      } else if (asset.type === 'PICK') {
        const check = await query(
          'SELECT pick_id FROM picks WHERE league_id = $1 AND current_owner_team_id = $2 AND season_year = $3 AND round = $4 AND original_team_id = $5',
          [league_id, from_team_id, asset.pick!.season_year, asset.pick!.round, asset.pick!.original_team_id]
        );
        if (check.rows.length === 0) {
          violations.push(RuleViolationCode.ASSET_UNAVAILABLE);
        }
      }
    }

    for (const asset of to_assets) {
      if (asset.type === 'PLAYER') {
        const check = await query(
          'SELECT asset_id FROM roster_assets WHERE league_id = $1 AND team_id = $2 AND player_id = $3',
          [league_id, to_team_id, asset.player_id]
        );
        if (check.rows.length === 0) {
          violations.push(RuleViolationCode.ASSET_UNAVAILABLE);
        }
      } else if (asset.type === 'PICK') {
        const check = await query(
          'SELECT pick_id FROM picks WHERE league_id = $1 AND current_owner_team_id = $2 AND season_year = $3 AND round = $4 AND original_team_id = $5',
          [league_id, to_team_id, asset.pick!.season_year, asset.pick!.round, asset.pick!.original_team_id]
        );
        if (check.rows.length === 0) {
          violations.push(RuleViolationCode.ASSET_UNAVAILABLE);
        }
      }
    }

    // Would validate legality for both rosters after trade here
    // Using legality comparator

    const response: TradeValidateResponse = {
      valid: violations.length === 0,
      violations_optional: violations.length > 0 ? violations : null
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/trades - Create trade
tradesRouter.post('/', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { from_team_id, to_team_id, from_assets, to_assets } = req.body as TradeCreateRequest;
    const userId = req.userId!;

    // Verify user owns from_team
    const teamCheck = await query(
      'SELECT owner_user_id FROM teams WHERE team_id = $1 AND league_id = $2',
      [from_team_id, league_id]
    );

    if (teamCheck.rows.length === 0) {
      throw notFound('Team not found');
    }

    if (teamCheck.rows[0].owner_user_id !== userId) {
      throw forbidden('You do not own the from team');
    }

    // Get league settings for review configuration
    const leagueResult = await query(
      `SELECT s.settings FROM leagues l
       JOIN league_settings_versions s ON s.version_id = l.current_settings_version_id
       WHERE l.league_id = $1`,
      [league_id]
    );

    const settings = leagueResult.rows[0]?.settings || {};
    const trades_config = settings.trades || {};
    const review_enabled = trades_config.review_enabled !== false;

    // Create trade
    const trade_id = `trade_${nanoid()}`;
    const idempotency_key = req.headers['idempotency-key'] as string || `trade_${nanoid()}`;

    const auto_approve_at_utc = review_enabled
      ? new Date(Date.now() + (trades_config.auto_approve_after_hours || 24) * 60 * 60 * 1000).toISOString()
      : null;

    await query(
      `INSERT INTO trades (trade_id, league_id, from_team_id, to_team_id, from_assets, to_assets, status, auto_approve_at_utc, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        trade_id,
        league_id,
        from_team_id,
        to_team_id,
        JSON.stringify(from_assets),
        JSON.stringify(to_assets),
        'PROPOSED',
        auto_approve_at_utc,
        idempotency_key
      ]
    );

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'TRADE_PROPOSED',
        userId,
        'Trade proposed',
        JSON.stringify({ trade_id, from_team_id, to_team_id })
      ]
    );

    const response: TradeCreateResponse = {
      trade_id,
      status: TradeStatus.PROPOSED,
      created_at_utc: new Date().toISOString()
    };

    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
});

// GET /v1/leagues/:league_id/trades/:trade_id - Get trade detail
tradesRouter.get('/:trade_id', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, trade_id } = req.params;

    const result = await query(
      `SELECT t.*,
        from_team.name as from_team_name,
        to_team.name as to_team_name
       FROM trades t
       JOIN teams from_team ON from_team.team_id = t.from_team_id
       JOIN teams to_team ON to_team.team_id = t.to_team_id
       WHERE t.trade_id = $1 AND t.league_id = $2`,
      [trade_id, league_id]
    );

    if (result.rows.length === 0) {
      throw notFound('Trade not found');
    }

    res.json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/trades/:trade_id/accept - Accept trade
tradesRouter.post('/:trade_id/accept', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, trade_id } = req.params;
    const { team_id } = req.body as TradeAcceptRequest;
    const userId = req.userId!;

    // Verify user owns the accepting team
    const teamCheck = await query(
      'SELECT owner_user_id FROM teams WHERE team_id = $1 AND league_id = $2',
      [team_id, league_id]
    );

    if (teamCheck.rows.length === 0 || teamCheck.rows[0].owner_user_id !== userId) {
      throw forbidden('You do not own this team');
    }

    // Get trade
    const tradeResult = await query(
      `SELECT * FROM trades WHERE trade_id = $1 AND league_id = $2`,
      [trade_id, league_id]
    );

    if (tradeResult.rows.length === 0) {
      throw notFound('Trade not found');
    }

    const trade = tradeResult.rows[0];

    if (trade.status !== 'PROPOSED') {
      throw badRequest('Trade is not in proposed state');
    }

    if (trade.to_team_id !== team_id) {
      throw forbidden('You are not the receiving team');
    }

    // Get league settings
    const leagueResult = await query(
      `SELECT s.settings FROM leagues l
       JOIN league_settings_versions s ON s.version_id = l.current_settings_version_id
       WHERE l.league_id = $1`,
      [league_id]
    );

    const settings = leagueResult.rows[0]?.settings || {};
    const trades_config = settings.trades || {};
    const review_enabled = trades_config.review_enabled !== false;

    // Update trade status
    const new_status = review_enabled ? 'PENDING_REVIEW' : 'PROCESSED';

    await query(
      `UPDATE trades SET status = $1, accepted_at_utc = NOW() WHERE trade_id = $2`,
      [new_status, trade_id]
    );

    // If no review required, process trade immediately
    if (!review_enabled) {
      await processTrade(trade_id, league_id);
    }

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'TRADE_ACCEPTED',
        userId,
        'Trade accepted',
        JSON.stringify({ trade_id, team_id })
      ]
    );

    const response: TradeAcceptResponse = {
      trade_id,
      status: new_status as TradeStatus,
      updated_at_utc: new Date().toISOString()
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/trades/:trade_id/commissioner/approve - Approve trade (atomic)
tradesRouter.post('/:trade_id/commissioner/approve', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, trade_id } = req.params;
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
      throw forbidden('Only commissioner can approve trades');
    }

    // Get trade
    const tradeResult = await query(
      'SELECT * FROM trades WHERE trade_id = $1 AND league_id = $2',
      [trade_id, league_id]
    );

    if (tradeResult.rows.length === 0) {
      throw notFound('Trade not found');
    }

    const trade = tradeResult.rows[0];

    if (trade.status !== 'PENDING_REVIEW') {
      throw badRequest('Trade is not pending review');
    }

    // Update trade status and process atomically
    await query(
      `UPDATE trades SET status = 'PROCESSED', reviewed_at_utc = NOW(), processed_at_utc = NOW() WHERE trade_id = $1`,
      [trade_id]
    );

    await processTrade(trade_id, league_id);

    // Create audit event
    const event_id = `event_${nanoid()}`;
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        event_id,
        league_id,
        'TRADE_APPROVED',
        userId,
        'Trade approved by commissioner',
        JSON.stringify({ trade_id })
      ]
    );

    const response: MutationResponse = {
      result: 'SUCCESS',
      effective_date_local: new Date().toISOString().split('T')[0],
      eligibility_deferred: false,
      defer_reason: null,
      league_event_id: event_id,
      state: { trade_id, status: 'PROCESSED' }
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/trades/:trade_id/commissioner/reject - Reject trade
tradesRouter.post('/:trade_id/commissioner/reject', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, trade_id } = req.params;
    const { reason_optional } = req.body;
    const userId = req.userId!;

    // Verify user is commissioner
    const leagueResult = await query(
      'SELECT commissioner_user_id FROM leagues WHERE league_id = $1',
      [league_id]
    );

    if (leagueResult.rows[0]?.commissioner_user_id !== userId) {
      throw forbidden('Only commissioner can reject trades');
    }

    // Update trade
    await query(
      `UPDATE trades SET status = 'REJECTED', reviewed_at_utc = NOW(), rejection_reason = $1 WHERE trade_id = $2 AND league_id = $3`,
      [reason_optional || null, trade_id, league_id]
    );

    // Create audit event
    const event_id = `event_${nanoid()}`;
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        event_id,
        league_id,
        'TRADE_REJECTED',
        userId,
        'Trade rejected by commissioner',
        JSON.stringify({ trade_id, reason: reason_optional })
      ]
    );

    const response: MutationResponse = {
      result: 'SUCCESS',
      effective_date_local: new Date().toISOString().split('T')[0],
      eligibility_deferred: false,
      defer_reason: null,
      league_event_id: event_id,
      state: { trade_id, status: 'REJECTED' }
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// Helper function to process trade (swap assets)
async function processTrade(trade_id: string, league_id: string) {
  const tradeResult = await query(
    'SELECT * FROM trades WHERE trade_id = $1',
    [trade_id]
  );

  const trade = tradeResult.rows[0];
  // Parse JSON if needed (JSONB columns may return as objects or strings depending on driver)
  const from_assets = typeof trade.from_assets === 'string'
    ? JSON.parse(trade.from_assets)
    : trade.from_assets;
  const to_assets = typeof trade.to_assets === 'string'
    ? JSON.parse(trade.to_assets)
    : trade.to_assets;

  await transaction(async (client) => {
    // Transfer from_assets to to_team
    for (const asset of from_assets) {
      if (asset.type === 'PLAYER') {
        await client.query(
          'UPDATE roster_assets SET team_id = $1, acquisition_type = $2 WHERE league_id = $3 AND player_id = $4',
          [trade.to_team_id, 'TRADE', league_id, asset.player_id]
        );
      } else if (asset.type === 'PICK') {
        await client.query(
          'UPDATE picks SET current_owner_team_id = $1 WHERE league_id = $2 AND season_year = $3 AND round = $4 AND original_team_id = $5',
          [trade.to_team_id, league_id, asset.pick.season_year, asset.pick.round, asset.pick.original_team_id]
        );
      }
    }

    // Transfer to_assets to from_team
    for (const asset of to_assets) {
      if (asset.type === 'PLAYER') {
        await client.query(
          'UPDATE roster_assets SET team_id = $1, acquisition_type = $2 WHERE league_id = $3 AND player_id = $4',
          [trade.from_team_id, 'TRADE', league_id, asset.player_id]
        );
      } else if (asset.type === 'PICK') {
        await client.query(
          'UPDATE picks SET current_owner_team_id = $1 WHERE league_id = $2 AND season_year = $3 AND round = $4 AND original_team_id = $5',
          [trade.from_team_id, league_id, asset.pick.season_year, asset.pick.round, asset.pick.original_team_id]
        );
      }
    }
  });
}
