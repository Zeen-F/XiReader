import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTranslationPopoverPosition, selectionAnchorBox } from '../src/translation-popover-position.mjs';

test('selectionAnchorBox computes union viewport bounds from normalized page rects', () => {
  const paperRect = { left: 200, top: 100, width: 600, height: 800 };
  const box = selectionAnchorBox(paperRect, [
    { x: 0.1, y: 0.2, width: 0.4, height: 0.03 },
    { x: 0.1, y: 0.24, width: 0.25, height: 0.03 },
  ]);
  assert.deepEqual(box, {
    left: 260,
    top: 260,
    right: 500,
    bottom: 316,
    width: 240,
    height: 56,
  });
  assert.equal(selectionAnchorBox(paperRect, []), null);
  assert.equal(selectionAnchorBox({ left: 0, top: 0, width: 0, height: 100 }, [{ x: 0.1, y: 0.1, width: 0.2, height: 0.1 }]), null);
});

test('popover anchors below selection when room exists and flips above near bottom', () => {
  const containerRect = { left: 240, top: 44, right: 1080, bottom: 960, width: 840, height: 916 };
  const viewport = { width: 1440, height: 1000 };

  const below = computeTranslationPopoverPosition({
    anchorRect: { left: 320, top: 200, right: 480, bottom: 224 },
    containerRect,
    viewport,
    cardHeight: 150,
    quoteLength: 18,
  });
  assert.equal(below.placement, 'below');
  assert.equal(below.top, 232);
  assert.equal(below.left, 320);
  assert.equal(below.width, 316);
  assert.ok(below.arrowLeft >= 18 && below.arrowLeft <= below.width - 18);

  const above = computeTranslationPopoverPosition({
    anchorRect: { left: 320, top: 880, right: 620, bottom: 920 },
    containerRect,
    viewport,
    cardHeight: 160,
    quoteLength: 90,
  });
  assert.equal(above.placement, 'above');
  assert.ok(above.top + 160 <= 880 - 8 + 1);
  assert.equal(above.width, 396);
});

test('popover stays clamped inside narrow viewports and handles missing anchor', () => {
  const viewport = { width: 688, height: 853 };
  const narrow = computeTranslationPopoverPosition({
    anchorRect: { left: 560, top: 300, right: 670, bottom: 325 },
    containerRect: { left: 0, top: 44, right: 688, bottom: 853, width: 688, height: 809 },
    viewport,
    cardHeight: 160,
    quoteLength: 80,
  });
  assert.ok(narrow.left >= 12);
  assert.ok(narrow.left + narrow.width <= viewport.width - 12);
  assert.ok(narrow.top >= 12);

  const fallback = computeTranslationPopoverPosition({
    anchorRect: null,
    containerRect: null,
    viewport,
    cardHeight: 150,
    quoteLength: 20,
  });
  assert.equal(fallback.placement, 'fallback');
  assert.equal(fallback.arrowLeft, null);
  assert.ok(fallback.left >= 0 && fallback.left + fallback.width <= viewport.width);
});
