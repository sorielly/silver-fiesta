# QA Bug Report - Fantasy NHL Dynasty App

## Critical Issues Found

### 1. **trades.ts - JSON Parsing Issue** (CRITICAL)
**File:** `packages/backend/src/routes/trades.ts`
**Lines:** 479-480, 484-511
**Issue:** The `from_assets` and `to_assets` fields are stored as JSONB in the database, so they need to be parsed before use.

```typescript
// CURRENT (BROKEN):
const from_assets = trade.from_assets;
const to_assets = trade.to_assets;

// SHOULD BE:
const from_assets = typeof trade.from_assets === 'string'
  ? JSON.parse(trade.from_assets)
  : trade.from_assets;
const to_assets = typeof trade.to_assets === 'string'
  ? JSON.parse(trade.to_assets)
  : trade.to_assets;
```

**Impact:** Trade processing will fail when trying to iterate over assets.
**Severity:** CRITICAL - Blocks all trade functionality

---

### 2. **waivers.ts - Unused Imports** (MINOR)
**File:** `packages/backend/src/routes/waivers.ts`
**Line:** 6
**Issue:** `legalityComparator` and `RosterState` are imported but never used

**Impact:** None (just code cleanliness)
**Severity:** MINOR

---

### 3. **waivers.ts - Unsafe Date Calculation** (MEDIUM)
**File:** `packages/backend/src/routes/waivers.ts`
**Line:** 56
**Issue:** Next processing time calculation assumes `waivers_config.process_time_local` exists and is formatted correctly

```typescript
const next_run_at_local = new Date().toISOString().split('T')[0] + ' ' + waivers_config.process_time_local;
```

**Impact:** Could return undefined or malformed time string
**Severity:** MEDIUM - Will cause runtime errors

---

### 4. **Missing Error Handling in WebSocket** (MEDIUM)
**File:** `packages/backend/src/index.ts`
**Lines:** 71-88
**Issue:** WebSocket endpoint uses simplified auth (query param) without proper JWT validation

**Impact:** Security vulnerability - anyone with a user_id can connect
**Severity:** MEDIUM - Security concern

---

### 5. **Missing Table Existence Checks** (LOW)
**Multiple Files:** All routes
**Issue:** No validation that required database tables exist

**Impact:** Will fail with cryptic errors if schema not initialized
**Severity:** LOW - Would be caught in setup

---

## Non-Critical Observations

### Database Schema Assumptions
- Assumes all foreign keys cascade properly
- No explicit checks for orphaned records
- No database connection pooling configured

### Missing Features (Per Spec)
- Autopick logic for drafts not implemented (mentioned in spec but not coded)
- Provider sync doesn't handle actual NHL API integration (uses mock)
- Scoring calculation uses mock stat values instead of real player stats

### Performance Concerns
- Waiver processing loops through all leagues sequentially (could be parallelized)
- Trade validation makes multiple individual DB calls (could batch)
- No query result caching implemented

---

## Recommendations

### Immediate Fixes Required
1. Fix JSON parsing in trades.ts processTrade() function
2. Add safety checks for waiver config processing time
3. Implement proper WebSocket authentication

### Future Enhancements
1. Add integration tests for critical flows
2. Implement connection pooling for database
3. Add request rate limiting
4. Add proper logging/monitoring
5. Implement actual NHL API provider (not just mock)

---

## Test Coverage Needed

The following flows should be tested:
- [ ] Trade creation → acceptance → processing
- [ ] Waiver claim → daily processing → roster update
- [ ] Draft start → pick made → WebSocket broadcast
- [ ] Settings update → versioning
- [ ] Commissioner overrides → audit log

---

**Report Generated:** 2026-01-22
**Total Issues:** 5 (1 Critical, 2 Medium, 2 Minor)
