import { isPureHighlight } from './highlight-colors.mjs';
import { codexMessageSources } from './codex-message-source.mjs';

const SOURCE_LINK_LINE = /^\s*\[查看原对话\]\((xireader-message:\/\/[^()\s]+)\)\s*$/gim;

/**
 * Strip standalone internal Codex source-link lines for display in cards and popovers.
 * @param {string | null | undefined} text
 * @returns {string}
 */
export function annotationDisplayText(text) {
  if (!text) return '';
  const cleaned = String(text)
    .replace(SOURCE_LINK_LINE, (line, url) => (codexMessageSources(url)[0]?.url === url ? '' : line))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned || String(text);
}

/**
 * Short plain-text summary for accessible badge tooltips.
 * @param {Partial<import('./types.mjs').AnnotationRecord> | null | undefined} annotation
 * @param {number} [maxLength]
 * @returns {string}
 */
export function annotationBadgeSnippet(annotation, maxLength = 64) {
  const raw = annotationDisplayText(annotation?.comment || '')
    .replace(/[`*_#>\[\]\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return annotation?.kind === 'region' ? '区域批注（点击查看）' : '查看批注';
  return raw.length > maxLength ? `${raw.slice(0, maxLength - 1)}…` : raw;
}

/**
 * Compute normalized (0..1) anchor positions for inline note badges on one PDF page.
 * Only substantive annotations (non-pure highlights) receive badges.
 * Applies lightweight horizontal nudging when two badges would visually overlap.
 *
 * @param {import('./types.mjs').AnnotationRecord[]} pageAnnotations
 * @param {number} [pageWidth]
 * @param {number} [pageHeight]
 * @returns {Array<{ annotation: import('./types.mjs').AnnotationRecord, x: number, y: number }>}
 */
export function layoutPageNoteBadges(pageAnnotations, pageWidth = 700, pageHeight = 900) {
  const safeW = Math.max(120, Number(pageWidth) || 700);
  const safeH = Math.max(120, Number(pageHeight) || 900);
  const minDx = 20 / safeW;
  const minDy = 18 / safeH;

  const candidates = pageAnnotations
    .filter(annotation => annotation && !isPureHighlight(annotation) && Array.isArray(annotation.rects) && annotation.rects.length > 0)
    .map(annotation => {
      const anchor = annotation.kind === 'region' ? annotation.rects[0] : annotation.rects[annotation.rects.length - 1];
      const rawX = anchor.x + anchor.width;
      const rawY = annotation.kind === 'region' ? anchor.y : anchor.y + anchor.height * 0.12;
      return {
        annotation,
        x: Math.max(0.02, Math.min(0.975, rawX)),
        y: Math.max(0.015, Math.min(0.975, rawY)),
      };
    })
    .sort((a, b) => a.y - b.y || a.x - b.x || String(a.annotation.createdAt || '').localeCompare(String(b.annotation.createdAt || '')));

  /** @type {Array<{ annotation: import('./types.mjs').AnnotationRecord, x: number, y: number }>} */
  const placed = [];
  for (const item of candidates) {
    let { x, y } = item;
    for (let attempt = 0; attempt < 6; attempt++) {
      const collides = placed.some(prev => Math.abs(prev.x - x) < minDx && Math.abs(prev.y - y) < minDy);
      if (!collides) break;
      if (x + minDx <= 0.975) x += minDx;
      else y = Math.min(0.975, y + minDy);
    }
    placed.push({ annotation: item.annotation, x, y });
  }
  return placed;
}

/**
 * Determine which annotations are currently visible inside the reader viewport
 * and which single annotation is closest to the upper-third reading focus line.
 *
 * @param {import('./types.mjs').AnnotationRecord[]} annotations
 * @param {Map<number, {top: number, height: number}>|Record<number, {top: number, height: number}>} pageBounds
 * @param {{top: number, bottom: number, height: number}} viewportBounds
 * @param {number} currentPage
 * @returns {{ visibleIds: string[], primaryId: string | null }}
 */
export function computeVisibleAnnotations(annotations, pageBounds, viewportBounds, currentPage) {
  if (!Array.isArray(annotations) || !annotations.length || !viewportBounds || viewportBounds.height <= 0) {
    return { visibleIds: [], primaryId: null };
  }
  /** @param {number} page */
  const getBounds = page => (pageBounds instanceof Map ? pageBounds.get(page) : pageBounds?.[page]);
  const focusY = viewportBounds.top + viewportBounds.height * 0.28;
  const visibleIds = [];
  let primaryId = null;
  let primaryScore = Infinity;

  for (const annotation of annotations) {
    if (!annotation || isPureHighlight(annotation) || !Array.isArray(annotation.rects) || !annotation.rects.length) continue;
    const paper = getBounds(annotation.page);
    if (!paper || paper.height <= 0) continue;

    let minTop = Infinity;
    let maxBottom = -Infinity;
    for (const rect of annotation.rects) {
      const rTop = paper.top + rect.y * paper.height;
      const rBottom = rTop + rect.height * paper.height;
      if (rTop < minTop) minTop = rTop;
      if (rBottom > maxBottom) maxBottom = rBottom;
    }

    if (maxBottom < viewportBounds.top + 4 || minTop > viewportBounds.bottom - 4) continue;
    visibleIds.push(annotation.id);

    const centerY = (minTop + maxBottom) / 2;
    const pagePenalty = annotation.page === currentPage ? 0 : viewportBounds.height * 0.6;
    const score = Math.abs(centerY - focusY) + pagePenalty;
    if (score < primaryScore) {
      primaryScore = score;
      primaryId = annotation.id;
    }
  }

  return { visibleIds, primaryId };
}
