export const CURRENT_SCHEMA = 5;
/** @type {readonly Readonly<{ id: import('./types.mjs').ThemeId, label: string }>[]} */
export const THEMES = Object.freeze([
  Object.freeze({ id: 'paper', label: '素纸' }),
  Object.freeze({ id: 'ink', label: '墨夜' }),
]);
/** @type {readonly import('./types.mjs').LegacyThemeId[]} */
export const LEGACY_THEME_IDS = Object.freeze(['forest', 'sand', 'slate', 'night']);
export const THEME_IDS = Object.freeze([...THEMES.map(theme => theme.id), ...LEGACY_THEME_IDS]);

/**
 * @param {unknown} value
 * @returns {import('./types.mjs').ThemeId | null}
 */
export function normalizeTheme(value) {
  if (value === 'ink' || value === 'night') return 'ink';
  if (value === 'paper' || value === 'forest' || value === 'sand' || value === 'slate') return 'paper';
  return null;
}

/**
 * @param {unknown} value
 * @returns {import('./types.mjs').LegacyThemeId | null}
 */
export function storageTheme(value) {
  if (value === 'paper') return 'forest';
  if (value === 'ink') return 'night';
  return typeof value === 'string' && LEGACY_THEME_IDS.includes(/** @type {import('./types.mjs').LegacyThemeId} */ (value))
    ? /** @type {import('./types.mjs').LegacyThemeId} */ (value)
    : null;
}

export const DOCUMENT_DRAG_TYPE = 'application/x-paperdesk-document';
