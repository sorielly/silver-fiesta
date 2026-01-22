/**
 * Lock Enforcement Service v1.6.5
 * Implements per-player game start locks and transaction effect policy
 *
 * Per spec sections 5 & 12:
 * - Lineup lock: PER_PLAYER_GAME_START with strict slot lock
 * - Roster lock: DEFER_ELIGIBILITY_TO_NEXT_DATE (transactions after game start
 *   defer player eligibility to next date)
 * - Unknown game start: reject edits with PROVIDER_DATA_STALE
 */

import { query } from '../database/db';
import { RuleViolationCode, LockState } from '@fantasy-nhl/shared';

// ============================================================================
// TYPES
// ============================================================================

export interface PlayerLockInfo {
  player_id: string;
  date_local: string; // YYYY-MM-DD
  game_start_known: boolean;
  game_start_utc: string | null;
  lock_state: LockState;
  lock_reason: string | null;
}

export interface TransactionEffectInfo {
  effective_date_local: string; // YYYY-MM-DD
  eligibility_deferred: boolean;
  defer_reason: string | null;
}

// ============================================================================
// LOCK ENFORCER
// ============================================================================

export class LockEnforcer {
  /**
   * Get lock state for a player on a specific date
   * Returns UNKNOWN if game start time is not known (provider data stale)
   */
  public async getPlayerLockInfo(
    player_id: string,
    date_local: string,
    timezone_iana: string
  ): Promise<PlayerLockInfo> {
    // Query for player's game on this date
    const result = await query(
      `SELECT
        g.game_id,
        g.game_start_utc,
        g.game_start_known,
        g.status
       FROM games g
       JOIN players p ON (p.nhl_team = g.home_team OR p.nhl_team = g.away_team)
       WHERE p.player_id = $1
         AND g.game_start_utc IS NOT NULL
         AND DATE(g.game_start_utc AT TIME ZONE $2) = $3
       LIMIT 1`,
      [player_id, timezone_iana, date_local]
    );

    if (result.rows.length === 0) {
      // No game found for this player on this date
      return {
        player_id,
        date_local,
        game_start_known: true,
        game_start_utc: null,
        lock_state: LockState.UNLOCKED,
        lock_reason: null
      };
    }

    const game = result.rows[0];

    // Check if game start time is known
    if (!game.game_start_known) {
      return {
        player_id,
        date_local,
        game_start_known: false,
        game_start_utc: null,
        lock_state: LockState.UNKNOWN,
        lock_reason: 'Game start time is delayed or unknown'
      };
    }

    // Check if game has started
    const now = new Date();
    const gameStart = new Date(game.game_start_utc);

    if (now >= gameStart) {
      return {
        player_id,
        date_local,
        game_start_known: true,
        game_start_utc: game.game_start_utc,
        lock_state: LockState.LOCKED,
        lock_reason: 'Game has started'
      };
    }

    return {
      player_id,
      date_local,
      game_start_known: true,
      game_start_utc: game.game_start_utc,
      lock_state: LockState.UNLOCKED,
      lock_reason: null
    };
  }

  /**
   * Validate lineup move for a specific date
   * Rejects if:
   * - Player's game start is UNKNOWN (PROVIDER_DATA_STALE)
   * - Player is LOCKED and being moved from their locked slot
   */
  public async validateLineupMove(
    player_id: string,
    date_local: string,
    from_slot: string,
    to_slot: string,
    timezone_iana: string,
    current_lineup: any
  ): Promise<{
    allowed: boolean;
    violations: RuleViolationCode[];
    lock_info: PlayerLockInfo;
  }> {
    const lockInfo = await this.getPlayerLockInfo(player_id, date_local, timezone_iana);

    const violations: RuleViolationCode[] = [];

    // Rule 1: If lock state is UNKNOWN, reject with PROVIDER_DATA_STALE
    if (lockInfo.lock_state === LockState.UNKNOWN) {
      violations.push(RuleViolationCode.PROVIDER_DATA_STALE);
      return { allowed: false, violations, lock_info: lockInfo };
    }

    // Rule 2: If player is LOCKED, disallow move (strict slot lock)
    if (lockInfo.lock_state === LockState.LOCKED) {
      violations.push(RuleViolationCode.LOCKED_PLAYER_MOVE_DISALLOWED);
      return { allowed: false, violations, lock_info: lockInfo };
    }

    return { allowed: true, violations: [], lock_info: lockInfo };
  }

