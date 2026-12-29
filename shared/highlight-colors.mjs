/** @type {readonly Readonly<{ id: import('./types.mjs').HighlightColorId, label: string }>[]} */
export const HIGHLIGHT_COLORS = Object.freeze([
  { id: 'yellow', label: '黄色' },
  { id: 'green', label: '绿色' },
  { id: 'blue', label: '蓝色' },
  { id: 'purple', label: '紫色' },
  { id: 'orange', label: '橙色' },
  { id: 'pink', label: '粉色' },
]);

export const HIGHLIGHT_COLOR_IDS = Object.freeze(HIGHLIGHT_COLORS.map(color => color.id));
/** @type {Set<string>} */
export const HIGHLIGHT_COLOR_SET = new Set(HIGHLIGHT_COLOR_IDS);
export const HIGHLIGHT_COLOR_LABELS = Object.freeze(
  Object.fromEntries(HIGHLIGHT_COLORS.map(color => [color.id, color.label])),
);

/**
 * @param {unknown} value
 * @returns {value is import('./types.mjs').HighlightColorId}
 */
export function isHighlightColor(value) {
  return typeof value === 'string' && HIGHLIGHT_COLOR_SET.has(value);
}

/**
 * Pure highlights are text highlights without user commentary. They stay on
 * the PDF page (and remain persisted/removable), while keeping the main
 * annotation panel focused on substantive notes and region captures.
 *
 * @param {Partial<import('./types.mjs').AnnotationRecord> | null | undefined} annotation
 * @returns {boolean}
 */
export function isPureHighlight(annotation) {
  return Boolean(annotation) && annotation?.kind === 'text' && !String(annotation.comment || '').trim();
}

/**
 * Hit-test normalized PDF page coordinates (0..1) against highlights on a page.
 * Prefers text highlights over enclosing region boxes, then smallest total area.
 *
 * @param {import('./types.mjs').AnnotationRecord[]} pageAnnotations
 * @param {number} nx
 * @param {number} ny
 * @param {number} [padX]
 * @param {number} [padY]
 * @returns {import('./types.mjs').AnnotationRecord | null}
 */
export function hitTestPageHighlight(pageAnnotations, nx, ny, padX = 0.005, padY = 0.005) {
  /** @type {import('./types.mjs').AnnotationRecord | null} */
  let best = null;
  let bestScore = Infinity;
  for (const annotation of pageAnnotations) {
    if (!Array.isArray(annotation?.rects)) continue;
    let hit = false;
    let totalArea = 0;
    for (const rect of annotation.rects) {
      totalArea += rect.width * rect.height;
      if (nx >= rect.x - padX && nx <= rect.x + rect.width + padX
        && ny >= rect.y - padY && ny <= rect.y + rect.height + padY) {
        hit = true;
      }
    }
    if (!hit) continue;
    const kindPenalty = annotation.kind === 'region' ? 10 : 0;
    const score = kindPenalty + totalArea;
    if (score < bestScore || (score === bestScore && String(annotation.createdAt || '').localeCompare(String(best?.createdAt || '')) > 0)) {
      best = annotation;
      bestScore = score;
    }
  }
  return best;
}
