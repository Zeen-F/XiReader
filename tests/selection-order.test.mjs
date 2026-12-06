import test from 'node:test';
import assert from 'node:assert/strict';
import { orderTextItems } from '../src/selection.js';

test('IEEE two-column layout with spanning figure captions, tight gutter and copyright footer keeps left column contiguous', () => {
  // Simulates an IEEE JSSC 2-column page (width 600, gutter ~11px = 1.8% of width,
  // height 14px) with source items interleaved row-by-row across left & right columns,
  // a centered spanning Fig. 2 caption, shared paragraph gaps, and a full-width copyright footer.
  const items = [
    // Spanning Fig. 1 at top
    { id: 'fig1', x: 90, y: 20, width: 420, height: 14 },
    // Upper 2-col band (interleaved row-by-row in raw PDF order)
    { id: 'uL1', x: 30, y: 50, width: 264, height: 14 },
    { id: 'uR1', x: 306, y: 50, width: 264, height: 14 },
    { id: 'uL2', x: 30, y: 68, width: 264, height: 14 },
    { id: 'uR2', x: 306, y: 68, width: 264, height: 14 },
    // Spanning Fig. 2 caption across center
    { id: 'fig2', x: 85, y: 100, width: 430, height: 14 },
    // Lower 2-col band with a shared paragraph break between y=150 and y=180
    // (must NOT split left paragraph 1 and left paragraph 2 with right paragraph 1!)
    { id: 'l1', x: 30, y: 132, width: 264, height: 14 },
    { id: 'r1', x: 306, y: 132, width: 264, height: 14 },
    { id: 'l2', x: 30, y: 150, width: 264, height: 14 },
    { id: 'r2', x: 306, y: 150, width: 264, height: 14 },
    // Paragraph break in both columns (y=180), staggered slightly
    { id: 'l3', x: 60, y: 182, width: 210, height: 14 }, // II. THEORETICAL ANALYSIS
    { id: 'r3', x: 306, y: 178, width: 264, height: 14 }, // The frequency response...
    { id: 'l4', x: 30, y: 200, width: 264, height: 14 }, // This section analyzes...
    { id: 'r4', x: 306, y: 196, width: 264, height: 14 }, // high-frequency differential...
    { id: 'l5', x: 30, y: 218, width: 264, height: 14 },
    { id: 'r5', x: 306, y: 214, width: 264, height: 14 },
    // Full-width IEEE copyright footer
    { id: 'footer', x: 70, y: 260, width: 460, height: 12 },
  ];

  const ordered = orderTextItems(items).map(item => item.id);
  assert.deepEqual(ordered, [
    'fig1',
    'uL1', 'uL2', 'uR1', 'uR2',
    'fig2',
    'l1', 'l2', 'l3', 'l4', 'l5',
    'r1', 'r2', 'r3', 'r4', 'r5',
    'footer',
  ]);
});

test('two-column page with a small stray OCR speck near the gutter still keeps left and right columns separated', () => {
  const items = [
    { id: 'l1', x: 30, y: 40, width: 262, height: 14 },
    { id: 'r1', x: 306, y: 40, width: 262, height: 14 },
    { id: 'l2', x: 30, y: 58, width: 262, height: 14 },
    { id: 'speck', x: 294, y: 58, width: 8, height: 10 },
    { id: 'r2', x: 306, y: 58, width: 262, height: 14 },
    { id: 'l3', x: 30, y: 76, width: 262, height: 14 },
    { id: 'r3', x: 306, y: 76, width: 262, height: 14 },
    { id: 'l4', x: 30, y: 94, width: 262, height: 14 },
    { id: 'r4', x: 306, y: 94, width: 262, height: 14 },
  ];
  const ordered = orderTextItems(items).map(item => item.id);
  // All left-column lines must appear before any right-column line.
  const maxLeft = Math.max(ordered.indexOf('l1'), ordered.indexOf('l2'), ordered.indexOf('l3'), ordered.indexOf('l4'));
  const minRight = Math.min(ordered.indexOf('r1'), ordered.indexOf('r2'), ordered.indexOf('r3'), ordered.indexOf('r4'));
  assert.ok(maxLeft < minRight, `Expected all left lines before right lines, got ${JSON.stringify(ordered)}`);
});

test('single-column page with wide lines is never falsely split into columns', () => {
  const items = [
    { id: 'p1', x: 40, y: 40, width: 500, height: 14 },
    { id: 'p2', x: 40, y: 58, width: 495, height: 14 },
    { id: 'p3', x: 40, y: 76, width: 510, height: 14 },
    { id: 'p4', x: 40, y: 94, width: 240, height: 14 },
    { id: 'p5', x: 40, y: 120, width: 505, height: 14 },
    { id: 'p6', x: 40, y: 138, width: 490, height: 14 },
  ];
  assert.deepEqual(orderTextItems(items).map(item => item.id), ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
});
