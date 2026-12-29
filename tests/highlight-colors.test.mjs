import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HIGHLIGHT_COLORS,
  HIGHLIGHT_COLOR_IDS,
  hitTestPageHighlight,
  isHighlightColor,
  isPureHighlight,
} from '../shared/highlight-colors.mjs';

test('highlight color palette exposes 6 distinct valid colors', () => {
  assert.deepEqual(HIGHLIGHT_COLOR_IDS, ['yellow', 'green', 'blue', 'purple', 'orange', 'pink']);
  assert.equal(HIGHLIGHT_COLORS.length, 6);
  for (const id of HIGHLIGHT_COLOR_IDS) assert.equal(isHighlightColor(id), true);
  for (const bad of ['magenta', 'red', '', null, undefined, 42]) assert.equal(isHighlightColor(bad), false);
});

test('isPureHighlight distinguishes empty text highlights from commented and region annotations', () => {
  assert.equal(isPureHighlight({ kind: 'text', comment: '' }), true);
  assert.equal(isPureHighlight({ kind: 'text', comment: '   \n\t ' }), true);
  assert.equal(isPureHighlight({ kind: 'text', comment: '有实质批注' }), false);
  assert.equal(isPureHighlight({ kind: 'region', comment: '' }), false);
  assert.equal(isPureHighlight(null), false);
});

test('hitTestPageHighlight prefers text highlights over enclosing regions and picks smallest matching area', () => {
  const region = {
    id: 'region-1', kind: 'region', createdAt: '2026-01-01T00:00:01Z',
    rects: [{ x: 0.1, y: 0.1, width: 0.6, height: 0.4 }],
  };
  const wideText = {
    id: 'text-wide', kind: 'text', createdAt: '2026-01-01T00:00:02Z',
    rects: [{ x: 0.12, y: 0.2, width: 0.5, height: 0.04 }],
  };
  const tightText = {
    id: 'text-tight', kind: 'text', createdAt: '2026-01-01T00:00:03Z',
    rects: [{ x: 0.2, y: 0.2, width: 0.1, height: 0.04 }],
  };

  assert.equal(hitTestPageHighlight([region, wideText, tightText], 0.25, 0.22)?.id, 'text-tight');
  assert.equal(hitTestPageHighlight([region, wideText, tightText], 0.5, 0.22)?.id, 'text-wide');
  assert.equal(hitTestPageHighlight([region, wideText, tightText], 0.15, 0.4)?.id, 'region-1');
  assert.equal(hitTestPageHighlight([region, wideText, tightText], 0.9, 0.9), null);
});
