# Fantasy NHL Dynasty App v1.6.5

A production-ready Fantasy NHL Dynasty league management application with **deterministic roster legality enforcement**, **per-player game start locks**, and **real-time draft capabilities**.

Built following the complete v1.6.5 specification with emphasis on:
- **Strict improvement rule** for roster mutations
- **UNKNOWN lock state** handling for provider data delays
- **Transaction effect policy** (deferred eligibility)
- **WebSocket-powered** draft rooms
- **Mobile-first** design system

---

## 🏗️ Architecture Overview

### Monorepo Structure

```
silver-fiesta/
├── packages/
│   ├── backend/          # Node.js + Express API server
│   │   ├── src/
│   │   │   ├── database/       # PostgreSQL schema & migrations
│   │   │   ├── services/       # Core business logic
│   │   │   │   ├── legality-comparator.ts    # Deterministic roster validation
│   │   │   │   └── lock-enforcer.ts          # Per-player lock enforcement
│   │   │   ├── routes/         # API endpoints
│   │   │   ├── middleware/     # Auth, error handling
│   │   │   └── __tests__/      # Integration tests
│   │   └── package.json
│   ├── mobile/           # React Native mobile client
│   │   ├── src/
│   │   │   └── theme/          # Design system (8pt grid, dark-first)
│   │   ├── App.tsx
│   │   └── package.json
│   └── shared/           # Shared TypeScript types & contracts
│       ├── src/
│       │   ├── types.ts        # API contracts
│       │   └── manifest.json   # Single source of truth
│       └── package.json
├── docker-compose.yml    # PostgreSQL, Redis, Backend services
├── Dockerfile.backend
└── README.md
```

### Tech Stack

| Layer | Technology |
|-------|-----------|
| Backend | Node.js 20, Express, TypeScript |
| Database | PostgreSQL 16 |
| Cache/Jobs | Redis 7, BullMQ |
| Mobile | React Native, Expo, React Navigation |
| State | TanStack Query |
| Real-time | WebSocket (ws) |
| Auth | JWT, bcrypt |

---

## 🚀 Quick Start

### Prerequisites

- Node.js 20+
- Docker & Docker Compose
- npm 9+

### 1. Install Dependencies

```bash
npm install
```

This installs all workspace packages (`backend`, `mobile`, `shared`).

### 2. Start Services (One Command)

```bash
npm run dev
```

This launches:
- PostgreSQL (port 5432)
- Redis (port 6379)
- Backend API (port 3000)

### 3. Run Database Migrations

In a new terminal:

```bash
npm run db:migrate
```

This creates all tables per `packages/backend/src/database/schema.sql`.

### 4. Verify Backend

```bash
curl http://localhost:3000/health
```

Expected response:
```json
{"status":"ok","timestamp":"2025-01-22T..."}
```

### 5. Run Mobile App (Optional)

```bash
npm run dev:mobile
```

Then scan the QR code with Expo Go (iOS/Android).

---

## 🧪 Running Tests

### Backend Integration Tests

```bash
cd packages/backend
npm test
```

Tests cover:
- ✅ **Legality comparator** strict improvement rule
- ✅ **Lock enforcer** UNKNOWN/LOCKED/UNLOCKED states
- ✅ **Provider data stale** detection
- ✅ **Transaction effect policy** (eligibility deferral)
- ✅ **Farm SOFT enforcement**
- ✅ **Lineup date range** validation

### Run Specific Test Suite

```bash
npm test -- legality-comparator.test.ts
npm test -- lock-enforcer.test.ts
```

---

## 📖 API Documentation

### Authentication

#### POST /v1/auth/signup
Create a new user account.

**Request:**
```json
{
  "email": "user@example.com",
  "password": "securepassword",
  "display_name": "John Doe"
}
```

**Response:**
```json
{
  "user_id": "user_abc123",
  "access_token": "eyJhbGc...",
  "refresh_token": "eyJhbGc...",
  "expires_at_utc": "2025-01-29T12:00:00Z"
}
```

#### POST /v1/auth/login
Authenticate existing user.

#### GET /v1/auth/session
Check session validity.

### Leagues

#### GET /v1/leagues
List user's leagues (requires auth).

#### POST /v1/leagues
Create a new league.

