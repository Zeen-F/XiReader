// The only eligible item is the last answer of a successfully finished turn.
// Never fall back to an earlier progress message when the final item is empty.
export function completedAnswer(turn) {
  const item = turn?.items?.at(-1);
  if (turn?.status !== 'completed' || turn.error || turn.answerTruncated || turn.retrying ||
      item?.phase === 'commentary' || !item?.id || typeof item.text !== 'string' ||
      !item.text.trim() || item.text.length > 100_000) return null;
  return item;
}
