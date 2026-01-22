import { Router } from 'express';
import { nanoid } from 'nanoid';
import { query } from '../database/db';
import { AuthRequest } from '../middleware/auth';
import { badRequest, forbidden, notFound } from '../middleware/error-handler';
import {
  InvitesCreateRequest,
  InviteCreateResponse,
  StandardSuccessResponse,
  RuleViolationCode
} from '@fantasy-nhl/shared';

export const invitesRouter = Router();

// POST /v1/leagues/:league_id/invites - Create invite
invitesRouter.post('/', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { max_uses_optional, expires_at_utc_optional } = req.body as InvitesCreateRequest;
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
      throw forbidden('Only commissioner can create invites');
    }

    // Generate unique invite code
    const invite_code = nanoid(12);
    const invite_id = `invite_${nanoid()}`;

    await query(
      `INSERT INTO invites (invite_id, league_id, invite_code, max_uses, expires_at_utc, created_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        invite_id,
        league_id,
        invite_code,
        max_uses_optional || null,
        expires_at_utc_optional || null,
        userId
      ]
    );

    const response: InviteCreateResponse = {
      invite_id,
      invite_code,
      expires_at_utc: expires_at_utc_optional || null
    };

    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
});

// GET /v1/leagues/:league_id/invites - List invites
invitesRouter.get('/', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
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
      throw forbidden('Only commissioner can view invites');
    }

    const result = await query(
      `SELECT
        invite_id,
        invite_code,
        max_uses,
        current_uses,
        expires_at_utc,
        created_at_utc,
        revoked_at_utc
       FROM invites
       WHERE league_id = $1
       ORDER BY created_at_utc DESC`,
      [league_id]
    );

    res.json({ invites: result.rows });
  } catch (error) {
    next(error);
  }
});

// DELETE /v1/leagues/:league_id/invites/:invite_id - Revoke invite
invitesRouter.delete('/:invite_id', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, invite_id } = req.params;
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
      throw forbidden('Only commissioner can revoke invites');
    }

    // Revoke invite
    const result = await query(
      `UPDATE invites
       SET revoked_at_utc = NOW()
       WHERE invite_id = $1 AND league_id = $2 AND revoked_at_utc IS NULL
       RETURNING invite_id`,
      [invite_id, league_id]
    );

    if (result.rows.length === 0) {
      throw notFound('Invite not found or already revoked');
    }

    const response: StandardSuccessResponse = { ok: true };
    res.json(response);
  } catch (error) {
    next(error);
  }
});

// GET /v1/invites/:invite_code - Validate invite (public, no auth required)
export const inviteValidationRouter = Router();

inviteValidationRouter.get('/:invite_code', async (req, res, next) => {
  try {
    const { invite_code } = req.params;

    const result = await query(
      `SELECT
        i.invite_id,
        i.league_id,
        i.max_uses,
        i.current_uses,
        i.expires_at_utc,
        i.revoked_at_utc,
        l.name as league_name,
        l.status as league_status
       FROM invites i
       JOIN leagues l ON l.league_id = i.league_id
       WHERE i.invite_code = $1`,
      [invite_code]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        status: 404,
        code: RuleViolationCode.INVITE_INVALID,
        message: 'Invite code not found',
        valid: false
      });
    }

    const invite = result.rows[0];

    // Check if revoked
    if (invite.revoked_at_utc) {
      return res.status(422).json({
        status: 422,
        code: RuleViolationCode.INVITE_INVALID,
        message: 'Invite has been revoked',
        valid: false
      });
    }

    // Check if expired
    if (invite.expires_at_utc && new Date(invite.expires_at_utc) < new Date()) {
      return res.status(422).json({
        status: 422,
        code: RuleViolationCode.INVITE_EXPIRED,
        message: 'Invite has expired',
        valid: false
      });
    }

    // Check if max uses reached
    if (invite.max_uses && invite.current_uses >= invite.max_uses) {
      return res.status(422).json({
        status: 422,
        code: RuleViolationCode.INVITE_INVALID,
        message: 'Invite has reached maximum uses',
        valid: false
      });
    }

    res.json({
      valid: true,
      invite_id: invite.invite_id,
      league_id: invite.league_id,
      league_name: invite.league_name,
      league_status: invite.league_status
    });
  } catch (error) {
    next(error);
  }
});
