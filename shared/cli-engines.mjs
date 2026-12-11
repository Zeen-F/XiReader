export const DEFAULT_CLI_ENGINE = 'codex-cli';

export const CLI_ENGINES = Object.freeze([
  Object.freeze({
    id: 'codex-cli',
    label: 'Codex',
    badge: 'C',
    supportsDocumentRead: true,
  }),
  Object.freeze({
    id: 'antigravity-cli',
    label: 'Antigravity',
    badge: 'A',
    supportsDocumentRead: false,
  }),
]);

export const CLI_ENGINE_IDS = Object.freeze(CLI_ENGINES.map((engine) => engine.id));

const ENGINE_MAP = new Map(CLI_ENGINES.map((engine) => [engine.id, engine]));

/**
 * Returns true if the given value is a supported CLI engine identifier.
 */
export function isCliEngine(value) {
  return typeof value === 'string' && ENGINE_MAP.has(value);
}

/**
 * Normalizes an arbitrary value to a valid CLI engine ID, falling back to DEFAULT_CLI_ENGINE.
 */
export function normalizeCliEngine(value) {
  return isCliEngine(value) ? value : DEFAULT_CLI_ENGINE;
}

/**
 * Returns metadata for the given CLI engine ID, defaulting to DEFAULT_CLI_ENGINE.
 */
export function cliEngineMeta(value) {
  return ENGINE_MAP.get(normalizeCliEngine(value));
}
