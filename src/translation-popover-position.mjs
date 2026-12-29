const MARGIN = 12;
const GAP = 8;
const MIN_POPOVER_HEIGHT = 110;
const MAX_POPOVER_HEIGHT = 340;

function clamp(value, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Project normalized [0..1] page rects onto viewport coordinates via paperRect. */
export function selectionAnchorBox(paperRect, rects) {
  if (!paperRect || !Array.isArray(rects) || !rects.length) return null;
  if (![paperRect.left, paperRect.top, paperRect.width, paperRect.height].every(finiteNumber)
    || paperRect.width <= 0 || paperRect.height <= 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const rect of rects) {
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(finiteNumber)) continue;
    if (rect.width <= 0 || rect.height <= 0) continue;
    const x1 = clamp(rect.x, 0, 1);
    const y1 = clamp(rect.y, 0, 1);
    const x2 = clamp(rect.x + rect.width, 0, 1);
    const y2 = clamp(rect.y + rect.height, 0, 1);
    if (x2 <= x1 || y2 <= y1) continue;
    minX = Math.min(minX, x1);
    minY = Math.min(minY, y1);
    maxX = Math.max(maxX, x2);
    maxY = Math.max(maxY, y2);
  }
  if (![minX, minY, maxX, maxY].every(Number.isFinite) || maxX <= minX || maxY <= minY) return null;
  const left = paperRect.left + minX * paperRect.width;
  const top = paperRect.top + minY * paperRect.height;
  const right = paperRect.left + maxX * paperRect.width;
  const bottom = paperRect.top + maxY * paperRect.height;
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/**
 * Compute viewport-clamped popover coordinates anchored directly below or above
 * the selected PDF text, without covering the selected text when space permits.
 */
export function computeTranslationPopoverPosition({
  anchorRect,
  containerRect = null,
  viewport = { width: 1280, height: 800 },
  cardHeight = 150,
  quoteLength = 0,
}) {
  const vw = Math.max(200, finiteNumber(viewport?.width) ? viewport.width : 1280);
  const vh = Math.max(240, finiteNumber(viewport?.height) ? viewport.height : 800);
  const preferredWidth = quoteLength > 0 && quoteLength <= 36 ? 316 : 396;
  const maxAllowedWidth = Math.max(180, vw - MARGIN * 2);
  const width = Math.round(Math.min(preferredWidth, maxAllowedWidth));

  const hasContainer = containerRect
    && [containerRect.left, containerRect.top, containerRect.right, containerRect.bottom, containerRect.width, containerRect.height].every(finiteNumber)
    && containerRect.width > 0 && containerRect.height > 0;

  let safeTop = hasContainer ? Math.max(MARGIN, containerRect.top + 6) : MARGIN;
  let safeBottom = hasContainer ? Math.min(vh - MARGIN, containerRect.bottom - 6) : vh - MARGIN;
  if (safeBottom - safeTop < MIN_POPOVER_HEIGHT) {
    safeTop = MARGIN;
    safeBottom = vh - MARGIN;
  }

  let horizMin = MARGIN;
  let horizMax = Math.max(MARGIN, vw - MARGIN - width);
  if (hasContainer && containerRect.width >= width + 16) {
    const cMin = Math.max(MARGIN, containerRect.left + 8);
    const cMax = Math.min(vw - MARGIN - width, containerRect.right - width - 8);
    if (cMax >= cMin) {
      horizMin = cMin;
      horizMax = cMax;
    }
  }

  const neededHeight = clamp(finiteNumber(cardHeight) ? cardHeight : 150, 90, MAX_POPOVER_HEIGHT);
  const validAnchor = anchorRect
    && [anchorRect.left, anchorRect.top, anchorRect.right, anchorRect.bottom].every(finiteNumber)
    && anchorRect.right > anchorRect.left
    && anchorRect.bottom > anchorRect.top
    && anchorRect.bottom > safeTop - 36
    && anchorRect.top < safeBottom + 36;

  if (!validAnchor) {
    const maxHeight = Math.round(clamp(safeBottom - safeTop, MIN_POPOVER_HEIGHT, MAX_POPOVER_HEIGHT));
    const used = Math.min(neededHeight, maxHeight);
    const top = Math.round(clamp(safeBottom - used, safeTop, Math.max(safeTop, safeBottom - used)));
    const preferredLeft = hasContainer ? containerRect.right - width - 16 : vw - width - 16;
    const left = Math.round(clamp(preferredLeft, horizMin, horizMax));
    return { left, top, width, maxHeight, placement: 'fallback', arrowLeft: null };
  }

  const spaceBelow = safeBottom - (anchorRect.bottom + GAP);
  const spaceAbove = (anchorRect.top - GAP) - safeTop;
  let placement = 'fallback';
  let top;
  let maxHeight;

  if (spaceBelow >= neededHeight || (spaceBelow >= MIN_POPOVER_HEIGHT && spaceBelow >= spaceAbove)) {
    placement = 'below';
    const naturalTop = Math.max(safeTop, anchorRect.bottom + GAP);
    maxHeight = clamp(safeBottom - naturalTop, MIN_POPOVER_HEIGHT, MAX_POPOVER_HEIGHT);
    const used = Math.min(neededHeight, maxHeight);
    top = clamp(naturalTop, safeTop, Math.max(safeTop, safeBottom - used));
    maxHeight = clamp(safeBottom - top, MIN_POPOVER_HEIGHT, MAX_POPOVER_HEIGHT);
  } else if (spaceAbove >= MIN_POPOVER_HEIGHT) {
    placement = 'above';
    maxHeight = clamp(spaceAbove, MIN_POPOVER_HEIGHT, MAX_POPOVER_HEIGHT);
    const used = Math.min(neededHeight, maxHeight);
    top = clamp(anchorRect.top - GAP - used, safeTop, Math.max(safeTop, anchorRect.top - GAP - MIN_POPOVER_HEIGHT));
    maxHeight = clamp(anchorRect.top - GAP - top, MIN_POPOVER_HEIGHT, MAX_POPOVER_HEIGHT);
  } else {
    placement = 'fallback';
    maxHeight = clamp(safeBottom - safeTop, MIN_POPOVER_HEIGHT, MAX_POPOVER_HEIGHT);
    const used = Math.min(neededHeight, maxHeight);
    top = clamp(safeBottom - used, safeTop, Math.max(safeTop, safeBottom - used));
  }

  const left = Math.round(clamp(anchorRect.left, horizMin, horizMax));
  let arrowLeft = null;
  if (placement === 'below' || placement === 'above') {
    const overlapLeft = Math.max(left, anchorRect.left);
    const overlapRight = Math.min(left + width, anchorRect.right);
    if (overlapRight > overlapLeft) {
      const targetX = (overlapLeft + overlapRight) / 2;
      arrowLeft = Math.round(clamp(targetX - left, 18, width - 18));
    }
  }

  return {
    left,
    top: Math.round(top),
    width,
    maxHeight: Math.round(maxHeight),
    placement,
    arrowLeft,
  };
}
