const HISTORY_KEY_PREFIX = 'paperdesk-translation-history-v1:';
export const MAX_HISTORY_ITEMS = 60;
const MAX_TEXT = 10_000;
const PROVIDERS = new Set(['baidu', 'azure', 'deepl', 'openai-compatible']);
const TARGETS = new Set(['zh', 'en']);

function historyStorageKey(scope) {
  return `${HISTORY_KEY_PREFIX}${encodeURIComponent(scope || 'default')}`;
}

function sanitizeText(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  return trimmed.length > MAX_TEXT ? trimmed.slice(0, MAX_TEXT) : trimmed;
}

/** Strictly whitelist safe display fields; credentials never enter history. */
export function sanitizeHistoryEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const documentId = typeof raw.documentId === 'string' && raw.documentId.trim() ? raw.documentId.trim() : '';
  const page = Number(raw.page);
  const quote = sanitizeText(raw.quote);
  const translatedText = sanitizeText(raw.translatedText);
  const to = TARGETS.has(raw.to) ? raw.to : 'zh';
  if (!documentId || !Number.isSafeInteger(page) || page < 1 || !quote || !translatedText) return null;
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim()
    : `${documentId}:${page}:${to}:${Number(raw.createdAt) || Date.now()}`;
  const from = typeof raw.from === 'string' && /^[a-z-]{2,12}$/i.test(raw.from) ? raw.from.toLowerCase() : 'auto';
  const provider = PROVIDERS.has(raw.provider) ? raw.provider : '';
  const documentTitle = typeof raw.documentTitle === 'string' ? raw.documentTitle.trim().slice(0, 200) : '';
  const createdAt = Number.isSafeInteger(raw.createdAt) && raw.createdAt > 0 ? raw.createdAt : Date.now();
  return {
    id,
    documentId,
    documentTitle,
    page,
    quote,
    translatedText,
    from,
    to,
    provider,
    cached: Boolean(raw.cached),
    createdAt,
  };
}

export function readTranslationHistory(storage, scope) {
  if (!storage) return [];
  try {
    const raw = storage.getItem(historyStorageKey(scope));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const clean = [];
    const seen = new Set();
    for (const item of parsed) {
      const entry = sanitizeHistoryEntry(item);
      if (!entry || seen.has(entry.id)) continue;
      seen.add(entry.id);
      clean.push(entry);
      if (clean.length >= MAX_HISTORY_ITEMS) break;
    }
    return clean;
  } catch {
    return [];
  }
}

export function saveTranslationHistory(storage, scope, items) {
  if (!storage) return false;
  const clean = (Array.isArray(items) ? items : []).map(sanitizeHistoryEntry).filter(Boolean).slice(0, MAX_HISTORY_ITEMS);
  const key = historyStorageKey(scope);
  try {
    if (!clean.length) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(clean));
    return true;
  } catch {
    try {
      storage.setItem(key, JSON.stringify(clean.slice(0, 20)));
      return true;
    } catch {
      return false;
    }
  }
}

export function recordTranslationHistory(items, rawEntry, { maxItems = MAX_HISTORY_ITEMS } = {}) {
  const entry = sanitizeHistoryEntry(rawEntry);
  if (!entry) return Array.isArray(items) ? items : [];
  const current = Array.isArray(items) ? items : [];
  const filtered = current.filter(item =>
    !(item.documentId === entry.documentId && item.page === entry.page && item.quote === entry.quote && item.to === entry.to)
    && item.id !== entry.id,
  );
  return [entry, ...filtered].slice(0, Math.max(1, maxItems));
}

export function removeTranslationHistoryItem(items, id) {
  return (Array.isArray(items) ? items : []).filter(item => item.id !== id);
}

export function clearTranslationHistoryForDocument(items, documentId) {
  const list = Array.isArray(items) ? items : [];
  if (!documentId) return [];
  return list.filter(item => item.documentId !== documentId);
}
