// Core domain types for Fantasy NHL Dynasty App v1.6.5

// ============================================================================
// ENUMS AND CONSTANTS
// ============================================================================

export enum SlotType {
  // Skater positions
  C = 'C',
  LW = 'LW',
  RW = 'RW',
  W = 'W',
  F = 'F',
  D = 'D',
  UTIL = 'UTIL',
  // Goalie
  G = 'G',
  // Bench and reserve
  BN = 'BN',
  IR = 'IR',
  IR_PLUS = 'IR_PLUS',
  NA = 'NA',
  FARM = 'FARM'
}

export enum InjuryStatus {
  ACTIVE = 'ACTIVE',
  DTD = 'DTD',
  OUT = 'OUT',
  IR = 'IR',
  NA = 'NA'
}

export enum LockState {
  UNLOCKED = 'UNLOCKED',
  LOCKED = 'LOCKED',
  UNKNOWN = 'UNKNOWN'
}

export enum RosterPool {
  ACTIVE_POOL = 'ACTIVE_POOL',
  BENCH_POOL = 'BENCH_POOL',
  IR_POOL = 'IR_POOL',
  IR_PLUS_POOL = 'IR_PLUS_POOL',
  NA_POOL = 'NA_POOL',
  FARM_POOL = 'FARM_POOL'
}

export enum TradeStatus {
  PROPOSED = 'PROPOSED',
  ACCEPTED = 'ACCEPTED',
  PENDING_REVIEW = 'PENDING_REVIEW',
  PROCESSED = 'PROCESSED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED'
}

export enum DraftStatus {
  CREATED = 'CREATED',
  IN_PROGRESS = 'IN_PROGRESS',
  PAUSED = 'PAUSED',
  COMPLETED = 'COMPLETED'
}

export enum RuleViolationCode {
  LOCKED_PLAYER_MOVE_DISALLOWED = 'LOCKED_PLAYER_MOVE_DISALLOWED',
  ROSTER_TRANSACTION_LOCKED_FOR_DATE = 'ROSTER_TRANSACTION_LOCKED_FOR_DATE',
  CANNOT_MAKE_PLAYER_ELIGIBLE_FOR_STARTED_GAME = 'CANNOT_MAKE_PLAYER_ELIGIBLE_FOR_STARTED_GAME',
  TRANSACTION_ELIGIBILITY_DEFERRED_TO_NEXT_DATE = 'TRANSACTION_ELIGIBILITY_DEFERRED_TO_NEXT_DATE',
  SLOT_OVER_CAPACITY = 'SLOT_OVER_CAPACITY',
  SLOT_ELIGIBILITY_MISMATCH = 'SLOT_ELIGIBILITY_MISMATCH',
  INJURY_SLOT_NOT_ELIGIBLE = 'INJURY_SLOT_NOT_ELIGIBLE',
  NA_SLOT_NOT_ELIGIBLE = 'NA_SLOT_NOT_ELIGIBLE',
  FARM_INELIGIBLE_PRESENT = 'FARM_INELIGIBLE_PRESENT',
  ROSTER_FULL_REQUIRES_DROP = 'ROSTER_FULL_REQUIRES_DROP',
  TRADE_MAKES_ROSTER_ILLEGAL = 'TRADE_MAKES_ROSTER_ILLEGAL',
  WAIVER_CLAIM_MAKES_ROSTER_ILLEGAL = 'WAIVER_CLAIM_MAKES_ROSTER_ILLEGAL',
  ASSET_UNAVAILABLE = 'ASSET_UNAVAILABLE',
  NOT_YOUR_TURN = 'NOT_YOUR_TURN',
  PLAYER_ALREADY_DRAFTED = 'PLAYER_ALREADY_DRAFTED',
  LINEUP_DATE_OUT_OF_RANGE = 'LINEUP_DATE_OUT_OF_RANGE',
  LINEUP_DATE_IN_PAST_READONLY = 'LINEUP_DATE_IN_PAST_READONLY',
  LEAGUE_FULL = 'LEAGUE_FULL',
  INVITE_INVALID = 'INVITE_INVALID',
  INVITE_EXPIRED = 'INVITE_EXPIRED',
  ELIGIBILITY_OVERRIDE_FORBIDDEN = 'ELIGIBILITY_OVERRIDE_FORBIDDEN',
  LOCK_OVERRIDE_FORBIDDEN = 'LOCK_OVERRIDE_FORBIDDEN',
  PROVIDER_DATA_STALE = 'PROVIDER_DATA_STALE',
  DUPLICATE_PLAYER_PRESENT = 'DUPLICATE_PLAYER_PRESENT',
  GOALIE_SLOT_REQUIRED_MISSING = 'GOALIE_SLOT_REQUIRED_MISSING',
  STARTING_SKATER_SLOT_REQUIRED_MISSING = 'STARTING_SKATER_SLOT_REQUIRED_MISSING',
  INVALID_REQUEST = 'INVALID_REQUEST'
}