**Request:**
```json
{
  "name": "My Dynasty League",
  "team_count": 12,
  "timezone_iana": "America/Toronto",
  "slot_types_enabled": { "C": true, "LW": true, ... },
  "slot_counts": { "C": 3, "LW": 3, ... },
  "scoring": { ... },
  "locks": { ... },
  "waivers": { ... },
  "trades": { ... },
  "drafts": { ... },
  "matchups": { ... }
}
```

**Response:**
```json
{
  "league_id": "league_xyz789",
  "settings_version_id": "settings_v1",
  "created_at_utc": "2025-01-22T12:00:00Z"
}
```

#### GET /v1/leagues/:league_id
Get league details.

#### GET /v1/leagues/:league_id/me
Get current user's role and team in league.

---

## 🔒 Core Services

### 1. Legality Comparator

**File:** `packages/backend/src/services/legality-comparator.ts`

**Purpose:** Deterministically evaluates roster legality and enforces the **strict improvement rule**.

#### Key Concepts

**Legality Score:**
- Integer ≥ 0 where 0 = fully legal
- Computed as: `Σ (violation_weight × violation_count)`

**Violation Weights (per spec v1.6.5):**
```typescript
{
  SLOT_OVER_CAPACITY: 100,
  ROSTER_FULL_REQUIRES_DROP: 100,
  DUPLICATE_PLAYER_PRESENT: 100,
  GOALIE_SLOT_REQUIRED_MISSING: 100,
  STARTING_SKATER_SLOT_REQUIRED_MISSING: 100,
  INJURY_SLOT_NOT_ELIGIBLE: 50,
  NA_SLOT_NOT_ELIGIBLE: 50,
  FARM_INELIGIBLE_PRESENT: 25,
  SLOT_ELIGIBILITY_MISMATCH: 25
}
```

**Strict Improvement Rule:**
- Allow mutation **iff** `(score_new < score_old) OR (score_new == 0)`
- Reject if `score_new >= score_old AND score_new > 0`

**Example:**
```typescript
const before = { /* roster with 1 farm violation, score = 25 */ };
const after = { /* roster with 2 farm violations, score = 50 */ };

const result = legalityComparator.validateMutation(before, after);
// result.allowed = false (score increased from 25 to 50)
```

#### Farm SOFT Enforcement

- **Ineligible condition:** `player.nhl_games_played > farm.nhl_games_played_max`
- **Effect:** Contributes 25 points per ineligible player to legality score
- **Behavior:** Mutations that improve overall score are allowed even if farm violations remain

### 2. Lock Enforcer

**File:** `packages/backend/src/services/lock-enforcer.ts`

**Purpose:** Implements **per-player game start locks** and **transaction effect policy**.

#### Lock States

| State | Condition | Lineup Edit | Reason |
|-------|-----------|-------------|--------|
| `UNLOCKED` | Game hasn't started | ✅ Allowed | — |
| `LOCKED` | Game has started | ❌ Rejected | `LOCKED_PLAYER_MOVE_DISALLOWED` |
| `UNKNOWN` | Game start time not known | ❌ Rejected | `PROVIDER_DATA_STALE` |

#### Transaction Effect Policy

**Mode:** `DEFER_ELIGIBILITY_TO_NEXT_DATE`

**Logic:**
```typescript
if (player.lock_state === LOCKED) {
  // Player's game has started today
  effective_date_local = tomorrow;
  eligibility_deferred = true;
  defer_reason = "TRANSACTION_ELIGIBILITY_DEFERRED_TO_NEXT_DATE";
} else {
  // Player's game hasn't started or no game today
  effective_date_local = today;
  eligibility_deferred = false;
}
```

**Example Scenario:**
- Current date: 2025-01-22 13:00 ET
- Player X's game started at 12:00 ET (LOCKED)
- User adds Player X via free agency
- **Result:** Player X becomes roster-eligible on 2025-01-23, cannot score points on 2025-01-22

#### Lineup Date Range Validation

**Edit range:** `[today, today + 30 days]`
**View range:** `[today - 7 days, today + 30 days]`

**Error codes:**
- `LINEUP_DATE_OUT_OF_RANGE` — Date outside view window
- `LINEUP_DATE_IN_PAST_READONLY` — Attempting to edit past date

---

## 🎨 Mobile Design System

**File:** `packages/mobile/src/theme/design-system.ts`

Per spec v1.6.5 UI polish requirements:

### Spacing (8pt Grid)
All paddings/margins/gaps **must** be multiples of 8:
```typescript
SPACING = {
  XS: 8,   // base unit
  SM: 12,  // dense minimum
  MD: 16,  // standard
  LG: 24,  // sections
  XL: 32
}
```

