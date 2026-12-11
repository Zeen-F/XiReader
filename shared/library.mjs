export const CURRENT_SCHEMA = 5;
export const THEMES = Object.freeze([
  Object.freeze({ id: 'paper', label: '素纸' }),
  Object.freeze({ id: 'ink', label: '墨夜' }),
]);
export const LEGACY_THEME_IDS = Object.freeze(['forest', 'sand', 'slate', 'night']);
export const THEME_IDS = Object.freeze([...THEMES.map(theme => theme.id), ...LEGACY_THEME_IDS]);

export function normalizeTheme(value) {
  if (value === 'ink' || value === 'night') return 'ink';
  if (value === 'paper' || value === 'forest' || value === 'sand' || value === 'slate') return 'paper';
  return null;
}

export function storageTheme(value) {
  if (value === 'paper') return 'forest';
  if (value === 'ink') return 'night';
  return LEGACY_THEME_IDS.includes(value) ? value : null;
}

export const DOCUMENT_DRAG_TYPE = 'application/x-paperdesk-document';
