import { Router } from 'express';
import { nanoid } from 'nanoid';
import { query } from '../database/db';
import { AuthRequest } from '../middleware/auth';
import { badRequest, notFound, ruleViolation } from '../middleware/error-handler';
import { lockEnforcer } from '../services/lock-enforcer';
import {
  LineupGetResponse,
  LineupSetRequest,
  LineupMoveRequest,
  MutationResponse,
  RuleViolationCode,
  LockState
} from '@fantasy-nhl/shared';

export const lineupsRouter = Router();

// GET /v1/leagues/:league_id/teams/:team_id/lineups?date=YYYY-MM-DD
lineupsRouter.get('/', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, team_id } = req.params;
    const date = req.query.date as string;

    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw badRequest('Valid date parameter required (YYYY-MM-DD)');
    }

    // Get league timezone
    const leagueResult = await query(
      'SELECT timezone_iana, current_settings_version_id FROM leagues WHERE league_id = $1',
      [league_id]
    );

    if (leagueResult.rows.length === 0) {
      throw notFound('League not found');
    }

    const timezone_iana = leagueResult.rows[0].timezone_iana;

    // Validate date range
    const dateValidation = lockEnforcer.validateLineupDateRange(date, timezone_iana, 'view');
    if (!dateValidation.allowed) {
      throw ruleViolation('Date out of valid range', [dateValidation.violation!]);
    }

    // Get settings to know all slots
    const settingsResult = await query(
      'SELECT settings FROM league_settings_versions WHERE version_id = $1',
      [leagueResult.rows[0].current_settings_version_id]
    );

    const settings = settingsResult.rows[0]?.settings || {};
    const slot_types_enabled = settings.slot_types_enabled || {};
    const slot_counts = settings.slot_counts || {};

    // Get lineup for this date
    const lineupResult = await query(
      'SELECT entries FROM lineups WHERE league_id = $1 AND team_id = $2 AND date_local = $3',
      [league_id, team_id, date]
    );

    const entries = lineupResult.rows[0]?.entries || [];

    // Build all slots with lock info
    const slots = [];

    for (const [slotType, enabled] of Object.entries(slot_types_enabled)) {
      if (!enabled) continue;

      const count = slot_counts[slotType] || 0;
      for (let i = 0; i < count; i++) {
        const entry = entries.find((e: any) =>
          e.slot === slotType && (e.index === i || (!e.index && i === 0))
        );

        const player_id = entry?.player_id || null;

        // Get player info and lock state
        let slot: any = {
          slot: slotType,
          index: count > 1 ? i : null,
          player_id,
          player_name: null,
          eligible_positions: [],
          injury_status: null,
          game_start_known: true,
          game_start_utc: null,
          lock_state: LockState.UNLOCKED,
          lock_reason: null,
          opponent: null,
          is_goalie_confirmed_starter: null
        };

        if (player_id) {
          // Get player info
          const playerResult = await query(
            `SELECT p.full_name, p.nhl_team, p.is_goalie
             FROM players p
             WHERE p.player_id = $1`,
            [player_id]
          );

          if (playerResult.rows.length > 0) {
            const player = playerResult.rows[0];
            slot.player_name = player.full_name;
            slot.is_goalie_confirmed_starter = player.is_goalie ? false : null; // Simplified

            // Get eligibility
            const eligResult = await query(
              `SELECT positions FROM player_eligibility_versions
               WHERE player_id = $1
               AND effective_start_utc <= NOW()
               AND (effective_end_utc IS NULL OR effective_end_utc > NOW())
               ORDER BY effective_start_utc DESC
               LIMIT 1`,
              [player_id]
            );

            if (eligResult.rows.length > 0) {
              slot.eligible_positions = eligResult.rows[0].positions;
            }

            // Get injury status
            const statusResult = await query(
              `SELECT status FROM player_statuses
               WHERE player_id = $1
               AND effective_start_utc <= NOW()
               AND (effective_end_utc IS NULL OR effective_end_utc > NOW())
               ORDER BY effective_start_utc DESC
               LIMIT 1`,
              [player_id]
            );

            if (statusResult.rows.length > 0) {
              slot.injury_status = statusResult.rows[0].status;
            }

            // Get lock info
            const lockInfo = await lockEnforcer.getPlayerLockInfo(player_id, date, timezone_iana);
            slot.game_start_known = lockInfo.game_start_known;
            slot.game_start_utc = lockInfo.game_start_utc;
            slot.lock_state = lockInfo.lock_state;
            slot.lock_reason = lockInfo.lock_reason;

            // Get opponent
            if (lockInfo.game_start_utc) {
              const gameResult = await query(
                `SELECT home_team, away_team
                 FROM games g
                 JOIN players p ON (p.nhl_team = g.home_team OR p.nhl_team = g.away_team)
                 WHERE p.player_id = $1
                 AND DATE(g.game_start_utc AT TIME ZONE $2) = $3
                 LIMIT 1`,
                [player_id, timezone_iana, date]
              );

              if (gameResult.rows.length > 0) {
                const game = gameResult.rows[0];
                const playerTeam = player.nhl_team;
                slot.opponent = playerTeam === game.home_team ? game.away_team : game.home_team;
              }
            }
          }
        }

        slots.push(slot);
      }
    }

    const response: LineupGetResponse = {
      league_id,
      team_id,
      date_local: date,
      slots
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// PUT /v1/leagues/:league_id/teams/:team_id/lineups/:date - Set full lineup
lineupsRouter.put('/:date', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, team_id, date } = req.params;
    const { entries } = req.body as LineupSetRequest;
    const userId = req.userId!;

    // Verify user owns team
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

    // Get league timezone
    const leagueResult = await query(
      'SELECT timezone_iana FROM leagues WHERE league_id = $1',
      [league_id]
    );

    const timezone_iana = leagueResult.rows[0].timezone_iana;

    // Validate date range for editing
    const dateValidation = lockEnforcer.validateLineupDateRange(date, timezone_iana, 'edit');
    if (!dateValidation.allowed) {
      throw ruleViolation('Cannot edit lineup for this date', [dateValidation.violation!]);
    }

    // Validate all players
    const playerIds = entries.filter(e => e.player_id).map(e => e.player_id!);
    const validation = await lockEnforcer.validateLineupSet(
      entries.map(e => ({ player_id: e.player_id || null, slot: e.slot })),
      date,
      timezone_iana
    );

    if (!validation.allowed) {
      throw ruleViolation('Lineup contains locked or unknown players', validation.violations);
    }

    // Save lineup
    const lineup_id = `lineup_${nanoid()}`;
    await query(
      `INSERT INTO lineups (lineup_id, league_id, team_id, date_local, entries)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (league_id, team_id, date_local)
       DO UPDATE SET entries = $5, updated_at_utc = NOW()`,
      [lineup_id, league_id, team_id, date, JSON.stringify(entries)]
    );

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'LINEUP_SET',
        userId,
        `Lineup set for ${date}`,
        JSON.stringify({ team_id, date, entries: entries.length })
      ]
    );

    const response: MutationResponse = {
      result: 'SUCCESS',
      effective_date_local: date,
      eligibility_deferred: false,
      defer_reason: null,
      league_event_id: `event_${nanoid()}`,
      state: { team_id, date, lineup_id }
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// POST /v1/leagues/:league_id/teams/:team_id/lineups/:date/move - Move single player
lineupsRouter.post('/:date/move', async (req: AuthRequest, res, next) => {
  try {
    const { league_id, team_id, date } = req.params;
    const { move } = req.body as LineupMoveRequest;
    const userId = req.userId!;

    // Verify user owns team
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

    // Get league timezone
    const leagueResult = await query(
      'SELECT timezone_iana FROM leagues WHERE league_id = $1',
      [league_id]
    );

    const timezone_iana = leagueResult.rows[0].timezone_iana;

    // Validate date range
    const dateValidation = lockEnforcer.validateLineupDateRange(date, timezone_iana, 'edit');
    if (!dateValidation.allowed) {
      throw ruleViolation('Cannot edit lineup for this date', [dateValidation.violation!]);
    }

    // Get current lineup
    const lineupResult = await query(
      'SELECT entries FROM lineups WHERE league_id = $1 AND team_id = $2 AND date_local = $3',
      [league_id, team_id, date]
    );

    if (lineupResult.rows.length === 0) {
      throw notFound('Lineup not found for this date');
    }

    const entries = lineupResult.rows[0].entries;

    // Validate move
    const validation = await lockEnforcer.validateLineupMove(
      move.player_id,
      date,
      move.from_slot,
      move.to_slot,
      timezone_iana,
      entries
    );

    if (!validation.allowed) {
      throw ruleViolation('Cannot move this player', validation.violations);
    }

    // Perform move
    const newEntries = entries.map((e: any) => {
      if (e.slot === move.from_slot && e.index === move.from_index && e.player_id === move.player_id) {
        return { ...e, slot: move.to_slot, index: move.to_index };
      }
      return e;
    });

    // Save updated lineup
    await query(
      `UPDATE lineups
       SET entries = $1, updated_at_utc = NOW()
       WHERE league_id = $2 AND team_id = $3 AND date_local = $4`,
      [JSON.stringify(newEntries), league_id, team_id, date]
    );

    // Create audit event
    await query(
      `INSERT INTO league_events (event_id, league_id, event_type, actor_user_id, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        `event_${nanoid()}`,
        league_id,
        'LINEUP_MOVE',
        userId,
        `Player moved in lineup for ${date}`,
        JSON.stringify({ team_id, date, move })
      ]
    );

    const response: MutationResponse = {
      result: 'SUCCESS',
      effective_date_local: date,
      eligibility_deferred: false,
      defer_reason: null,
      league_event_id: `event_${nanoid()}`,
      state: { team_id, date, move }
    };

    res.json(response);
  } catch (error) {
    next(error);
  }
});