// ============================================================================
// API REQUEST/RESPONSE TYPES
// ============================================================================

export interface MutationResponse {
  result: 'SUCCESS' | 'REJECTED';
  effective_date_local: string; // YYYY-MM-DD
  eligibility_deferred: boolean;
  defer_reason: string | null;
  league_event_id: string;
  state: Record<string, unknown>;
  violations?: RuleViolationCode[];
}

export interface StandardSuccessResponse {
  ok: boolean;
}

export interface ApiError {
  status: number;
  code: string;
  message: string;
  violations?: RuleViolationCode[];
  details?: Record<string, unknown>;
}

// ============================================================================
// AUTH
// ============================================================================

export interface AuthLoginRequest {
  email: string;
  password: string;
}

export interface AuthSignupRequest {
  email: string;
  password: string;
  display_name: string;
}

export interface AuthSessionResponse {
  user_id: string | null;
  session_valid: boolean;
}

export interface AuthLoginResponse {
  user_id: string;
  access_token: string;
  refresh_token: string;
  expires_at_utc: string;
}

export interface AuthSignupResponse {
  user_id: string;
  access_token: string;
  refresh_token: string;
  expires_at_utc: string;
}

// ============================================================================
// LEAGUE
// ============================================================================

export interface LeagueCreateRequest {
  name: string;
  team_count: number;
  timezone_iana: string;
  slot_types_enabled: Record<string, boolean>;
  slot_counts: Record<string, number>;
  scoring: ScoringSettings;
  locks: LockSettings;
  waivers: WaiverSettings;
  trades: TradeSettings;
  drafts: DraftSettings;
  matchups: MatchupSettings;
  farm?: FarmSettings;
}

export interface ScoringSettings {
  preset: string;
  skater: Record<string, number>;
  goalie: Record<string, number>;
  shootout_rules: {
    count_shootout_goals_as_goals: boolean;
    count_shootout_assists_as_assists: boolean;
  };
}

export interface LockSettings {
  lineup_lock: {
    mode: 'PER_PLAYER_GAME_START';
    strict_slot_lock: boolean;
  };
  roster_lock: {
    mode: 'PER_PLAYER_GAME_START';
    transaction_effect_policy: 'DEFER_ELIGIBILITY_TO_NEXT_DATE' | 'REJECT_IF_STARTED';
  };
}

export interface WaiverSettings {
  type: 'ROLLING_DAILY_PROCESS';
  process_time_local: string; // HH:MM
  waiver_days: number;
  priority_init: 'RANDOM';
  priority_rule: 'MOVE_TO_END_ON_WIN';
}

export interface TradeSettings {
  review_enabled: boolean;
  auto_approve_after_hours: number;
}

export interface DraftSettings {
  startup: DraftConfig;
  rookie: DraftConfig;
}

export interface DraftConfig {
  type: 'STARTUP' | 'ROOKIE';
  format: 'SNAKE' | 'LINEAR';
  order_policy: 'RANDOM' | 'REVERSE_STANDINGS';
  rounds: number;
  seconds_per_pick: number;
  allow_autopick?: boolean;
  autopick_strategy_default?: 'BEST_RANKED_AVAILABLE';
}

export interface MatchupSettings {
  policy: {
    week_start_day_local: string;
    week_end_day_local: string;
    include_playoffs: boolean;
    tiebreaker_policy: 'ALLOW_TIES' | 'MOST_POINTS_BENCH_EXCLUDED';
    postponed_game_policy: 'SCORED_WHEN_PLAYED_IN_MATCHUP_WEEK_BY_GAME_DATE_LOCAL';
  };
}

export interface FarmSettings {
  enabled: boolean;
  nhl_games_played_max: number;
  enforcement: 'SOFT';
}

export interface LeagueCreateResponse {
  league_id: string;
  settings_version_id: string;
  created_at_utc: string;
}

// ============================================================================
// LINEUP
// ============================================================================

export interface LineupSlot {
  slot: string;
  index: number | null;
  player_id: string | null;
  player_name: string | null;
  eligible_positions: string[];
  injury_status: InjuryStatus | null;
  game_start_known: boolean;
  game_start_utc: string | null;
  lock_state: LockState;
  lock_reason: string | null;
  opponent: string | null;
  is_goalie_confirmed_starter: boolean | null;
}

export interface LineupGetResponse {
  league_id: string;
  team_id: string;
  date_local: string;
  slots: LineupSlot[];
}

export interface LineupSetRequest {
  entries: {
    slot: string;
    index: number | null;
    player_id: string | null;
  }[];
}

export interface LineupMoveRequest {
  move: {
    player_id: string;
    from_slot: string;
    to_slot: string;
    from_index: number | null;
    to_index: number | null;
  };
}

// ============================================================================
// ROSTER
// ============================================================================

