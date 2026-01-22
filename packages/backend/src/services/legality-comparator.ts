/**
 * Legality Comparator Service v1.6.5
 * Implements deterministic legality checking with strict improvement rule
 *
 * Per spec section 13:
 * - Every roster-affecting mutation must make roster fully legal (score = 0)
 *   OR strictly improve legality_score (score_new < score_old)
 * - Otherwise reject with 422 RULE_VIOLATION
 */

import {
  RuleViolationCode,
  LegalityViolation,
  LegalityReport,
  LEGALITY_WEIGHTS,
  calculateLegalityScore,
  isStrictImprovementAllowed,
  SlotType,
  InjuryStatus
} from '@fantasy-nhl/shared';

// ============================================================================
// TYPES
// ============================================================================

export interface RosterState {
  league_id: string;
  team_id: string;
  settings: LeagueSettings;
  slots: RosterSlot[];
}

export interface RosterSlot {
  slot_type: string;
  index: number | null;
  player_id: string | null;
  player?: PlayerInfo;
}

export interface PlayerInfo {
  player_id: string;
  positions: string[]; // Eligible positions
  injury_status: InjuryStatus;
  nhl_games_played: number;
  is_goalie: boolean;
}

export interface LeagueSettings {
  slot_types_enabled: Record<string, boolean>;
  slot_counts: Record<string, number>;
  farm: {
    enabled: boolean;
    nhl_games_played_max: number;
    enforcement: 'SOFT';
  };
}

// ============================================================================
// CORE LEGALITY CHECKER
// ============================================================================

export class LegalityComparator {
  /**
   * Evaluate legality of a roster state
   * Returns violations with counts and computed score
   */
  public evaluateLegality(state: RosterState): LegalityReport {
    const violations: LegalityViolation[] = [];

    // 1. Check slot over-capacity
    violations.push(...this.checkSlotCapacity(state));

    // 2. Check duplicate players
    violations.push(...this.checkDuplicatePlayers(state));

    // 3. Check slot eligibility mismatches
    violations.push(...this.checkSlotEligibility(state));

    // 4. Check injury slot rules
    violations.push(...this.checkInjurySlots(state));

    // 5. Check NA slot rules
    violations.push(...this.checkNASlots(state));

    // 6. Check farm eligibility (SOFT enforcement)
    violations.push(...this.checkFarmEligibility(state));

    // 7. Check required slots (at least one goalie, one skater starting)
    violations.push(...this.checkRequiredSlots(state));

    const legality_score = calculateLegalityScore(violations);

    return {
      is_legal: legality_score === 0,
      legality_score,
      violations
    };
  }

  /**
   * Validate a mutation using the strict improvement rule
   * Returns true if mutation is allowed, false otherwise
   */
  public validateMutation(
    before: RosterState,
    after: RosterState
  ): {
    allowed: boolean;
    violations: RuleViolationCode[];
    scoreBefore: number;
    scoreAfter: number;
  } {
    const reportBefore = this.evaluateLegality(before);
    const reportAfter = this.evaluateLegality(after);

    const allowed = isStrictImprovementAllowed(
      reportBefore.legality_score,
      reportAfter.legality_score
    );

    const violations: RuleViolationCode[] = [];
    if (!allowed) {
      // If not allowed, include violation codes from after state
      violations.push(...reportAfter.violations.map(v => v.type));
    }

    return {
      allowed,
      violations,
      scoreBefore: reportBefore.legality_score,
      scoreAfter: reportAfter.legality_score
    };
  }

  // ==========================================================================
  // VIOLATION CHECKERS (DETERMINISTIC)
  // ==========================================================================

  private checkSlotCapacity(state: RosterState): LegalityViolation[] {
    const violations: LegalityViolation[] = [];
    const slotCounts: Record<string, number> = {};

    // Count players in each slot type
    for (const slot of state.slots) {
      if (slot.player_id) {
        const key = slot.slot_type;
        slotCounts[key] = (slotCounts[key] || 0) + 1;
      }
    }

    // Compare to allowed counts
    for (const [slotType, currentCount] of Object.entries(slotCounts)) {
      const maxAllowed = state.settings.slot_counts[slotType] || 0;
      if (currentCount > maxAllowed) {
        violations.push({
          type: RuleViolationCode.SLOT_OVER_CAPACITY,
          count: currentCount - maxAllowed,
          details: { slot_type: slotType, current: currentCount, max: maxAllowed }
        });
      }
    }

    return violations;
  }

  private checkDuplicatePlayers(state: RosterState): LegalityViolation[] {
    const violations: LegalityViolation[] = [];
    const seen = new Set<string>();
    let duplicateCount = 0;

    for (const slot of state.slots) {
      if (slot.player_id) {
        if (seen.has(slot.player_id)) {
          duplicateCount++;
        } else {
          seen.add(slot.player_id);
        }
      }
    }

    if (duplicateCount > 0) {
      violations.push({
        type: RuleViolationCode.DUPLICATE_PLAYER_PRESENT,
        count: duplicateCount
      });
    }

    return violations;
  }

