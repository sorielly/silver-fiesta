/**
 * Integration Tests - Legality Comparator
 * Tests the deterministic legality checking and strict improvement rule
 */

import { LegalityComparator, RosterState } from '../../services/legality-comparator';
import { RuleViolationCode, InjuryStatus } from '@fantasy-nhl/shared';

describe('LegalityComparator - Strict Improvement Rule', () => {
  let comparator: LegalityComparator;

  beforeEach(() => {
    comparator = new LegalityComparator();
  });

  const mockSettings = {
    slot_types_enabled: {
      C: true,
      LW: true,
      RW: true,
      D: true,
      G: true,
      BN: true,
      IR: true,
      FARM: true
    },
    slot_counts: {
      C: 2,
      LW: 2,
      RW: 2,
      D: 4,
      G: 2,
      BN: 5,
      IR: 2,
      FARM: 3
    },
    farm: {
      enabled: true,
      nhl_games_played_max: 69,
      enforcement: 'SOFT' as const
    }
  };

  test('Legal roster has score 0', () => {
    const state: RosterState = {
      league_id: 'league_1',
      team_id: 'team_1',
      settings: mockSettings,
      slots: [
        {
          slot_type: 'C',
          index: 0,
          player_id: 'player_1',
          player: {
            player_id: 'player_1',
            positions: ['C'],
            injury_status: InjuryStatus.ACTIVE,
            nhl_games_played: 50,
            is_goalie: false
          }
        },
        {
          slot_type: 'G',
          index: 0,
          player_id: 'player_2',
          player: {
            player_id: 'player_2',
            positions: ['G'],
            injury_status: InjuryStatus.ACTIVE,
            nhl_games_played: 60,
            is_goalie: true
          }
        }
      ]
    };

    const report = comparator.evaluateLegality(state);

    expect(report.is_legal).toBe(true);
    expect(report.legality_score).toBe(0);
    expect(report.violations).toHaveLength(0);
  });

  test('Slot over-capacity violation detected', () => {
    const state: RosterState = {
      league_id: 'league_1',
      team_id: 'team_1',
      settings: mockSettings,
      slots: [
        { slot_type: 'C', index: 0, player_id: 'p1', player: { player_id: 'p1', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: false } },
        { slot_type: 'C', index: 1, player_id: 'p2', player: { player_id: 'p2', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: false } },
        { slot_type: 'C', index: 2, player_id: 'p3', player: { player_id: 'p3', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: false } }, // Over capacity (max 2)
        { slot_type: 'G', index: 0, player_id: 'p4', player: { player_id: 'p4', positions: ['G'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: true } }
      ]
    };

    const report = comparator.evaluateLegality(state);

    expect(report.is_legal).toBe(false);
    expect(report.legality_score).toBeGreaterThan(0);
    expect(report.violations).toContainEqual(
      expect.objectContaining({
        type: RuleViolationCode.SLOT_OVER_CAPACITY,
        count: 1
      })
    );
  });

  test('Duplicate player violation detected', () => {
    const state: RosterState = {
      league_id: 'league_1',
      team_id: 'team_1',
      settings: mockSettings,
      slots: [
        { slot_type: 'C', index: 0, player_id: 'player_1', player: { player_id: 'player_1', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: false } },
        { slot_type: 'LW', index: 0, player_id: 'player_1', player: { player_id: 'player_1', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: false } }, // Duplicate
        { slot_type: 'G', index: 0, player_id: 'player_2', player: { player_id: 'player_2', positions: ['G'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: true } }
      ]
    };

    const report = comparator.evaluateLegality(state);

    expect(report.is_legal).toBe(false);
    expect(report.violations).toContainEqual(
      expect.objectContaining({
        type: RuleViolationCode.DUPLICATE_PLAYER_PRESENT,
        count: 1
      })
    );
  });

  test('Farm SOFT enforcement: ineligible player contributes to score', () => {
    const state: RosterState = {
      league_id: 'league_1',
      team_id: 'team_1',
      settings: mockSettings,
      slots: [
        { slot_type: 'C', index: 0, player_id: 'p1', player: { player_id: 'p1', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: false } },
        { slot_type: 'G', index: 0, player_id: 'p2', player: { player_id: 'p2', positions: ['G'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: true } },
        {
          slot_type: 'FARM',
          index: 0,
          player_id: 'p3',
          player: {
            player_id: 'p3',
            positions: ['C'],
            injury_status: InjuryStatus.ACTIVE,
            nhl_games_played: 75, // Over 69 limit - ineligible
            is_goalie: false
          }
        }
      ]
    };

    const report = comparator.evaluateLegality(state);

    expect(report.is_legal).toBe(false);
    expect(report.violations).toContainEqual(
      expect.objectContaining({
        type: RuleViolationCode.FARM_INELIGIBLE_PRESENT,
        count: 1
      })
    );
  });

  test('Strict improvement rule: reject non-improving mutation', () => {
    const before: RosterState = {
      league_id: 'league_1',
      team_id: 'team_1',
      settings: mockSettings,
      slots: [
        { slot_type: 'C', index: 0, player_id: 'p1', player: { player_id: 'p1', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: false } },
        { slot_type: 'G', index: 0, player_id: 'p2', player: { player_id: 'p2', positions: ['G'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: true } },
        {
          slot_type: 'FARM',
          index: 0,
          player_id: 'p3',
          player: { player_id: 'p3', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 75, is_goalie: false } // 1 farm violation
        }
      ]
    };

    const after: RosterState = {
      ...before,
      slots: [
        { slot_type: 'C', index: 0, player_id: 'p1', player: { player_id: 'p1', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: false } },
        { slot_type: 'G', index: 0, player_id: 'p2', player: { player_id: 'p2', positions: ['G'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: true } },
        {
          slot_type: 'FARM',
          index: 0,
          player_id: 'p3',
          player: { player_id: 'p3', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 75, is_goalie: false }
        },
        {
          slot_type: 'FARM',
          index: 1,
          player_id: 'p4',
          player: { player_id: 'p4', positions: ['LW'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 80, is_goalie: false } // Adding another ineligible farm player
        }
      ]
    };

    const result = comparator.validateMutation(before, after);

    expect(result.allowed).toBe(false);
    expect(result.scoreAfter).toBeGreaterThan(result.scoreBefore);
  });

  test('Strict improvement rule: allow improving mutation', () => {
    const before: RosterState = {
      league_id: 'league_1',
      team_id: 'team_1',
      settings: mockSettings,
      slots: [
        { slot_type: 'C', index: 0, player_id: 'p1', player: { player_id: 'p1', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: false } },
        { slot_type: 'G', index: 0, player_id: 'p2', player: { player_id: 'p2', positions: ['G'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: true } },
        {
          slot_type: 'FARM',
          index: 0,
          player_id: 'p3',
          player: { player_id: 'p3', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 75, is_goalie: false } // 1 farm violation
        }
      ]
    };

    const after: RosterState = {
      ...before,
      slots: [
        { slot_type: 'C', index: 0, player_id: 'p1', player: { player_id: 'p1', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: false } },
        { slot_type: 'G', index: 0, player_id: 'p2', player: { player_id: 'p2', positions: ['G'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 50, is_goalie: true } },
        {
          slot_type: 'BN',
          index: 0,
          player_id: 'p3',
          player: { player_id: 'p3', positions: ['C'], injury_status: InjuryStatus.ACTIVE, nhl_games_played: 75, is_goalie: false } // Moved to BN - removes farm violation
        }
      ]
    };

    const result = comparator.validateMutation(before, after);

    expect(result.allowed).toBe(true);
    expect(result.scoreAfter).toBeLessThan(result.scoreBefore);
  });
});
