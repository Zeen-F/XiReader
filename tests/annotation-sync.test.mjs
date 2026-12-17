import assert from 'node:assert/strict';
import test from 'node:test';
import {
  annotationBadgeSnippet,
  annotationDisplayText,
  computeVisibleAnnotations,
  layoutPageNoteBadges,
} from '../shared/annotation-sync.mjs';

test('annotationDisplayText removes internal Codex source link lines and keeps real text', () => {
  const url = `xireader-message://${'a'.repeat(64)}/00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002/00000000-0000-4000-8000-000000000003`;
  const input = `推导结论：\n\n[查看原对话](${url})\n\n补充说明`;
  assert.equal(annotationDisplayText(input), '推导结论：\n\n补充说明');
  assert.equal(annotationBadgeSnippet({ kind: 'text', comment: '### **重要**：$T_{skew}$ 推导' }), '重要 ：$T {skew}$ 推导');
  assert.equal(annotationBadgeSnippet({ kind: 'region', comment: '' }), '区域批注（点击查看）');
});

test('layoutPageNoteBadges skips pure highlights and nudges colliding badges apart', () => {
  const annotations = [
    { id: 'pure', kind: 'text', comment: '', rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.03 }] },
    { id: 'note-1', kind: 'text', comment: '第一条批注', createdAt: '2026-01-01T00:00:01Z', rects: [{ x: 0.1, y: 0.3, width: 0.4, height: 0.03 }] },
    { id: 'note-2', kind: 'text', comment: '第二条紧邻批注', createdAt: '2026-01-01T00:00:02Z', rects: [{ x: 0.1, y: 0.305, width: 0.4, height: 0.03 }] },
    { id: 'region-1', kind: 'region', comment: '', createdAt: '2026-01-01T00:00:03Z', rects: [{ x: 0.2, y: 0.5, width: 0.5, height: 0.2 }] },
  ];
  const badges = layoutPageNoteBadges(annotations, 800, 1000);
  assert.deepEqual(badges.map(b => b.annotation.id), ['note-1', 'note-2', 'region-1']);
  assert.ok(badges[1].x > badges[0].x, 'Colliding badge must nudge horizontally so both stay clickable');
  assert.equal(badges[2].y, 0.5);
});

test('computeVisibleAnnotations identifies visible notes and selects primary closest to reading focus line', () => {
  const annotations = [
    { id: 'pure', page: 1, kind: 'text', comment: '', rects: [{ x: 0.1, y: 0.25, width: 0.3, height: 0.03 }] },
    { id: 'offscreen-top', page: 1, kind: 'text', comment: '上方不可见', rects: [{ x: 0.1, y: 0.02, width: 0.3, height: 0.03 }] },
    { id: 'top-visible', page: 1, kind: 'text', comment: '靠近焦点线', rects: [{ x: 0.1, y: 0.35, width: 0.3, height: 0.03 }] },
    { id: 'bottom-visible', page: 1, kind: 'text', comment: '页面下方', rects: [{ x: 0.1, y: 0.85, width: 0.3, height: 0.03 }] },
    { id: 'page-2', page: 2, kind: 'text', comment: '第二页顶部', rects: [{ x: 0.1, y: 0.1, width: 0.3, height: 0.03 }] },
  ];
  // Page 1 spans y=-100..900, Page 2 spans y=924..1924, viewport is y=0..800 (focusY = 224)
  const pageBounds = new Map([
    [1, { top: -100, height: 1000 }],
    [2, { top: 924, height: 1000 }],
  ]);
  const viewport = { top: 0, bottom: 800, height: 800 };
  const result = computeVisibleAnnotations(annotations, pageBounds, viewport, 1);
  assert.deepEqual(result.visibleIds, ['top-visible', 'bottom-visible']);
  assert.equal(result.primaryId, 'top-visible');
});