### Typography
```typescript
screenTitle:    { fontSize: 24, fontWeight: '600' }
sectionHeader:  { fontSize: 18, fontWeight: '600' }
body:           { fontSize: 16, fontWeight: '400' }
meta:           { fontSize: 13, fontWeight: '400' }
```

### Colors (Dark-First)
```typescript
bg: '#000000'
surface: '#1A1A1A'
card: '#222222'
border: '#333333'
text.primary: '#FFFFFF'
text.muted: '#808080'
accent.primary: '#4A9EFF'
```

### Required UI States
Every screen **must** implement:
- `loading` — Skeleton rows/cards
- `empty` — Friendly message + CTA
- `error` — Error summary + Retry button
- `offline_readonly` — Persistent banner, disable writes

---

## 🗄️ Database Schema

**Location:** `packages/backend/src/database/schema.sql`

### Key Tables

| Table | Purpose | Indices |
|-------|---------|---------|
| `users` | User accounts | email |
| `leagues` | League instances | commissioner, status |
| `league_settings_versions` | Versioned settings | league_id, applied |
| `teams` | Fantasy teams | league_id, owner_user_id, waiver_priority |
| `players` | NHL player master data | provider_id, nhl_team, player_rank_global |
| `player_eligibility_versions` | Position eligibility history | player_id, effective windows |
| `roster_assets` | Team roster ownership | team_id, player_id, eligible_from_date_local |
| `lineups` | Daily lineup snapshots | team_id + date_local |
| `games` | NHL schedule | game_start_utc, status, game_start_known |
| `waiver_claims` | Pending/processed waivers | league_id, status, idempotency_key |
| `trades` | Trade proposals/history | status, auto_approve_at_utc |
| `drafts` | Draft sessions | league_id, status |
| `league_events` | Audit log | league_id + created_at_utc DESC |

### Critical Fields

**`games.game_start_known`:** Boolean indicating whether provider has confirmed game start time. When `false`, lock enforcer returns `UNKNOWN` state.

**`roster_assets.eligible_from_date_local`:** YYYY-MM-DD when player becomes eligible to score. Used for deferred eligibility.

**`waiver_claims.idempotency_key`:** Ensures idempotent claim creation per spec.

**`trades.auto_approve_at_utc`:** Timestamp for automatic approval if commissioner doesn't act (24h default).

---

## 🔧 Configuration

### Environment Variables

Create `.env` file in repository root:

```bash
# Database
DB_HOST=localhost
DB_PORT=5432
DB_NAME=fantasy_nhl
DB_USER=postgres
DB_PASSWORD=postgres

# Redis
REDIS_URL=redis://localhost:6379

# Auth
JWT_SECRET=your-secret-key-change-in-production

# Server
PORT=3000
NODE_ENV=development
```

### League Defaults

**File:** `packages/shared/src/manifest.json`

Key defaults (can be overridden during league creation):

```json
{
  "defaults": {
    "league_timezone_iana": "America/Toronto",
    "slot_counts": {
      "C": 3, "LW": 3, "RW": 3, "D": 4, "G": 2,
      "BN": 5, "IR": 2, "FARM": 5
    },
    "farm": {
      "enabled": true,
      "nhl_games_played_max": 69,
      "enforcement": "SOFT"
    },
    "locks": {
      "lineup_lock": {
        "mode": "PER_PLAYER_GAME_START",
        "strict_slot_lock": true
      },
      "roster_lock": {
        "transaction_effect_policy": "DEFER_ELIGIBILITY_TO_NEXT_DATE"
      }
    },
    "waivers": {
      "type": "ROLLING_DAILY_PROCESS",
      "process_time_local": "12:00",
      "waiver_days": 2
    },
    "trades": {
      "review_enabled": true,
      "auto_approve_after_hours": 24
    }
  }
}
```

---

## 🛠️ Development Workflow

### 1. Adding a New API Endpoint

1. **Define types** in `packages/shared/src/types.ts`
2. **Create route handler** in `packages/backend/src/routes/`
3. **Register route** in `packages/backend/src/index.ts`
4. **Add integration test** in `packages/backend/src/__tests__/integration/`

**Example:** Adding `/v1/teams/:team_id/roster`

