/**
 * Provider Adapter
 *
 * Abstract interface for fetching NHL data from external sources.
 * Implementations include MockProvider (dev/testing) and NHLApiProvider (production).
 *
 * Responsibilities:
 * - Fetch game schedules
 * - Fetch player eligibility updates
 * - Fetch player injury statuses
 * - Detect stale data (game_start_known = false)
 */

export interface GameData {
  game_id: string;
  home_team: string;
  away_team: string;
  game_start_utc: string;
  game_start_known: boolean; // false if TBD
  status: 'SCHEDULED' | 'IN_PROGRESS' | 'FINAL';
}

export interface PlayerEligibilityData {
  player_id: string;
  positions: string[];
  effective_start_utc: string;
  source: string;
}

export interface PlayerStatusData {
  player_id: string;
  status: string; // 'HEALTHY', 'DTD', 'IR', 'OUT', 'SUSPENDED'
  effective_start_utc: string;
  source: string;
}

export interface ProviderStatus {
  provider_name: string;
  last_sync_utc: string | null;
  next_sync_utc: string | null;
  status: 'OK' | 'ERROR' | 'STALE';
  error_message: string | null;
  games_with_unknown_start: number;
}

export interface IProvider {
  /**
   * Fetch games for a date range
   */
  fetchGames(startDate: string, endDate: string): Promise<GameData[]>;

  /**
   * Fetch player eligibility updates since last sync
   */
  fetchPlayerEligibility(since: string): Promise<PlayerEligibilityData[]>;

  /**
   * Fetch player status updates since last sync
   */
  fetchPlayerStatuses(since: string): Promise<PlayerStatusData[]>;

  /**
   * Get provider status
   */
  getStatus(): Promise<ProviderStatus>;
}

/**
 * Mock Provider
 *
 * Returns sample data for development and testing.
 * Simulates various scenarios including TBD game times.
 */
export class MockProvider implements IProvider {
  private lastSyncUtc: string | null = null;

  async fetchGames(startDate: string, endDate: string): Promise<GameData[]> {
    // Return sample games with mix of known and unknown start times
    const games: GameData[] = [
      {
        game_id: 'game_mock_001',
        home_team: 'TOR',
        away_team: 'MTL',
        game_start_utc: new Date().toISOString(),
        game_start_known: true,
        status: 'SCHEDULED'
      },
      {
        game_id: 'game_mock_002',
        home_team: 'BOS',
        away_team: 'NYR',
        game_start_utc: new Date().toISOString(),
        game_start_known: false, // TBD game time
        status: 'SCHEDULED'
      }
    ];

    this.lastSyncUtc = new Date().toISOString();
    return games;
  }

  async fetchPlayerEligibility(since: string): Promise<PlayerEligibilityData[]> {
    // Return sample eligibility changes
    const updates: PlayerEligibilityData[] = [
      {
        player_id: 'player_mock_001',
        positions: ['C', 'LW'],
        effective_start_utc: new Date().toISOString(),
        source: 'MOCK_PROVIDER'
      }
    ];

    this.lastSyncUtc = new Date().toISOString();
    return updates;
  }

  async fetchPlayerStatuses(since: string): Promise<PlayerStatusData[]> {
    // Return sample status changes
    const updates: PlayerStatusData[] = [
      {
        player_id: 'player_mock_001',
        status: 'HEALTHY',
        effective_start_utc: new Date().toISOString(),
        source: 'MOCK_PROVIDER'
      }
    ];

    this.lastSyncUtc = new Date().toISOString();
    return updates;
  }

  async getStatus(): Promise<ProviderStatus> {
    return {
      provider_name: 'MockProvider',
      last_sync_utc: this.lastSyncUtc,
      next_sync_utc: new Date(Date.now() + 3600000).toISOString(), // 1 hour from now
      status: 'OK',
      error_message: null,
      games_with_unknown_start: 1 // Simulate one TBD game
    };
  }
}

// Singleton provider instance
let providerInstance: IProvider;

export function getProvider(): IProvider {
  if (!providerInstance) {
    // Use mock provider by default
    // In production, would check env var and use NHLApiProvider
    providerInstance = new MockProvider();
  }
  return providerInstance;
}

export function setProvider(provider: IProvider) {
  providerInstance = provider;
}