  private checkSlotEligibility(state: RosterState): LegalityViolation[] {
    const violations: LegalityViolation[] = [];
    let mismatchCount = 0;

    for (const slot of state.slots) {
      if (slot.player_id && slot.player) {
        // Skip bench and reserve slots (always eligible)
        if (['BN', 'IR', 'IR_PLUS', 'NA', 'FARM'].includes(slot.slot_type)) {
          continue;
        }

        const eligible = this.isPlayerEligibleForSlot(
          slot.player,
          slot.slot_type
        );

        if (!eligible) {
          mismatchCount++;
        }
      }
    }

    if (mismatchCount > 0) {
      violations.push({
        type: RuleViolationCode.SLOT_ELIGIBILITY_MISMATCH,
        count: mismatchCount
      });
    }

    return violations;
  }

  private checkInjurySlots(state: RosterState): LegalityViolation[] {
    const violations: LegalityViolation[] = [];
    let irMismatchCount = 0;
    let irPlusMismatchCount = 0;

    for (const slot of state.slots) {
      if (!slot.player_id || !slot.player) continue;

      if (slot.slot_type === 'IR') {
        // IR slot only accepts IR status
        if (slot.player.injury_status !== InjuryStatus.IR) {
          irMismatchCount++;
        }
      } else if (slot.slot_type === 'IR_PLUS') {
        // IR+ accepts IR, OUT, DTD
        const validStatuses = [InjuryStatus.IR, InjuryStatus.OUT, InjuryStatus.DTD];
        if (!validStatuses.includes(slot.player.injury_status)) {
          irPlusMismatchCount++;
        }
      }
    }

    if (irMismatchCount > 0) {
      violations.push({
        type: RuleViolationCode.INJURY_SLOT_NOT_ELIGIBLE,
        count: irMismatchCount,
        details: { slot_type: 'IR' }
      });
    }

    if (irPlusMismatchCount > 0) {
      violations.push({
        type: RuleViolationCode.INJURY_SLOT_NOT_ELIGIBLE,
        count: irPlusMismatchCount,
        details: { slot_type: 'IR_PLUS' }
      });
    }

    return violations;
  }

  private checkNASlots(state: RosterState): LegalityViolation[] {
    const violations: LegalityViolation[] = [];
    let naViolationCount = 0;

    for (const slot of state.slots) {
      if (!slot.player_id || !slot.player) continue;

      if (slot.slot_type === 'NA') {
        // NA slot only accepts NA status
        if (slot.player.injury_status !== InjuryStatus.NA) {
          naViolationCount++;
        }
      }
    }

    if (naViolationCount > 0) {
      violations.push({
        type: RuleViolationCode.NA_SLOT_NOT_ELIGIBLE,
        count: naViolationCount
      });
    }

    return violations;
  }

  private checkFarmEligibility(state: RosterState): LegalityViolation[] {
    const violations: LegalityViolation[] = [];

    if (!state.settings.farm.enabled) {
      return violations;
    }

    // SOFT enforcement: count ineligible FARM players as violations
    // but don't block mutations that improve overall legality
    let ineligibleCount = 0;

    for (const slot of state.slots) {
      if (!slot.player_id || !slot.player) continue;

      if (slot.slot_type === 'FARM') {
        const maxGames = state.settings.farm.nhl_games_played_max;
        if (slot.player.nhl_games_played > maxGames) {
          ineligibleCount++;
        }
      }
    }

    if (ineligibleCount > 0) {
      violations.push({
        type: RuleViolationCode.FARM_INELIGIBLE_PRESENT,
        count: ineligibleCount,
        details: { max_games: state.settings.farm.nhl_games_played_max }
      });
    }

    return violations;
  }

  private checkRequiredSlots(state: RosterState): LegalityViolation[] {
    const violations: LegalityViolation[] = [];

    // Count starting goalies and skaters
    let hasStartingGoalie = false;
    let hasStartingSkater = false;

    for (const slot of state.slots) {
      if (!slot.player_id || !slot.player) continue;

      // Skip non-starting slots
      if (['BN', 'IR', 'IR_PLUS', 'NA', 'FARM'].includes(slot.slot_type)) {
        continue;
      }

      if (slot.slot_type === 'G') {
        hasStartingGoalie = true;
      } else {
        hasStartingSkater = true;
      }
    }

    if (!hasStartingGoalie && state.settings.slot_counts['G'] > 0) {
      violations.push({
        type: RuleViolationCode.GOALIE_SLOT_REQUIRED_MISSING,
        count: 1
      });
    }

    if (!hasStartingSkater) {
      violations.push({
        type: RuleViolationCode.STARTING_SKATER_SLOT_REQUIRED_MISSING,
        count: 1
      });
    }

    return violations;
  }

  // ==========================================================================
  // HELPERS
  // ==========================================================================

  private isPlayerEligibleForSlot(player: PlayerInfo, slotType: string): boolean {
    // Goalie slot
    if (slotType === 'G') {
      return player.is_goalie;
    }

    // Skater slots
    const positions = player.positions;

    // Exact position match
    if (positions.includes(slotType)) {
      return true;
    }

    // W accepts LW or RW
    if (slotType === 'W' && (positions.includes('LW') || positions.includes('RW'))) {
      return true;
    }

    // F accepts C, LW, or RW
    if (slotType === 'F' && (positions.includes('C') || positions.includes('LW') || positions.includes('RW'))) {
      return true;
    }

    // UTIL accepts any skater
    if (slotType === 'UTIL' && !player.is_goalie) {
      return true;
    }

    return false;
  }
}

// Singleton instance
export const legalityComparator = new LegalityComparator();
