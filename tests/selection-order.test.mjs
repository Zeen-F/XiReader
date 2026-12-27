import test from 'node:test';
import assert from 'node:assert/strict';
import { orderTextItems } from '../src/selection.js';

test('a tall marginal run cannot pull contact lines or diagram labels into the body', () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({
    id: `row-${i}`, x: 90, y: 40 + 18 * i, width: 420, height: 14,
  }));
  const extras = [
    { id: 'contact', x: 90, y: 215, width: 170, height: 12 },
    { id: 'diagram', x: 140, y: 260, width: 160, height: 12 },
    { id: 'stamp', x: 18, y: 73, width: 21, height: 265 },
  ];
  const ordered = orderTextItems([...extras, ...rows]);
  assert.deepEqual(ordered.map(item => item.id), [...rows, ...extras].map(item => item.id));
  assert.equal(new Set(ordered.map(item => item.line)).size, ordered.length);
});

test('sideways labels are independent of narrow upright glyphs and page column detection', () => {
  const items = [
    { id: 'label', x: 291, y: 48, width: 12, height: 36, angle: 90 },
    { id: 'l1', x: 40, y: 40, width: 230, height: 14 },
    { id: 'r1', x: 310, y: 40, width: 240, height: 14 },
    { id: 'i', x: 271, y: 40, width: 3, height: 14 },
    { id: 'l2', x: 40, y: 65, width: 230, height: 14 },
    { id: 'r2', x: 310, y: 65, width: 240, height: 14 },
  ];
  const ordered = orderTextItems(items);
  assert.deepEqual(ordered.map(item => item.id), ['l1', 'i', 'l2', 'r1', 'r2', 'label']);
  assert.equal(ordered[0].line, ordered[1].line);
});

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

test('skewed IEEE scanned page where a 46%-wide left-column line leans slightly past splitX keeps left and right columns strictly separated', () => {
  // Reproduces real 1989 IEEE JSSC scan: text box width ~720 (x=80..800), height=17,
  // right-column Fig. 2 caption starts at x=442, and one skewed left-column line
  // ("This section analyzes...") leans 3px right to x=440 while most left lines end ~431.
  const items = [
    { id: 'lTop1', x: 80, y: 30, width: 350, height: 17 },
    { id: 'lTop2', x: 80, y: 52, width: 348, height: 17 },
    { id: 'lTop3', x: 80, y: 74, width: 351, height: 17 },
    { id: 'rFig2', x: 442, y: 200, width: 350, height: 14 },
    { id: 'lHead', x: 110, y: 320, width: 290, height: 17 },
    { id: 'rFreq1', x: 452, y: 300, width: 340, height: 17 },
    { id: 'rFreq2', x: 444, y: 322, width: 350, height: 17 },
    { id: 'lSec1', x: 80, y: 378, width: 360, height: 17 }, // leans to x=440 (46%+ of width!)
    { id: 'rFreq3', x: 445, y: 344, width: 348, height: 17 },
    { id: 'lSec2', x: 80, y: 400, width: 352, height: 17 },
    { id: 'rFreq4', x: 445, y: 366, width: 348, height: 17 },
    { id: 'lSec3', x: 80, y: 422, width: 350, height: 17 },
    { id: 'lSec4', x: 80, y: 444, width: 350, height: 17 },
    { id: 'lManu', x: 85, y: 700, width: 340, height: 13 },
    { id: 'rWhere', x: 443, y: 620, width: 350, height: 17 },
    { id: 'rSolv', x: 443, y: 690, width: 350, height: 17 },
    // True full-width copyright footer crossing both sides substantially
    { id: 'ieeeFooter', x: 260, y: 840, width: 360, height: 14 },
  ];

  const ordered = orderTextItems(items).map(item => item.id);
  const leftIds = ['lTop1', 'lTop2', 'lTop3', 'lHead', 'lSec1', 'lSec2', 'lSec3', 'lSec4', 'lManu'];
  const rightIds = ['rFig2', 'rFreq1', 'rFreq2', 'rFreq3', 'rFreq4', 'rWhere', 'rSolv'];
  const maxLeft = Math.max(...leftIds.map(id => ordered.indexOf(id)));
  const minRight = Math.min(...rightIds.map(id => ordered.indexOf(id)));
  assert.ok(maxLeft < minRight, `Left column must stay contiguous before right column; got ${JSON.stringify(ordered)}`);
  assert.equal(ordered.at(-1), 'ieeeFooter');
});
