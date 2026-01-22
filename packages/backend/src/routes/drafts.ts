import { Router } from 'express';
import { nanoid } from 'nanoid';
import { query, transaction } from '../database/db';
import { AuthRequest } from '../middleware/auth';
import { badRequest, notFound, forbidden, ruleViolation } from '../middleware/error-handler';
import { RuleViolationCode } from '@fantasy-nhl/shared';

export const draftsRouter = Router();

/**
 * POST /v1/leagues/:league_id/drafts - Create draft
 *
 * Creates a new draft for the league (commissioner only)
 */
draftsRouter.post('/', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;
    const { draft_type, rounds, seconds_per_pick, start_time_utc } = req.body;
    const userId = req.userId!;

    // Verify user is commissioner
    const leagueResult = await query(
      'SELECT commissioner_user_id, status FROM leagues WHERE league_id = $1',
      [league_id]
    );

    if (leagueResult.rows.length === 0) {
      throw notFound('League not found');
    }

    if (leagueResult.rows[0].commissioner_user_id !== userId) {
      throw forbidden('Only commissioner can create drafts');
    }

    // Create draft
    const draft_id = `draft_${nanoid()}`;

    await query(
      `INSERT INTO drafts (draft_id, league_id, draft_type, rounds, seconds_per_pick, status, scheduled_start_utc)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [draft_id, league_id, draft_type, rounds, seconds_per_pick, 'NOT_STARTED', start_time_utc]
    );

    // Get all teams to create draft order
    const teamsResult = await query(
      'SELECT team_id FROM teams WHERE league_id = $1 ORDER BY RANDOM()',
      [league_id]
    );

    const teams = teamsResult.rows;

    // Create draft order (snake draft)
    let pickNumber = 1;
    for (let round = 1; round <= rounds; round++) {
      const roundTeams = round % 2 === 1 ? teams : [...teams].reverse(); // Snake

      for (const team of roundTeams) {
        await query(
          `INSERT INTO draft_picks (pick_id, draft_id, pick_number, round_number, team_id, status)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            `pick_${nanoid()}`,
            draft_id,
            pickNumber,
            round,
            team.team_id,
            'PENDING'
          ]
        );
        pickNumber++;
      }
    }

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'DRAFT_CREATED',
        userId,
        'Draft created',
        JSON.stringify({ draft_id, draft_type, rounds })
      ]
    );

    res.status(201).json({
      draft_id,
      status: 'NOT_STARTED',
      scheduled_start_utc: start_time_utc
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /v1/leagues/:league_id/drafts/current - Get current/active draft
 */
draftsRouter.get('/current', async (req: AuthRequest, res, next) => {
  try {
    const { league_id } = req.params;

    const draftResult = await query(
      `SELECT * FROM drafts
       WHERE league_id = $1
       AND status IN ('NOT_STARTED', 'IN_PROGRESS', 'PAUSED')
       ORDER BY created_at_utc DESC
       LIMIT 1`,
      [league_id]
    );

    if (draftResult.rows.length === 0) {
      return res.json({ draft: null });
    }

    res.json({ draft: draftResult.rows[0] });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /v1/leagues/:league_id/drafts/:draft_id - Get draft details
 */
draftsRouter.get('/:draft_id', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, draft_id } = req.params;

    const draftResult = await query(
      'SELECT * FROM drafts WHERE draft_id = $1 AND league_id = $2',
      [draft_id, league_id]
    );

    if (draftResult.rows.length === 0) {
      throw notFound('Draft not found');
    }

    // Get all picks
    const picksResult = await query(
      `SELECT dp.*, t.name as team_name, p.full_name as player_name
       FROM draft_picks dp
       JOIN teams t ON t.team_id = dp.team_id
       LEFT JOIN players p ON p.player_id = dp.player_id
       WHERE dp.draft_id = $1
       ORDER BY dp.pick_number ASC`,
      [draft_id]
    );

    res.json({
      draft: draftResult.rows[0],
      picks: picksResult.rows
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /v1/leagues/:league_id/drafts/:draft_id/start - Start draft
 */
draftsRouter.post('/:draft_id/start', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, draft_id } = req.params;
    const userId = req.userId!;

    // Verify user is commissioner
    const leagueResult = await query(
      'SELECT commissioner_user_id FROM leagues WHERE league_id = $1',
      [league_id]
    );

    if (leagueResult.rows[0].commissioner_user_id !== userId) {
      throw forbidden('Only commissioner can start drafts');
    }

    // Update draft status
    await query(
      `UPDATE drafts
       SET status = 'IN_PROGRESS',
           actual_start_utc = NOW(),
           updated_at_utc = NOW()
       WHERE draft_id = $1 AND league_id = $2`,
      [draft_id, league_id]
    );

    // Get first pick
    const firstPickResult = await query(
      `SELECT pick_id, pick_number FROM draft_picks
       WHERE draft_id = $1 AND status = 'PENDING'
       ORDER BY pick_number ASC
       LIMIT 1`,
      [draft_id]
    );

    const firstPick = firstPickResult.rows[0];

    // Start clock on first pick
    await query(
      `UPDATE draft_picks
       SET clock_started_at_utc = NOW()
       WHERE pick_id = $1`,
      [firstPick.pick_id]
    );

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'DRAFT_STARTED',
        userId,
        'Draft started',
        JSON.stringify({ draft_id })
      ]
    );

    res.json({ ok: true, current_pick: firstPick.pick_number });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /v1/leagues/:league_id/drafts/:draft_id/picks - Make a pick
 */
draftsRouter.post('/:draft_id/picks', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, draft_id } = req.params;
    const { player_id } = req.body;
    const userId = req.userId!;

    // Get current pick
    const currentPickResult = await query(
      `SELECT dp.*, d.seconds_per_pick
       FROM draft_picks dp
       JOIN drafts d ON d.draft_id = dp.draft_id
       WHERE dp.draft_id = $1
       AND dp.status = 'PENDING'
       ORDER BY dp.pick_number ASC
       LIMIT 1`,
      [draft_id]
    );

    if (currentPickResult.rows.length === 0) {
      throw badRequest('No pending picks');
    }

    const currentPick = currentPickResult.rows[0];

    // Verify user owns the team on the clock
    const teamResult = await query(
      'SELECT owner_user_id FROM teams WHERE team_id = $1',
      [currentPick.team_id]
    );

    if (teamResult.rows[0].owner_user_id !== userId) {
      throw forbidden('Not your pick');
    }

    // Check if player already drafted
    const playerDraftedCheck = await query(
      'SELECT pick_id FROM draft_picks WHERE draft_id = $1 AND player_id = $2',
      [draft_id, player_id]
    );

    if (playerDraftedCheck.rows.length > 0) {
      throw ruleViolation('Player already drafted', [RuleViolationCode.ASSET_UNAVAILABLE]);
    }

    await transaction(async (client) => {
      // Make the pick
      await client.query(
        `UPDATE draft_picks
         SET player_id = $1,
             status = 'COMPLETED',
             picked_at_utc = NOW(),
             updated_at_utc = NOW()
         WHERE pick_id = $2`,
        [player_id, currentPick.pick_id]
      );

      // Add player to team's roster
      await client.query(
        `INSERT INTO roster_assets (asset_id, league_id, team_id, player_id, pool, acquisition_type)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          `asset_${nanoid()}`,
          league_id,
          currentPick.team_id,
          player_id,
          'ACTIVE',
          'DRAFT'
        ]
      );

      // Get next pick and start its clock
      const nextPickResult = await client.query(
        `SELECT pick_id FROM draft_picks
         WHERE draft_id = $1 AND status = 'PENDING'
         ORDER BY pick_number ASC
         LIMIT 1`,
        [draft_id]
      );

      if (nextPickResult.rows.length > 0) {
        await client.query(
          `UPDATE draft_picks
           SET clock_started_at_utc = NOW()
           WHERE pick_id = $1`,
          [nextPickResult.rows[0].pick_id]
        );
      } else {
        // No more picks, complete draft
        await client.query(
          `UPDATE drafts
           SET status = 'COMPLETED',
               actual_end_utc = NOW(),
               updated_at_utc = NOW()
           WHERE draft_id = $1`,
          [draft_id]
        );

        // Update league status
        await client.query(
          `UPDATE leagues SET status = 'ACTIVE' WHERE league_id = $1`,
          [league_id]
        );
      }

      // Create audit event
      await client.query(
        `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          `event_${nanoid()}`,
          league_id,
          'DRAFT_PICK_MADE',
          userId,
          'Draft pick made',
          JSON.stringify({ draft_id, pick_number: currentPick.pick_number, player_id })
        ]
      );
    });

    res.json({
      ok: true,
      pick_number: currentPick.pick_number,
      player_id
    });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /v1/leagues/:league_id/drafts/:draft_id/available - Get available players
 */
draftsRouter.get('/:draft_id/available', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, draft_id } = req.params;
    const { q, position, limit = 100 } = req.query;

    let queryStr = `
      SELECT p.*
      FROM players p
      WHERE p.player_id NOT IN (
        SELECT player_id FROM draft_picks WHERE draft_id = $1 AND player_id IS NOT NULL
      )
    `;
    const params: any[] = [draft_id];
    let paramCount = 2;

    if (q) {
      queryStr += ` AND p.full_name ILIKE $${paramCount}`;
      params.push(`%${q}%`);
      paramCount++;
    }

    queryStr += ` ORDER BY p.player_rank_global NULLS LAST, p.full_name LIMIT $${paramCount}`;
    params.push(parseInt(limit as string));

    const result = await query(queryStr, params);

    res.json({
      players: result.rows
    });
  } catch (error) {
    next(error);
  }
});