  /**
   * Calculate transaction effect for roster-affecting mutations
   * Implements DEFER_ELIGIBILITY_TO_NEXT_DATE policy
   *
   * Per spec:
   * - If player's game for date_local has started (LOCKED) at mutation time,
   *   effective_date_local = next league date and eligibility_deferred = true
   * - Otherwise, effective_date_local = current date and eligibility_deferred = false
   */
  public async calculateTransactionEffect(
    player_id: string,
    timezone_iana: string
  ): Promise<TransactionEffectInfo> {
    // Get current league date in league timezone
    const currentDateLocal = this.getCurrentDateLocal(timezone_iana);

    // Check if player's game today has started
    const lockInfo = await this.getPlayerLockInfo(
      player_id,
      currentDateLocal,
      timezone_iana
    );

    if (lockInfo.lock_state === LockState.LOCKED) {
      // Game has started - defer eligibility to next date
      const nextDateLocal = this.getNextDateLocal(currentDateLocal);

      return {
        effective_date_local: nextDateLocal,
        eligibility_deferred: true,
        defer_reason: 'TRANSACTION_ELIGIBILITY_DEFERRED_TO_NEXT_DATE'
      };
    }

    // Game has not started or no game today - immediate eligibility
    return {
      effective_date_local: currentDateLocal,
      eligibility_deferred: false,
      defer_reason: null
    };
  }

  /**
   * Validate lineup set (full snapshot) for a date
   * Checks all players for lock state and unknown game starts
   */
  public async validateLineupSet(
    entries: Array<{ player_id: string | null; slot: string }>,
    date_local: string,
    timezone_iana: string
  ): Promise<{
    allowed: boolean;
    violations: RuleViolationCode[];
    lock_infos: Record<string, PlayerLockInfo>;
  }> {
    const lock_infos: Record<string, PlayerLockInfo> = {};
    const violations: RuleViolationCode[] = [];

    // Get lock info for all players
    for (const entry of entries) {
      if (!entry.player_id) continue;

      const lockInfo = await this.getPlayerLockInfo(
        entry.player_id,
        date_local,
        timezone_iana
      );

      lock_infos[entry.player_id] = lockInfo;

      // Reject if any player has UNKNOWN lock state
      if (lockInfo.lock_state === LockState.UNKNOWN) {
        violations.push(RuleViolationCode.PROVIDER_DATA_STALE);
      }

      // Reject if any player is LOCKED (can't modify lineup with locked players)
      if (lockInfo.lock_state === LockState.LOCKED) {
        violations.push(RuleViolationCode.LOCKED_PLAYER_MOVE_DISALLOWED);
      }
    }

    return {
      allowed: violations.length === 0,
      violations: Array.from(new Set(violations)), // dedupe
      lock_infos
    };
  }

  /**
   * Check if date is in valid lineup edit range
   * Per spec:
   * - Edit allowed: [today_local, today_local + 30 days]
   * - View allowed: [today_local - 7 days, today_local + 30 days]
   */
  public validateLineupDateRange(
    date_local: string,
    timezone_iana: string,
    operation: 'view' | 'edit'
  ): {
    allowed: boolean;
    violation: RuleViolationCode | null;
  } {
    const today = this.getCurrentDateLocal(timezone_iana);
    const todayDate = new Date(today);
    const requestedDate = new Date(date_local);

    const daysDiff = Math.floor(
      (requestedDate.getTime() - todayDate.getTime()) / (1000 * 60 * 60 * 24)
    );

    if (operation === 'view') {
      // View range: -7 to +30 days
      if (daysDiff < -7 || daysDiff > 30) {
        return {
          allowed: false,
          violation: RuleViolationCode.LINEUP_DATE_OUT_OF_RANGE
        };
      }
    } else {
      // Edit range: 0 to +30 days
      if (daysDiff < 0) {
        return {
          allowed: false,
          violation: RuleViolationCode.LINEUP_DATE_IN_PAST_READONLY
        };
      }
      if (daysDiff > 30) {
        return {
          allowed: false,
          violation: RuleViolationCode.LINEUP_DATE_OUT_OF_RANGE
        };
      }
    }

    return { allowed: true, violation: null };
  }

  // ==========================================================================
  // HELPERS
  // ==========================================================================

  private getCurrentDateLocal(timezone_iana: string): string {
    // Get current date in league timezone
    // In production, use proper timezone library (date-fns-tz, luxon, etc.)
    const now = new Date();
    return now.toISOString().split('T')[0]; // YYYY-MM-DD (simplified)
  }

  private getNextDateLocal(date_local: string): string {
    const date = new Date(date_local);
    date.setDate(date.getDate() + 1);
    return date.toISOString().split('T')[0];
  }
}

// Singleton instance
export const lockEnforcer = new LockEnforcer();