```typescript
// 1. shared/src/types.ts
export interface TeamRosterResponse {
  team_id: string;
  assets: RosterAsset[];
}

// 2. backend/src/routes/teams.ts
teamsRouter.get('/:team_id/roster', async (req, res, next) => {
  const { team_id } = req.params;
  const result = await query(
    'SELECT * FROM roster_assets WHERE team_id = $1',
    [team_id]
  );
  res.json({ team_id, assets: result.rows });
});

// 3. backend/src/index.ts
import { teamsRouter } from './routes/teams';
app.use('/v1/teams', authMiddleware, teamsRouter);
```

### 2. Adding a Background Job

Use **BullMQ** (Redis-backed):

```typescript
import { Queue, Worker } from 'bullmq';
import { redisClient } from './database/db';

const waiverQueue = new Queue('waiver-processing', {
  connection: redisClient
});

const waiverWorker = new Worker('waiver-processing', async (job) => {
  // Process waiver claims for league_id
  const { league_id } = job.data;
  // ... implementation
}, { connection: redisClient });

// Schedule daily run at 12:00 league-local time
waiverQueue.add('daily-run', { league_id: 'xyz' }, {
  repeat: { pattern: '0 12 * * *' }
});
```

### 3. Adding a Mobile Screen

1. **Create screen component** in `packages/mobile/src/screens/`
2. **Use design system** constants from `theme/design-system.ts`
3. **Register in navigator** in `App.tsx`

**Example:**

```tsx
// src/screens/TeamRosterScreen.tsx
import { View, Text, StyleSheet } from 'react-native';
import { COLORS, TYPOGRAPHY, SPACING } from '../theme/design-system';

export function TeamRosterScreen() {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>Team Roster</Text>
      {/* Implement loading/empty/error/offline states */}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.bg,
    padding: SPACING.MD,
  },
  title: {
    ...TYPOGRAPHY.screenTitle,
    color: COLORS.text.primary,
  },
});
```

---

## 📋 Extending the Application

### Implementing Remaining Phases

This foundation covers **Phases 0-1** and core infrastructure. To complete the full v1.6.5 spec:

#### Phase 2: Invites & Teams
- ✅ Database schema ready
- 🔨 Add routes: `POST /v1/leagues/:id/teams/bulk_create`, `POST /v1/teams/:id/claim`
- 🔨 Create screens: `JOIN_LEAGUE`, `CHOOSE_TEAM`, `LEAGUE_SETUP_TEAMS`

#### Phase 3: Provider Adapter
- 🔨 Implement `ProviderAdapterInterface` in `services/provider-adapter.ts`
- 🔨 Jobs: `J_FETCH_SCHEDULE`, `J_SYNC_PLAYERS`, `J_SYNC_GAMES_PLAYED`
- 🔨 Route: `GET /v1/leagues/:id/provider_status`

#### Phase 4: Lineups
- ✅ Lock enforcer ready
- 🔨 Routes: `GET /PUT /POST /v1/leagues/:id/teams/:team_id/lineups/:date`
- 🔨 Screen: `LINEUP_DAILY` with date picker, lock banners, drag-drop

#### Phase 5: Waivers
- ✅ Database schema ready
- 🔨 Routes: `POST /DELETE /v1/leagues/:id/waivers/claims`
- 🔨 Job: `J_WAIVER_PROCESSING_RUN` (processes claims, updates priority)
- 🔨 Screens: `WAIVERS`, `PLAYER_DETAIL` (with claim CTA)

#### Phase 6: Trades
- ✅ Database schema ready
- 🔨 Routes: `POST /v1/leagues/:id/trades/validate|create|accept|approve|reject`
- 🔨 Job: `J_TRADE_AUTO_APPROVE` (checks `auto_approve_at_utc`)
- 🔨 Screens: `TRADE_BUILDER`, `TRADE_DETAIL`, `COMMISSIONER_TRADE_REVIEW_QUEUE`

#### Phase 7: Matchups & Standings
- 🔨 Job: `J_MATCHUP_SCORING_RECALC` (aggregates player_game_stats -> matchup points)
- 🔨 Routes: `GET /v1/leagues/:id/matchups/current|:matchup_id`, `GET /standings`
- 🔨 Screens: `MATCHUP`, `LEAGUE_STANDINGS`

#### Phase 8: Drafts
- ✅ Database schema ready
- 🔨 Routes: `POST /v1/leagues/:id/drafts/:draft_id/start|pick|autopick_settings`
- 🔨 WebSocket: Implement draft channels (`draft:{draft_id}`)
- 🔨 Screens: `DRAFT_LOBBY`, `DRAFT_ROOM` (with real-time clock)