export interface RosterMoveRequest {
  player_id: string;
  from_pool: RosterPool;
  to_pool: RosterPool;
}

export interface FAAddRequest {
  player_id: string;
  target_pool: RosterPool;
}

export interface DropRequest {
  player_id: string;
  from_pool: RosterPool;
}

export interface AddDropRequest {
  add_player_id: string;
  drop_player_id: string;
  add_target_pool: RosterPool;
  drop_from_pool: RosterPool;
}

// ============================================================================
// WAIVERS
// ============================================================================

export interface WaiverClaimCreateRequest {
  player_id: string;
  target_pool: RosterPool;
  drop_player_id_optional?: string | null;
}

// ============================================================================
// TRADES
// ============================================================================

export interface TradeAsset {
  type: 'PLAYER' | 'PICK';
  player_id?: string;
  pick?: {
    season_year: number;
    round: number;
    original_team_id: string;
  };
}

export interface TradeValidateRequest {
  from_team_id: string;
  to_team_id: string;
  from_assets: TradeAsset[];
  to_assets: TradeAsset[];
}

export interface TradeValidateResponse {
  valid: boolean;
  violations_optional?: string[] | null;
}

export interface TradeCreateRequest {
  from_team_id: string;
  to_team_id: string;
  from_assets: TradeAsset[];
  to_assets: TradeAsset[];
}

export interface TradeCreateResponse {
  trade_id: string;
  status: TradeStatus;
  created_at_utc: string;
}

export interface TradeAcceptRequest {
  team_id: string;
}

export interface TradeAcceptResponse {
  trade_id: string;
  status: TradeStatus;
  updated_at_utc: string;
}

// ============================================================================
// LEGALITY
// ============================================================================

export interface LegalityViolation {
  type: RuleViolationCode;
  count: number;
  details?: Record<string, unknown>;
}

export interface LegalityReport {
  is_legal: boolean;
  legality_score: number;
  violations: LegalityViolation[];
}

// Violation weights per spec
export const LEGALITY_WEIGHTS: Record<string, number> = {
  SLOT_OVER_CAPACITY: 100,
  ROSTER_FULL_REQUIRES_DROP: 100,
  DUPLICATE_PLAYER_PRESENT: 100,
  GOALIE_SLOT_REQUIRED_MISSING: 100,
  STARTING_SKATER_SLOT_REQUIRED_MISSING: 100,
  INJURY_SLOT_NOT_ELIGIBLE: 50,
  NA_SLOT_NOT_ELIGIBLE: 50,
  FARM_INELIGIBLE_PRESENT: 25,
  SLOT_ELIGIBILITY_MISMATCH: 25
};

// ============================================================================
// PROVIDER
// ============================================================================

export interface ProviderStatusResponse {
  provider_id: string;
  schedule_last_updated_utc: string;
  live_last_updated_utc: string;
  status: 'OK' | 'DEGRADED' | 'DOWN';
  freshness: {
    schedule_age_minutes: number;
    live_age_seconds: number;
    status_age_minutes: number;
  };
}

// ============================================================================
// TEAMS
// ============================================================================

export interface TeamsBulkCreateRequest {
  team_count: number;
}

export interface TeamAssignOwnerRequest {
  owner_user_id: string;
}

export interface TeamClaimRequest {
  // Empty per spec
}

export interface TeamSetNameRequest {
  name: string;
}

// ============================================================================
// INVITES
// ============================================================================

export interface InvitesCreateRequest {
  max_uses_optional?: number | null;
  expires_at_utc_optional?: string | null;
}

export interface InviteCreateResponse {
  invite_id: string;
  invite_code: string;
  expires_at_utc: string | null;
}

// ============================================================================
// DRAFT
// ============================================================================

export interface DraftPickRequest {
  player_id: string;
}

export interface DraftStatePayload {
  draft_id: string;
  league_id: string;
  status: DraftStatus;
  current_pick: number;
  on_clock_team_id: string;
  seconds_remaining: number;
  picks: DraftPick[];
}

export interface DraftPick {
  pick_number: number;
  team_id: string;
  player_id: string | null;
  picked_at_utc: string | null;
}

export interface DraftPickPayload {
  draft_id: string;
  pick_number: number;
  team_id: string;
  player_id: string;
  picked_at_utc: string;
}

export interface DraftClockPayload {
  draft_id: string;
  seconds_remaining: number;
  server_time_utc: string;
}

// ============================================================================
// UTILS
// ============================================================================

export function calculateLegalityScore(violations: LegalityViolation[]): number {
  return violations.reduce((sum, v) => {
    const weight = LEGALITY_WEIGHTS[v.type] || 0;
    return sum + (weight * v.count);
  }, 0);
}

export function isStrictImprovementAllowed(
  scoreBefore: number,
  scoreAfter: number
): boolean {
  // Allow if score improves OR becomes fully legal
  return scoreAfter < scoreBefore || scoreAfter === 0;
}
