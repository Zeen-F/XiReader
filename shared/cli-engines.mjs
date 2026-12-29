/** @type {import('./types.mjs').CliEngineId} */
export const DEFAULT_CLI_ENGINE = 'codex-cli';

/** @type {readonly import('./types.mjs').CliEngineMeta[]} */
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

/** @type {Map<string, import('./types.mjs').CliEngineMeta>} */
const ENGINE_MAP = new Map(CLI_ENGINES.map((engine) => [engine.id, engine]));

/**
 * Returns true if the given value is a supported CLI engine identifier.
 * @param {unknown} value
 * @returns {value is import('./types.mjs').CliEngineId}
 */
export function isCliEngine(value) {
  return typeof value === 'string' && ENGINE_MAP.has(value);
}

/**
 * Normalizes an arbitrary value to a valid CLI engine ID, falling back to DEFAULT_CLI_ENGINE.
 * @param {unknown} value
 * @returns {import('./types.mjs').CliEngineId}
 */
export function normalizeCliEngine(value) {
  return isCliEngine(value) ? value : DEFAULT_CLI_ENGINE;
}

/**
 * Returns metadata for the given CLI engine ID, defaulting to DEFAULT_CLI_ENGINE.
 * @param {unknown} value
 * @returns {import('./types.mjs').CliEngineMeta}
 */
export function cliEngineMeta(value) {
  return /** @type {import('./types.mjs').CliEngineMeta} */ (ENGINE_MAP.get(normalizeCliEngine(value)));
}
