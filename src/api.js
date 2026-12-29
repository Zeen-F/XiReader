/**
 * @typedef {Error & { status?: number, code?: string, conflictPreserved?: boolean }} ApiError
 */

/**
 * @typedef {{
 *   title?: string,
 *   notesZh?: string,
 *   notesEn?: string,
 *   lastPage?: number,
 *   expectedNotesRevision?: string,
 *   positionWriterId?: string,
 *   positionSequence?: number,
 *   expectedLibraryId?: string,
 * }} DocumentPatchBody
 */

/**
 * Send a request to the local XiReader HTTP API and parse its JSON response.
 *
 * @template [T=any]
 * @param {string} path
 * @param {RequestInit} [options]
 * @returns {Promise<T>}
 */
export async function api(path, options = {}) {
  const { headers, ...rest } = options;
  const response = await fetch(`/api${path}`, {
    ...rest,
    headers: {
      ...(options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    /** @type {ApiError} */
    const error = new Error(data.error || `请求未完成 (${response.status})`);
    error.status = response.status;
    if (typeof data.code === 'string') error.code = data.code;
    if (typeof data.conflictPreserved === 'boolean') error.conflictPreserved = data.conflictPreserved;
    throw error;
  }
  return data;
}

/**
 * Patch document metadata, notes or sequenced reading position.
 *
 * @param {string} id
 * @param {DocumentPatchBody} body
 * @returns {Promise<{ document: import('../shared/types.mjs').DocumentRecord, positionStale?: boolean, positionReplayed?: boolean }>}
 */
export const patchDocument = (id, body) => api(`/documents/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
