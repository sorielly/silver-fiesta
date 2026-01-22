import { Router } from 'express';
import { nanoid } from 'nanoid';
import { query } from '../database/db';
import { AuthRequest } from '../middleware/auth';
import { badRequest, notFound, ruleViolation } from '../middleware/error-handler';
import { legalityComparator, RosterState } from '../services/legality-comparator';
import {
  WaiverClaimCreateRequest,
  MutationResponse,
  RuleViolationCode
} from '@fantasy-nhl/shared';

export const waiversRouter = Router();

// GET /v1/leagues/:league_id/waivers - Get waivers info
waiversRouter.get('/', async (req: AuthRequest, res, next) => {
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

    // Get settings for waiver info
    const leagueResult = await query(
      `SELECT l.timezone_iana, s.settings
       FROM leagues l
       JOIN league_settings_versions s ON s.version_id = l.current_settings_version_id
       WHERE l.league_id = $1`,
      [league_id]
    );

    const settings = leagueResult.rows[0]?.settings || {};
    const waivers_config = settings.waivers || {};

    // Get pending claims for this team
    const claimsResult = await query(
      `SELECT wc.*, p.full_name as player_name, p.nhl_team
       FROM waiver_claims wc
       JOIN players p ON p.player_id = wc.player_id
       WHERE wc.league_id = $1 AND wc.team_id = $2 AND wc.status = 'PENDING'
       ORDER BY wc.priority_at_claim_time ASC, wc.created_at_utc ASC`,
      [league_id, team_id]
    );

    // Calculate next processing time (simplified - would need proper timezone handling)
    const next_run_at_local = new Date().toISOString().split('T')[0] + ' ' + waivers_config.process_time_local;

    res.json({
      league_id,
      team_id,
      waiver_config: waivers_config,
      next_run_at_local,
      last_processed_at_local: null, // TODO: track last processing time
      pending_claims: claimsResult.rows
    });
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/waivers/claims - Create waiver claim
waiversRouter.post('/claims', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { player_id, target_pool, drop_player_id_optional } = req.body as WaiverClaimCreateRequest;
    const userId = req.userId!;

    // Get user's team
    const teamResult = await query(
      'SELECT team_id, waiver_priority FROM teams WHERE league_id = $1 AND owner_user_id = $2',
      [league_id, userId]
    );

    if (teamResult.rows.length === 0) {
      throw badRequest('You do not have a team in this league');
    }

    const { team_id, waiver_priority } = teamResult.rows[0];

    // Check if player is available
    const ownershipCheck = await query(
      'SELECT asset_id FROM roster_assets WHERE league_id = $1 AND player_id = $2',
      [league_id, player_id]
    );

    if (ownershipCheck.rows.length > 0) {
      throw ruleViolation('Player not available', [RuleViolationCode.ASSET_UNAVAILABLE]);
    }

    // Check for existing claim on this player by this team
    const existingClaim = await query(
      'SELECT claim_id FROM waiver_claims WHERE league_id = $1 AND team_id = $2 AND player_id = $3 AND status = $4',
      [league_id, team_id, player_id, 'PENDING']
    );

    if (existingClaim.rows.length > 0) {
      throw badRequest('You already have a pending claim for this player');
    }

    // If conditional add/drop, validate legality
    if (drop_player_id_optional) {
      // Would validate with legality comparator here
      // For now, just verify ownership
      const dropCheck = await query(
        'SELECT asset_id FROM roster_assets WHERE league_id = $1 AND team_id = $2 AND player_id = $3',
        [league_id, team_id, drop_player_id_optional]
      );

      if (dropCheck.rows.length === 0) {
        throw badRequest('You do not own the drop player');
      }
    }

    // Create claim
    const claim_id = `claim_${nanoid()}`;
    const idempotency_key = req.headers['idempotency-key'] as string || `claim_${nanoid()}`;

    await query(
      `INSERT INTO waiver_claims (claim_id, league_id, team_id, player_id, target_pool, drop_player_id, priority_at_claim_time, status, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [claim_id, league_id, team_id, player_id, target_pool, drop_player_id_optional || null, waiver_priority, 'PENDING', idempotency_key]
    );

    // Create audit event
    const event_id = `event_${nanoid()}`;
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        event_id,
        league_id,
        'WAIVER_CLAIM_CREATED',
        userId,
        'Waiver claim created',
        JSON.stringify({ team_id, player_id, drop_player_id: drop_player_id_optional })
      ]
    );

    const response: MutationResponse = {
      result: 'SUCCESS',
      effective_date_local: new Date().toISOString().split('T')[0],
      eligibility_deferred: false,
      defer_reason: null,
      league_event_id: event_id,
      state: { claim_id, team_id, player_id, status: 'PENDING' }
    };

    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
});

// DELETE /v1/leagues/:league_id/waivers/claims/:claim_id - Cancel claim
waiversRouter.delete('/claims/:claim_id', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, claim_id } = req.params;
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

    // Verify claim exists and belongs to user
    const claimResult = await query(
      'SELECT claim_id, status FROM waiver_claims WHERE claim_id = $1 AND league_id = $2 AND team_id = $3',
      [claim_id, league_id, team_id]
    );

    if (claimResult.rows.length === 0) {
      throw notFound('Claim not found');
    }

    if (claimResult.rows[0].status !== 'PENDING') {
      throw badRequest('Can only cancel pending claims');
    }

    // Delete claim
    await query(
      'DELETE FROM waiver_claims WHERE claim_id = $1',
      [claim_id]
    );

    // Create audit event
    const event_id = `event_${nanoid()}`;
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        event_id,
        league_id,
        'WAIVER_CLAIM_CANCELLED',
        userId,
        'Waiver claim cancelled',
        JSON.stringify({ team_id, claim_id })
      ]
    );

    const response: MutationResponse = {
      result: 'SUCCESS',
      effective_date_local: new Date().toISOString().split('T')[0],
      eligibility_deferred: false,
      defer_reason: null,
      league_event_id: event_id,
      state: { claim_id, status: 'CANCELLED' }
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// GET /v1/leagues/:league_id/waivers/priority - Get waiver priority order
waiversRouter.get('/priority', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;

    const result = await query(
      `SELECT t.team_id, t.name, t.waiver_priority, u.display_name as owner_name
       FROM teams t
       LEFT JOIN users u ON u.user_id = t.owner_user_id
       WHERE t.league_id = $1
       ORDER BY t.waiver_priority ASC`,
      [league_id]
    );

    res.json({
      league_id,
      priority_order: result.rows
    });
  } catch (error) {
    next(error);
  }
});
