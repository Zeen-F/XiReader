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

    // Multi-line \[...\], single-line \[...\] without blank lines, and inline \(...\) / $...$
    const chargeSteering = [
      '因为每一次 Reset，两个输出端都会重新回到：',
      '\\[',
      'V_X=V_Y=V_{DD}',
      '\\]',
      '',
      '所以：',
      '\\[ V_X-V_Y=0 \\]',
      '差分电压为 $V_X - V_Y$，复位电平 \\(V_{DD}\\)。',
    ].join('\n');
    const csBlocks = parseCodexBlocks(chargeSteering);
    assert.deepEqual(csBlocks.map(b => b.type), ['p', 'math', 'p', 'math', 'p']);
    const csHtml = renderToStaticMarkup(React.createElement(CodexMarkdown, { text: chargeSteering }));
    assert.ok(csHtml.includes('codex-math-block') && csHtml.includes('codex-math-inline'));
    assert.ok(!csHtml.includes('\\[') && !csHtml.includes('\\]'));

    // AnnotationCard renders KaTeX formulas in comments without mutating plain comments or empty placeholders.
    const { default: AnnotationCard } = await vite.ssrLoadModule('/src/AnnotationCard.jsx');
    const { codexMessageSource } = await import('../shared/codex-message-source.mjs');
    const validSource = codexMessageSource({
      libraryId: 'a'.repeat(64),
      documentId: '11111111-1111-4111-8111-111111111111',
      sessionId: '22222222-2222-4222-8222-222222222222',
      requestId: '33333333-3333-4333-8333-333333333333',
    });
    const noopDrafts = { edit: () => null, editDraft: () => ({}), write: v => v, clear: () => {} };
    const cardHtml = renderToStaticMarkup(React.createElement(AnnotationCard, {
      annotation: {
        id: 'ann-math',
        documentId: 'doc-1',
        page: 2,
        kind: 'text',
        color: 'yellow',
        quote: 'VX - VY follows a return-to-zero (RZ) waveform',
        comment: `${chargeSteering}\n\n[查看原对话](${validSource})`,
      },
      drafts: noopDrafts,
      onJump: () => {},
      onUpdate: async () => ({}),
      onDelete: async () => {},
      onReload: async () => ({}),
    }));
    assert.ok(cardHtml.includes('annotation-comment-rich'), 'Annotation card must render rich comment container');
    assert.ok(cardHtml.includes('katex-display'), 'Annotation card must render display KaTeX formulas');
    assert.ok(!cardHtml.includes('\\['), 'Raw \\[ delimiters must be rendered as math, not plain text');
    assert.ok(!cardHtml.includes('xireader-message://'), 'Standalone source link line should not duplicate raw URL in comment body');
    assert.ok(cardHtml.includes('查看原对话'), 'Clickable source return button must still render');

    // Double-escaped Markdown-exporter LaTeX (\\(...\\), \\[...\\], \_{...}) and &#x20; space entities
    const notionExport = [
      '# **3. 为什么原文强调&#x20;**\\\\(T\\_{CK}/2\\\\)**？**',
      '',
      '时钟频率为 \\\\(f\\_{CK}\\\\)，延迟 \\\\(\\Delta T_1\\\\)。',
      '',
      '| 符号 | 含义 |',
      '| --- | --- |',
      '| \\\\(f\\_{CK}\\\\) | 后一级 MUX 时钟频率 |',
      '',
      '\\\\[ \\boxed{T\\_{\\mathrm{skew}}=\\Delta T_1+\\Delta T_2} \\\\]',
    ].join('\n');
    const neBlocks = parseCodexBlocks(notionExport);
    assert.deepEqual(neBlocks.map(b => b.type), ['heading', 'p', 'table', 'math']);
    const neHtml = renderToStaticMarkup(React.createElement(CodexMarkdown, { text: notionExport }));
    assert.equal((neHtml.match(/katex-error/g) || []).length, 0, 'Double-escaped LaTeX must render with zero KaTeX errors');
    assert.ok((neHtml.match(/class="katex"/g) || []).length >= 5, 'Expected all inline, table, heading and display formulas to render');
    assert.ok(!neHtml.includes('&#x20;') && !neHtml.includes('&amp;#x20;'), 'Safe whitespace entity &#x20; should decode to normal space');
    assert.ok(!neHtml.includes('\\(') && !neHtml.includes('\\['), 'Double-escaped math delimiters must not leak into rendered HTML');
    assert.ok(!neHtml.includes('\\_'), 'Escaped subscript underscores inside math must normalize cleanly');
  } finally {
    await vite.close();
  }
});
