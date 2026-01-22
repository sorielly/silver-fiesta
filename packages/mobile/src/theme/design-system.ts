/**
 * UI Design System v1.6.5
 * Production-quality visual standards for Fantasy NHL Dynasty App
 *
 * Per spec: dark-first, 8pt grid, minimal accents, consistent hierarchy
 */

// ============================================================================
// SPACING (8pt grid - enforce everywhere)
// ============================================================================

export const SPACING = {
  /** 4px - minimal gap */
  XXS: 4,
  /** 8px - base unit */
  XS: 8,
  /** 12px - dense padding minimum */
  SM: 12,
  /** 16px - standard padding/margin */
  MD: 16,
  /** 24px - section spacing */
  LG: 24,
  /** 32px - large section spacing */
  XL: 32,
  /** 40px */
  XXL: 40,
  /** 48px */
  XXXL: 48,
} as const;

// Row heights
export const ROW_HEIGHT = {
  COMPACT: 48,
  STANDARD: 56,
} as const;

// ============================================================================
// TYPOGRAPHY (system font, simple scale, consistent hierarchy)
// ============================================================================

export const TYPOGRAPHY = {
  screenTitle: {
    fontSize: 24,
    fontWeight: '600' as const,
    lineHeight: 32,
  },
  sectionHeader: {
    fontSize: 18,
    fontWeight: '600' as const,
    lineHeight: 24,
  },
  body: {
    fontSize: 16,
    fontWeight: '400' as const,
    lineHeight: 24,
  },
  meta: {
    fontSize: 13,
    fontWeight: '400' as const,
    lineHeight: 18,
  },
  label: {
    fontSize: 12,
    fontWeight: '400' as const,
    lineHeight: 16,
  },
} as const;

// ============================================================================
// COLORS (dark-first, minimal accents)
// ============================================================================

export const COLORS = {
  // Surfaces
  bg: '#000000',
  surface: '#1A1A1A',
  card: '#222222',

  // Borders & dividers
  border: '#333333',
  divider: '#2A2A2A',

  // Text
  text: {
    primary: '#FFFFFF',
    secondary: '#B3B3B3',
    muted: '#808080',
    disabled: '#4D4D4D',
  },

  // Accent
  accent: {
    primary: '#4A9EFF',
    primaryPressed: '#3A8EEF',
  },

  // Semantic (reserved for lock states, injury, waiver, trade status, banners)
  semantic: {
    success: '#4CAF50',
    warning: '#FF9800',
    error: '#F44336',
    info: '#2196F3',
  },

  // Status pills
  status: {
    locked: '#F44336',
    unlocked: '#4CAF50',
    unknown: '#FF9800',
    injured: '#F44336',
    dtd: '#FF9800',
    active: '#4CAF50',
  },
} as const;

// ============================================================================
// COMPONENT PRIMITIVES
// ============================================================================

export const CARD = {
  backgroundColor: COLORS.card,
  borderRadius: 8,
  padding: SPACING.MD,
  borderWidth: 1,
  borderColor: COLORS.border,
} as const;

export const BUTTON = {
  primary: {
    backgroundColor: COLORS.accent.primary,
    paddingHorizontal: SPACING.LG,
    paddingVertical: SPACING.SM,
    borderRadius: 8,
    minHeight: 44, // Touch target
  },
  secondary: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.LG,
    paddingVertical: SPACING.SM,
    borderRadius: 8,
    minHeight: 44,
  },
  destructive: {
    backgroundColor: COLORS.semantic.error,
    paddingHorizontal: SPACING.LG,
    paddingVertical: SPACING.SM,
    borderRadius: 8,
    minHeight: 44,
  },
} as const;

export const STATUS_PILL = {
  paddingHorizontal: SPACING.XS,
  paddingVertical: 4,
  borderRadius: 4,
} as const;

export const BANNER = {
  info: {
    backgroundColor: '#1A2F4A',
    borderLeftWidth: 4,
    borderLeftColor: COLORS.semantic.info,
    padding: SPACING.MD,
  },
  warning: {
    backgroundColor: '#4A3A1A',
    borderLeftWidth: 4,
    borderLeftColor: COLORS.semantic.warning,
    padding: SPACING.MD,
  },
  error: {
    backgroundColor: '#4A1A1A',
    borderLeftWidth: 4,
    borderLeftColor: COLORS.semantic.error,
    padding: SPACING.MD,
  },
} as const;

// ============================================================================
// ICON SIZE
// ============================================================================

export const ICON_SIZE = {
  SM: 16,
  MD: 20,
  LG: 24,
  XL: 32,
} as const;

// ============================================================================
// LAYOUT CONSTANTS
// ============================================================================

export const LAYOUT = {
  screenPadding: SPACING.MD,
  cardSpacing: SPACING.MD,
  sectionSpacing: SPACING.LG,
} as const;
