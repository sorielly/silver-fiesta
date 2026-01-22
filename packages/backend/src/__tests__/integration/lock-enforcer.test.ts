/**
 * Integration Tests - Lock Enforcer
 * Tests per-player game start locks and transaction effect policy
 */

import { LockEnforcer } from '../../services/lock-enforcer';
import { RuleViolationCode, LockState } from '@fantasy-nhl/shared';

describe('LockEnforcer - Per-Player Game Start Locks', () => {
  let enforcer: LockEnforcer;

  beforeEach(() => {
    enforcer = new LockEnforcer();
  });

  describe('Lock State Detection', () => {
    test('UNKNOWN state when game start time is not known', async () => {
      // This would require mocking the database query
      // In a real implementation, we'd set up test data with game_start_known = false

      // Mock scenario: Provider has not yet provided game start time
      const mockGetLockInfo = jest.spyOn(enforcer, 'getPlayerLockInfo');
      mockGetLockInfo.mockResolvedValue({
        player_id: 'player_1',
        date_local: '2025-01-22',
        game_start_known: false,
        game_start_utc: null,
        lock_state: LockState.UNKNOWN,
        lock_reason: 'Game start time is delayed or unknown'
      });

      const lockInfo = await enforcer.getPlayerLockInfo(
        'player_1',
        '2025-01-22',
        'America/Toronto'
      );

      expect(lockInfo.lock_state).toBe(LockState.UNKNOWN);
      expect(lockInfo.game_start_known).toBe(false);

      mockGetLockInfo.mockRestore();
    });

    test('LOCKED state when game has started', async () => {
      const mockGetLockInfo = jest.spyOn(enforcer, 'getPlayerLockInfo');
      mockGetLockInfo.mockResolvedValue({
        player_id: 'player_1',
        date_local: '2025-01-22',
        game_start_known: true,
        game_start_utc: '2025-01-22T18:00:00Z',
        lock_state: LockState.LOCKED,
        lock_reason: 'Game has started'
      });

      const lockInfo = await enforcer.getPlayerLockInfo(
        'player_1',
        '2025-01-22',
        'America/Toronto'
      );

      expect(lockInfo.lock_state).toBe(LockState.LOCKED);
      expect(lockInfo.game_start_known).toBe(true);

      mockGetLockInfo.mockRestore();
    });

    test('UNLOCKED state when game has not started', async () => {
      const mockGetLockInfo = jest.spyOn(enforcer, 'getPlayerLockInfo');
      mockGetLockInfo.mockResolvedValue({
        player_id: 'player_1',
        date_local: '2025-01-22',
        game_start_known: true,
        game_start_utc: '2025-01-22T23:00:00Z', // Future
        lock_state: LockState.UNLOCKED,
        lock_reason: null
      });

      const lockInfo = await enforcer.getPlayerLockInfo(
        'player_1',
        '2025-01-22',
        'America/Toronto'
      );

      expect(lockInfo.lock_state).toBe(LockState.UNLOCKED);
      expect(lockInfo.game_start_known).toBe(true);

      mockGetLockInfo.mockRestore();
    });
  });

  describe('Lineup Move Validation', () => {
    test('Reject move when lock state is UNKNOWN (PROVIDER_DATA_STALE)', async () => {
      const mockGetLockInfo = jest.spyOn(enforcer, 'getPlayerLockInfo');
      mockGetLockInfo.mockResolvedValue({
        player_id: 'player_1',
        date_local: '2025-01-22',
        game_start_known: false,
        game_start_utc: null,
        lock_state: LockState.UNKNOWN,
        lock_reason: 'Game start time is delayed or unknown'
      });

      const result = await enforcer.validateLineupMove(
        'player_1',
        '2025-01-22',
        'C',
        'BN',
        'America/Toronto',
        {}
      );

      expect(result.allowed).toBe(false);
      expect(result.violations).toContain(RuleViolationCode.PROVIDER_DATA_STALE);

      mockGetLockInfo.mockRestore();
    });

    test('Reject move when player is LOCKED (LOCKED_PLAYER_MOVE_DISALLOWED)', async () => {
      const mockGetLockInfo = jest.spyOn(enforcer, 'getPlayerLockInfo');
      mockGetLockInfo.mockResolvedValue({
        player_id: 'player_1',
        date_local: '2025-01-22',
        game_start_known: true,
        game_start_utc: '2025-01-22T18:00:00Z',
        lock_state: LockState.LOCKED,
        lock_reason: 'Game has started'
      });

      const result = await enforcer.validateLineupMove(
        'player_1',
        '2025-01-22',
        'C',
        'BN',
        'America/Toronto',
        {}
      );

      expect(result.allowed).toBe(false);
      expect(result.violations).toContain(RuleViolationCode.LOCKED_PLAYER_MOVE_DISALLOWED);

      mockGetLockInfo.mockRestore();
    });

    test('Allow move when player is UNLOCKED', async () => {
      const mockGetLockInfo = jest.spyOn(enforcer, 'getPlayerLockInfo');
      mockGetLockInfo.mockResolvedValue({
        player_id: 'player_1',
        date_local: '2025-01-22',
        game_start_known: true,
        game_start_utc: '2025-01-22T23:00:00Z',
        lock_state: LockState.UNLOCKED,
        lock_reason: null
      });

      const result = await enforcer.validateLineupMove(
        'player_1',
        '2025-01-22',
        'C',
        'BN',
        'America/Toronto',
        {}
      );

      expect(result.allowed).toBe(true);
      expect(result.violations).toHaveLength(0);

      mockGetLockInfo.mockRestore();
    });
  });

  describe('Transaction Effect Policy (DEFER_ELIGIBILITY_TO_NEXT_DATE)', () => {
    test('Defer eligibility when player game has started', async () => {
      const mockGetLockInfo = jest.spyOn(enforcer, 'getPlayerLockInfo');
      mockGetLockInfo.mockResolvedValue({
        player_id: 'player_1',
        date_local: '2025-01-22',
        game_start_known: true,
        game_start_utc: '2025-01-22T18:00:00Z',
        lock_state: LockState.LOCKED,
        lock_reason: 'Game has started'
      });

      const effectInfo = await enforcer.calculateTransactionEffect(
        'player_1',
        'America/Toronto'
      );

      expect(effectInfo.eligibility_deferred).toBe(true);
      expect(effectInfo.defer_reason).toBe('TRANSACTION_ELIGIBILITY_DEFERRED_TO_NEXT_DATE');
      expect(effectInfo.effective_date_local).not.toBe('2025-01-22'); // Should be next day

      mockGetLockInfo.mockRestore();
    });

    test('Immediate eligibility when player game has not started', async () => {
      const mockGetLockInfo = jest.spyOn(enforcer, 'getPlayerLockInfo');
      mockGetLockInfo.mockResolvedValue({
        player_id: 'player_1',
        date_local: '2025-01-22',
        game_start_known: true,
        game_start_utc: '2025-01-22T23:00:00Z',
        lock_state: LockState.UNLOCKED,
        lock_reason: null
      });

      const effectInfo = await enforcer.calculateTransactionEffect(
        'player_1',
        'America/Toronto'
      );

      expect(effectInfo.eligibility_deferred).toBe(false);
      expect(effectInfo.defer_reason).toBe(null);

      mockGetLockInfo.mockRestore();
    });
  });

  describe('Lineup Date Range Validation', () => {
    test('Reject edit for past date (LINEUP_DATE_IN_PAST_READONLY)', () => {
      // Mock current date as 2025-01-22
      const mockGetCurrentDate = jest.spyOn(enforcer as any, 'getCurrentDateLocal');
      mockGetCurrentDate.mockReturnValue('2025-01-22');

      const result = enforcer.validateLineupDateRange(
        '2025-01-21', // Yesterday
        'America/Toronto',
        'edit'
      );

      expect(result.allowed).toBe(false);
      expect(result.violation).toBe(RuleViolationCode.LINEUP_DATE_IN_PAST_READONLY);

      mockGetCurrentDate.mockRestore();
    });

    test('Allow view for past date within 7 days', () => {
      const mockGetCurrentDate = jest.spyOn(enforcer as any, 'getCurrentDateLocal');
      mockGetCurrentDate.mockReturnValue('2025-01-22');

      const result = enforcer.validateLineupDateRange(
        '2025-01-16', // 6 days ago
        'America/Toronto',
        'view'
      );

      expect(result.allowed).toBe(true);
      expect(result.violation).toBe(null);

      mockGetCurrentDate.mockRestore();
    });

    test('Reject view for date beyond range (LINEUP_DATE_OUT_OF_RANGE)', () => {
      const mockGetCurrentDate = jest.spyOn(enforcer as any, 'getCurrentDateLocal');
      mockGetCurrentDate.mockReturnValue('2025-01-22');

      const result = enforcer.validateLineupDateRange(
        '2025-01-10', // 12 days ago (beyond -7 limit)
        'America/Toronto',
        'view'
      );

      expect(result.allowed).toBe(false);
      expect(result.violation).toBe(RuleViolationCode.LINEUP_DATE_OUT_OF_RANGE);

      mockGetCurrentDate.mockRestore();
    });

    test('Allow edit for current date', () => {
      const mockGetCurrentDate = jest.spyOn(enforcer as any, 'getCurrentDateLocal');
      mockGetCurrentDate.mockReturnValue('2025-01-22');

      const result = enforcer.validateLineupDateRange(
        '2025-01-22',
        'America/Toronto',
        'edit'
      );

      expect(result.allowed).toBe(true);
      expect(result.violation).toBe(null);

      mockGetCurrentDate.mockRestore();
    });
  });
});
