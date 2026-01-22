-- Fantasy NHL Dynasty App Database Schema v1.6.5
-- PostgreSQL schema with all required tables

-- ============================================================================
-- USERS AND AUTH
-- ============================================================================

CREATE TABLE users (
  user_id VARCHAR(255) PRIMARY KEY,
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  display_name VARCHAR(255) NOT NULL,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at_utc TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_users_email ON users(email);

CREATE TABLE sessions (
  session_id VARCHAR(255) PRIMARY KEY,
  user_id VARCHAR(255) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  access_token VARCHAR(1024) NOT NULL,
  refresh_token VARCHAR(1024) NOT NULL,
  expires_at_utc TIMESTAMP NOT NULL,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_sessions_user_id ON sessions(user_id);
CREATE INDEX idx_sessions_expires_at ON sessions(expires_at_utc);

-- ============================================================================
-- LEAGUES
-- ============================================================================

CREATE TABLE leagues (
  league_id VARCHAR(255) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  commissioner_user_id VARCHAR(255) NOT NULL REFERENCES users(user_id),
  team_count INT NOT NULL CHECK (team_count >= 2 AND team_count <= 32),
  timezone_iana VARCHAR(100) NOT NULL,
  status VARCHAR(50) NOT NULL DEFAULT 'SETUP', -- SETUP, READY_TO_DRAFT, ACTIVE, COMPLETED
  current_settings_version_id VARCHAR(255),
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at_utc TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_leagues_commissioner ON leagues(commissioner_user_id);
CREATE INDEX idx_leagues_status ON leagues(status);

-- ============================================================================
-- LEAGUE SETTINGS (VERSIONED)
-- ============================================================================

CREATE TABLE league_settings_versions (
  version_id VARCHAR(255) PRIMARY KEY,
  league_id VARCHAR(255) NOT NULL REFERENCES leagues(league_id) ON DELETE CASCADE,
  settings JSONB NOT NULL, -- Full settings object per spec
  message TEXT,
  applied BOOLEAN NOT NULL DEFAULT false,
  created_by_user_id VARCHAR(255) NOT NULL REFERENCES users(user_id),
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_settings_league_id ON league_settings_versions(league_id);
CREATE INDEX idx_settings_applied ON league_settings_versions(applied);

-- ============================================================================
-- TEAMS
-- ============================================================================

CREATE TABLE teams (
  team_id VARCHAR(255) PRIMARY KEY,
  league_id VARCHAR(255) NOT NULL REFERENCES leagues(league_id) ON DELETE CASCADE,
  owner_user_id VARCHAR(255) REFERENCES users(user_id),
  name VARCHAR(255) NOT NULL,
  waiver_priority INT NOT NULL DEFAULT 0,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(league_id, name)
);

CREATE INDEX idx_teams_league_id ON teams(league_id);
CREATE INDEX idx_teams_owner_user_id ON teams(owner_user_id);
CREATE INDEX idx_teams_waiver_priority ON teams(league_id, waiver_priority);

-- ============================================================================
-- INVITES
-- ============================================================================

CREATE TABLE invites (
  invite_id VARCHAR(255) PRIMARY KEY,
  league_id VARCHAR(255) NOT NULL REFERENCES leagues(league_id) ON DELETE CASCADE,
  invite_code VARCHAR(255) UNIQUE NOT NULL,
  max_uses INT,
  current_uses INT NOT NULL DEFAULT 0,
  expires_at_utc TIMESTAMP,
  created_by_user_id VARCHAR(255) NOT NULL REFERENCES users(user_id),
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  revoked_at_utc TIMESTAMP
);

CREATE INDEX idx_invites_league_id ON invites(league_id);
CREATE INDEX idx_invites_code ON invites(invite_code);

-- ============================================================================
-- PLAYERS
-- ============================================================================

CREATE TABLE players (
  player_id VARCHAR(255) PRIMARY KEY,
  provider_id VARCHAR(255) NOT NULL, -- Maps to external provider
  full_name VARCHAR(255) NOT NULL,
  nhl_team VARCHAR(10),
  is_goalie BOOLEAN NOT NULL DEFAULT false,
  nhl_games_played INT NOT NULL DEFAULT 0,
  player_rank_global INT, -- For autopick determinism
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at_utc TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_players_provider_id ON players(provider_id);
CREATE INDEX idx_players_nhl_team ON players(nhl_team);
CREATE INDEX idx_players_is_goalie ON players(is_goalie);
CREATE INDEX idx_players_rank ON players(player_rank_global NULLS LAST);

-- ============================================================================
-- PLAYER ELIGIBILITY (VERSIONED)
-- ============================================================================

CREATE TABLE player_eligibility_versions (
  eligibility_version_id VARCHAR(255) PRIMARY KEY,
  player_id VARCHAR(255) NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
  positions TEXT[] NOT NULL, -- Array of position codes
  source VARCHAR(50) NOT NULL, -- 'provider' or 'manual_override'
  effective_start_utc TIMESTAMP NOT NULL,
  effective_end_utc TIMESTAMP, -- NULL means currently active
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  note TEXT
);

CREATE INDEX idx_eligibility_player_id ON player_eligibility_versions(player_id);
CREATE INDEX idx_eligibility_effective ON player_eligibility_versions(effective_start_utc, effective_end_utc);

-- ============================================================================
-- PLAYER STATUS (INJURY/IR/NA)
-- ============================================================================

CREATE TABLE player_statuses (
  status_id VARCHAR(255) PRIMARY KEY,
  player_id VARCHAR(255) NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
  status VARCHAR(50) NOT NULL, -- ACTIVE, DTD, OUT, IR, NA
  source VARCHAR(50) NOT NULL, -- 'provider' or 'manual_override'
  effective_start_utc TIMESTAMP NOT NULL,
  effective_end_utc TIMESTAMP,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  note TEXT
);

CREATE INDEX idx_status_player_id ON player_statuses(player_id);
CREATE INDEX idx_status_effective ON player_statuses(effective_start_utc, effective_end_utc);

-- ============================================================================
-- ROSTER ASSETS
-- ============================================================================

CREATE TABLE roster_assets (
  asset_id VARCHAR(255) PRIMARY KEY,
  league_id VARCHAR(255) NOT NULL REFERENCES leagues(league_id) ON DELETE CASCADE,
  team_id VARCHAR(255) NOT NULL REFERENCES teams(team_id) ON DELETE CASCADE,
  player_id VARCHAR(255) NOT NULL REFERENCES players(player_id),
  pool VARCHAR(50) NOT NULL, -- ACTIVE_POOL, BENCH_POOL, IR_POOL, etc.
  acquisition_type VARCHAR(50) NOT NULL, -- DRAFT, TRADE, WAIVER, FA_ADD
  acquired_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  eligible_from_date_local VARCHAR(10), -- YYYY-MM-DD, for deferred eligibility
  UNIQUE(league_id, player_id)
);

CREATE INDEX idx_roster_team_id ON roster_assets(team_id);
CREATE INDEX idx_roster_league_id ON roster_assets(league_id);
CREATE INDEX idx_roster_player_id ON roster_assets(player_id);

-- ============================================================================
-- PICKS (DRAFT CAPITAL AS TRADABLE ASSETS)
-- ============================================================================

CREATE TABLE picks (
  pick_id VARCHAR(255) PRIMARY KEY,
  league_id VARCHAR(255) NOT NULL REFERENCES leagues(league_id) ON DELETE CASCADE,
  season_year INT NOT NULL,
  round INT NOT NULL,
  original_team_id VARCHAR(255) NOT NULL REFERENCES teams(team_id),
  current_owner_team_id VARCHAR(255) NOT NULL REFERENCES teams(team_id),
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(league_id, season_year, round, original_team_id)
);

CREATE INDEX idx_picks_league_id ON picks(league_id);
CREATE INDEX idx_picks_owner ON picks(current_owner_team_id);

-- ============================================================================
-- LINEUPS (DAILY)
-- ============================================================================

CREATE TABLE lineups (
  lineup_id VARCHAR(255) PRIMARY KEY,
  league_id VARCHAR(255) NOT NULL REFERENCES leagues(league_id) ON DELETE CASCADE,
  team_id VARCHAR(255) NOT NULL REFERENCES teams(team_id) ON DELETE CASCADE,
  date_local VARCHAR(10) NOT NULL, -- YYYY-MM-DD
  entries JSONB NOT NULL, -- Array of {slot, index, player_id}
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(league_id, team_id, date_local)
);

CREATE INDEX idx_lineups_team_date ON lineups(team_id, date_local);
CREATE INDEX idx_lineups_league_date ON lineups(league_id, date_local);

-- ============================================================================
-- GAMES (NHL SCHEDULE)
-- ============================================================================

CREATE TABLE games (
  game_id VARCHAR(255) PRIMARY KEY,
  provider_game_id VARCHAR(255) UNIQUE NOT NULL,
  home_team VARCHAR(10) NOT NULL,
  away_team VARCHAR(10) NOT NULL,
  game_start_utc TIMESTAMP,
  game_start_known BOOLEAN NOT NULL DEFAULT false,
  status VARCHAR(50) NOT NULL DEFAULT 'SCHEDULED', -- SCHEDULED, LIVE, FINAL, POSTPONED
  season_year INT NOT NULL,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at_utc TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_games_provider_id ON games(provider_game_id);
CREATE INDEX idx_games_start_utc ON games(game_start_utc);
CREATE INDEX idx_games_status ON games(status);
CREATE INDEX idx_games_season ON games(season_year);

-- ============================================================================
-- PLAYER GAME STATS
-- ============================================================================

CREATE TABLE player_game_stats (
  stat_id VARCHAR(255) PRIMARY KEY,
  game_id VARCHAR(255) NOT NULL REFERENCES games(game_id) ON DELETE CASCADE,
  player_id VARCHAR(255) NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
  stats JSONB NOT NULL, -- Canonical stat keys mapped per spec
  fantasy_points DECIMAL(10, 2) NOT NULL DEFAULT 0,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(game_id, player_id)
);

CREATE INDEX idx_player_stats_game ON player_game_stats(game_id);
CREATE INDEX idx_player_stats_player ON player_game_stats(player_id);

-- ============================================================================
-- MATCHUPS (WEEKLY H2H)
-- ============================================================================

CREATE TABLE matchups (
  matchup_id VARCHAR(255) PRIMARY KEY,
  league_id VARCHAR(255) NOT NULL REFERENCES leagues(league_id) ON DELETE CASCADE,
  week_number INT NOT NULL,
  season_year INT NOT NULL,
  week_start_date_local VARCHAR(10) NOT NULL,
  week_end_date_local VARCHAR(10) NOT NULL,
  team_a_id VARCHAR(255) NOT NULL REFERENCES teams(team_id),
  team_b_id VARCHAR(255) NOT NULL REFERENCES teams(team_id),
  team_a_points DECIMAL(10, 2) NOT NULL DEFAULT 0,
  team_b_points DECIMAL(10, 2) NOT NULL DEFAULT 0,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(league_id, week_number, season_year, team_a_id)
);

CREATE INDEX idx_matchups_league_week ON matchups(league_id, week_number, season_year);
CREATE INDEX idx_matchups_teams ON matchups(team_a_id, team_b_id);

-- ============================================================================
-- WAIVERS
-- ============================================================================

CREATE TABLE waiver_claims (
  claim_id VARCHAR(255) PRIMARY KEY,
  league_id VARCHAR(255) NOT NULL REFERENCES leagues(league_id) ON DELETE CASCADE,
  team_id VARCHAR(255) NOT NULL REFERENCES teams(team_id) ON DELETE CASCADE,
  player_id VARCHAR(255) NOT NULL REFERENCES players(player_id),
  target_pool VARCHAR(50) NOT NULL,
  drop_player_id VARCHAR(255) REFERENCES players(player_id),
  priority_at_claim_time INT NOT NULL,
  status VARCHAR(50) NOT NULL DEFAULT 'PENDING', -- PENDING, PROCESSED_WON, PROCESSED_LOST, CANCELLED
  processed_at_utc TIMESTAMP,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  idempotency_key VARCHAR(255) UNIQUE
);

CREATE INDEX idx_waivers_league_id ON waiver_claims(league_id);
CREATE INDEX idx_waivers_team_id ON waiver_claims(team_id);
CREATE INDEX idx_waivers_status ON waiver_claims(status);
CREATE INDEX idx_waivers_idempotency ON waiver_claims(idempotency_key);

-- ============================================================================
-- TRADES
-- ============================================================================

CREATE TABLE trades (
  trade_id VARCHAR(255) PRIMARY KEY,
  league_id VARCHAR(255) NOT NULL REFERENCES leagues(league_id) ON DELETE CASCADE,
  from_team_id VARCHAR(255) NOT NULL REFERENCES teams(team_id),
  to_team_id VARCHAR(255) NOT NULL REFERENCES teams(team_id),
  from_assets JSONB NOT NULL,
  to_assets JSONB NOT NULL,
  status VARCHAR(50) NOT NULL DEFAULT 'PROPOSED', -- PROPOSED, ACCEPTED, PENDING_REVIEW, PROCESSED, REJECTED, CANCELLED
  proposed_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  accepted_at_utc TIMESTAMP,
  reviewed_at_utc TIMESTAMP,
  processed_at_utc TIMESTAMP,
  auto_approve_at_utc TIMESTAMP,
  rejection_reason TEXT,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  idempotency_key VARCHAR(255) UNIQUE
);

CREATE INDEX idx_trades_league_id ON trades(league_id);
CREATE INDEX idx_trades_teams ON trades(from_team_id, to_team_id);
CREATE INDEX idx_trades_status ON trades(status);
CREATE INDEX idx_trades_auto_approve ON trades(auto_approve_at_utc) WHERE status = 'PENDING_REVIEW';
CREATE INDEX idx_trades_idempotency ON trades(idempotency_key);

-- ============================================================================
-- DRAFTS
-- ============================================================================

CREATE TABLE drafts (
  draft_id VARCHAR(255) PRIMARY KEY,
  league_id VARCHAR(255) NOT NULL REFERENCES leagues(league_id) ON DELETE CASCADE,
  draft_type VARCHAR(50) NOT NULL, -- STARTUP, ROOKIE
  config JSONB NOT NULL,
  draft_order JSONB NOT NULL, -- Array of team_ids
  status VARCHAR(50) NOT NULL DEFAULT 'CREATED', -- CREATED, IN_PROGRESS, PAUSED, COMPLETED
  current_pick INT NOT NULL DEFAULT 1,
  on_clock_team_id VARCHAR(255) REFERENCES teams(team_id),
  clock_expires_at_utc TIMESTAMP,
  started_at_utc TIMESTAMP,
  completed_at_utc TIMESTAMP,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_drafts_league_id ON drafts(league_id);
CREATE INDEX idx_drafts_status ON drafts(status);

CREATE TABLE draft_picks (
  pick_id VARCHAR(255) PRIMARY KEY,
  draft_id VARCHAR(255) NOT NULL REFERENCES drafts(draft_id) ON DELETE CASCADE,
  pick_number INT NOT NULL,
  team_id VARCHAR(255) NOT NULL REFERENCES teams(team_id),
  player_id VARCHAR(255) REFERENCES players(player_id),
  picked_at_utc TIMESTAMP,
  autopick BOOLEAN NOT NULL DEFAULT false,
  UNIQUE(draft_id, pick_number)
);

CREATE INDEX idx_draft_picks_draft_id ON draft_picks(draft_id);
CREATE INDEX idx_draft_picks_team_id ON draft_picks(team_id);

-- ============================================================================
-- AUDIT LOG / EVENTS
-- ============================================================================

CREATE TABLE league_events (
  event_id VARCHAR(255) PRIMARY KEY,
  league_id VARCHAR(255) NOT NULL REFERENCES leagues(league_id) ON DELETE CASCADE,
  event_type VARCHAR(100) NOT NULL,
  actor_user_id VARCHAR(255) REFERENCES users(user_id),
  summary TEXT NOT NULL,
  payload JSONB NOT NULL,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_events_league_id ON league_events(league_id, created_at_utc DESC);
CREATE INDEX idx_events_type ON league_events(event_type);
CREATE INDEX idx_events_actor ON league_events(actor_user_id);

-- ============================================================================
-- PROVIDER DATA FRESHNESS
-- ============================================================================

CREATE TABLE provider_freshness (
  provider_id VARCHAR(255) PRIMARY KEY,
  schedule_last_updated_utc TIMESTAMP,
  live_last_updated_utc TIMESTAMP,
  status_last_updated_utc TIMESTAMP,
  status VARCHAR(50) NOT NULL DEFAULT 'OK', -- OK, DEGRADED, DOWN
  updated_at_utc TIMESTAMP NOT NULL DEFAULT NOW()
);

-- ============================================================================
-- IDEMPOTENCY TRACKING
-- ============================================================================

CREATE TABLE idempotency_keys (
  idempotency_key VARCHAR(255) PRIMARY KEY,
  endpoint VARCHAR(255) NOT NULL,
  user_id VARCHAR(255) NOT NULL REFERENCES users(user_id),
  request_hash VARCHAR(255) NOT NULL,
  response_status INT NOT NULL,
  response_body JSONB NOT NULL,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_idempotency_user ON idempotency_keys(user_id);
CREATE INDEX idx_idempotency_created ON idempotency_keys(created_at_utc);

-- ============================================================================
-- NOTIFICATION PREFERENCES
-- ============================================================================

CREATE TABLE notification_preferences (
  user_id VARCHAR(255) PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
  prefs JSONB NOT NULL DEFAULT '{}',
  quiet_hours JSONB,
  updated_at_utc TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE push_tokens (
  token_id VARCHAR(255) PRIMARY KEY,
  user_id VARCHAR(255) NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  device_id VARCHAR(255) NOT NULL,
  platform VARCHAR(50) NOT NULL,
  push_token TEXT NOT NULL,
  created_at_utc TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, device_id)
);

CREATE INDEX idx_push_tokens_user ON push_tokens(user_id);
