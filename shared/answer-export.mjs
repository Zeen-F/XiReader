/**
 * Return the final answer item of a successfully completed turn, or null.
 * Never falls back to an earlier progress message when the final item is empty.
 *
 * @param {import('./types.mjs').CodexTurn | null | undefined} turn
 * @returns {import('./types.mjs').CodexTurnItem | null}
 */
export function completedAnswer(turn) {
  const item = turn?.items?.at(-1);
  if (turn?.status !== 'completed' || turn.error || turn.answerTruncated || turn.retrying ||
      item?.phase === 'commentary' || !item?.id || typeof item.text !== 'string' ||
      !item.text.trim() || item.text.length > 100_000) return null;
  return item;
}
