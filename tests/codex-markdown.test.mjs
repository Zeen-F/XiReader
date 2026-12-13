import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { THEMES, THEME_IDS, normalizeTheme, storageTheme } from '../shared/library.mjs';

test('V2 dual theme helpers normalize legacy themes and preserve schema-5 storage compatibility', () => {
  assert.deepEqual(THEMES.map(t => t.id), ['paper', 'ink']);
  assert.equal(normalizeTheme('paper'), 'paper');
  assert.equal(normalizeTheme('forest'), 'paper');
  assert.equal(normalizeTheme('sand'), 'paper');
  assert.equal(normalizeTheme('slate'), 'paper');
  assert.equal(normalizeTheme('ink'), 'ink');
  assert.equal(normalizeTheme('night'), 'ink');
  assert.equal(normalizeTheme('unknown'), null);

  assert.equal(storageTheme('paper'), 'forest');
  assert.equal(storageTheme('ink'), 'night');
  assert.equal(storageTheme('sand'), 'sand');
  assert.equal(storageTheme('unknown'), null);
  assert.ok(THEME_IDS.includes('paper') && THEME_IDS.includes('ink') && THEME_IDS.includes('forest'));
});

test('CodexMarkdown parses headings, lists, code blocks, display/inline KaTeX math and escapes HTML safely', async () => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
  try {
    const { default: CodexMarkdown, parseCodexBlocks } = await vite.ssrLoadModule('/src/codex-markdown.jsx');
    const md = [
      '## 密勒补偿分析',
      '',
      '右半平面零点位于 $\\omega_z = g_{m6} / C_c$，注意 `code $not_math$` 不应渲染公式。',
      '',
      '$$',
      'R_z = \\frac{1}{g_{m6}}',
      '$$',
      '',
      '- 串联调零电阻 **Rz** 追踪 $1/g_{m6}$',
      '- <script>alert(1)</script> 必须转义',
      '',
      '```spice',
      'Rc net1 net2 1.2k',
      '```',
      '',
      '---',
      '',
      '| **量** | 表达式 |',
      '| :--- | ---: |',
      '| 幅度 \\|A\\| | $A_v$ |',
      '| <img src=x> | 待核对 |',
    ].join('\n');

    const blocks = parseCodexBlocks(md);
    assert.deepEqual(blocks.map(b => b.type), ['heading', 'p', 'math', 'ul', 'code', 'rule', 'table']);

    const html = renderToStaticMarkup(React.createElement(CodexMarkdown, { text: md }));
    assert.ok(html.includes('katex'), 'Expected KaTeX markup for inline and display math');
    assert.ok(html.includes('code $not_math$'), 'Inline code must preserve literal dollar signs');
    assert.ok(html.includes('<strong>Rz</strong>'), 'Bold formatting must render');
    assert.ok(!html.includes('<script>alert(1)</script>'), 'Raw HTML tags must be escaped');
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), 'Escaped script tag text should remain readable');
    assert.ok(html.includes('Rc net1 net2 1.2k'), 'Fenced code block must preserve body');
    assert.ok(html.includes('<hr') && html.includes('<th><strong>量</strong></th>'));
    assert.ok(html.includes('<td>幅度 |A|</td>') && html.includes('<td>&lt;img src=x&gt;</td>'));
    assert.ok(html.slice(html.indexOf('<table>')).includes('katex'));
  } finally {
    await vite.close();
  }
});