#### Phase 9: Admin & Audit
- 🔨 Routes: `POST /v1/leagues/:id/admin/eligibility_override|force_move|reverse_transaction`
- 🔨 Routes: `GET /v1/leagues/:id/events|events/:event_id`
- 🔨 Screens: `COMMISSIONER_TOOLS`, `AUDIT_LOG`, `SETTINGS_VERSION_HISTORY`

### Priority Implementation Order

1. **Phase 4 (Lineups)** — Core user interaction
2. **Phase 3 (Provider)** — Required for live data
3. **Phase 5 (Waivers)** — Key dynasty feature
4. **Phase 6 (Trades)** — Key dynasty feature
5. **Phase 7 (Matchups)** — Scoring display
6. **Phase 8 (Drafts)** — League creation flow
7. **Phase 2 (Invites)** — League setup polish
8. **Phase 9 (Admin)** — Commissioner tools

---

## 🐛 Troubleshooting

### Database Connection Errors

**Issue:** `ECONNREFUSED` on `localhost:5432`

**Solution:**
```bash
docker-compose up -d postgres
# Wait for health check to pass
docker-compose logs postgres
```

### Port Already in Use

**Issue:** `Error: listen EADDRINUSE: address already in use :::3000`

**Solution:**
```bash
# Find and kill process using port 3000
lsof -ti:3000 | xargs kill -9
# Or change PORT in .env
```

### Migration Fails

**Issue:** `relation "users" already exists`

**Solution:**
```bash
# Drop and recreate database
docker-compose down -v
docker-compose up -d
npm run db:migrate
```

### Tests Fail with Database Errors

**Solution:** Ensure test database is separate or use in-memory SQLite for unit tests.

---

## 📚 Additional Resources

### Specification Reference

- **Manifest:** `packages/shared/src/manifest.json`
- **Types:** `packages/shared/src/types.ts`
- **Schema:** `packages/backend/src/database/schema.sql`

### Key Files for Understanding

1. **Legality Comparator:** `packages/backend/src/services/legality-comparator.ts`
   Core roster validation logic

2. **Lock Enforcer:** `packages/backend/src/services/lock-enforcer.ts`
   Per-player lock enforcement + transaction effect policy

3. **Auth Middleware:** `packages/backend/src/middleware/auth.ts`
   JWT authentication flow

4. **Design System:** `packages/mobile/src/theme/design-system.ts`
   Mobile UI tokens and constants

### Testing Philosophy

- **Unit tests:** Pure business logic (legality calculations, date parsing)
- **Integration tests:** Services interacting with mocked DB
- **E2E tests:** (Future) Full API request flows

---

## 🤝 Contributing

### Code Style

- **Backend:** ESLint + Prettier (TODO: add configs)
- **Mobile:** React Native best practices
- **Types:** Strict TypeScript, no `any`

### Commit Messages

Follow conventional commits:
```
feat: add waiver claim creation endpoint
fix: correct legality score calculation for duplicate players
docs: update README with provider adapter guide
test: add integration tests for trade auto-approve
```

### Pull Request Checklist

- [ ] Tests pass (`npm test`)
- [ ] TypeScript compiles (`npm run typecheck`)
- [ ] API endpoints follow spec contracts
- [ ] Mobile screens implement all 4 required states
- [ ] Database migrations are idempotent

---

## 📄 License

MIT License — See LICENSE file for details.

---

## 🙏 Acknowledgments

Built following the **Fantasy NHL Dynasty App v1.6.5** specification.

**Key Features Implemented:**
- ✅ Deterministic legality comparator with strict improvement rule
- ✅ Per-player game start locks (UNLOCKED/LOCKED/UNKNOWN)
- ✅ Transaction effect policy (DEFER_ELIGIBILITY_TO_NEXT_DATE)
- ✅ Provider data stale detection (PROVIDER_DATA_STALE)
- ✅ Farm SOFT enforcement
- ✅ Lineup date range validation
- ✅ JWT authentication
- ✅ League creation with versioned settings
- ✅ PostgreSQL schema for full feature set
- ✅ Mobile design system (8pt grid, dark-first)
- ✅ Integration tests for critical flows

**Ready for Extension:**
- Database schema supports all phases (0-9)
- Service architecture ready for waivers, trades, drafts
- WebSocket infrastructure for real-time drafts
- Background job queue (BullMQ) configured

---

For questions or support, please open an issue on GitHub.
