import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { createApp } from '../server/app.mjs';
import { mockCodex } from './fixtures/codex-rpc.mjs';
import { readerLayoutPdf } from './fixtures/reader-layout.mjs';

export async function notebookWorkflow({ browser, onPreview }) {
  const root = await mkdtemp(join(tmpdir(), 'xi-reading-notes-'));
  const vaultDir = join(root, '测试知识库'), dataDir = join(root, 'cache');
  const mock = mockCodex(), errors = [];
  let runtime, server, page;
  try {
    await mkdir(join(vaultDir, '.obsidian'), { recursive: true });
    runtime = createApp({ vaultDir, dataDir, codexOptions: { runtimeFactory: async () => mock.rpc } });
    await runtime.ready;
    server = runtime.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const form = new FormData();
    form.append('file', new Blob([readerLayoutPdf({ pageCount: 2, variant: 'notebook' })]), 'notebook.pdf');
    const { document } = await (await fetch(base + '/api/documents', { method: 'POST', body: form })).json();
    const { libraryId } = await (await fetch(base + '/api/plugin/status')).json();
    const endpoint = base + '/api/documents/' + document.id;
    const read = async () => (await (await fetch(endpoint)).json()).document;
    const link = `xireader-message://${libraryId}/${document.id}/${randomUUID()}/${randomUUID()}`;
    const old = [
      '## 高速链路的带宽',
      'Codex AI 解读 · PDF 第 1 页（用户选择保存，请核对原文）',
      '**带宽有限时，脉冲会展宽。** 前一个脉冲的拖尾可能延伸到下一个码元，影响接收端的判决。',
      '用 **频率响应** $H(f)$ 估算通道损耗。',
      '- 标出奈奎斯特频率\n- 比较均衡前后的脉冲响应',
      '[查看原对话](' + link + ')',
    ].join('\n\n');
    assert.ok((await fetch(endpoint, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notesZh: old, notesEn: '', expectedNotesRevision: document.notesRevision }) })).ok);
    const noteFile = join(vaultDir, 'Paperdesk', 'Notes', document.id + '.md');
    // Reading positions are persisted after page jumps in a separate
    // generated section. The user's Markdown must remain byte-for-byte intact.
    const readBody = async () => (await readFile(noteFile, 'utf8')).split('\n\n<!-- paperdesk-generated:start:v1 -->')[0];
    const originalBody = await readBody();
    assert.ok(originalBody.includes(old));
    page = await browser.newPage({ viewport: { width: 1392, height: 900 } });
    page.setDefaultTimeout(10000);
    page.on('pageerror', e => errors.push(e.message));
    const writes = [];
    page.on('request', r => { if (r.url() === endpoint && r.method() === 'PATCH' && 'notesZh' in r.postDataJSON()) writes.push(r.postDataJSON()); });
    const button = name => page.getByRole('button', { name, exact: true });
    const tab = name => page.getByRole('tab', { name, exact: true }).click();
    await page.goto(`${base}/?document=${document.id}&libraryId=${libraryId}&page=2`);
    const panel = page.locator('#notes-panel');
    const card = page.locator('.note-answer').first();
    await expect(card.locator('strong')).toContainText('带宽有限时，脉冲会展宽');
    await expect(panel.locator('.note-reading')).not.toContainText('xireader-message://');
    await expect(page.getByLabel('PDF 第 2 页', { exact: true })).toBeVisible();
    await onPreview?.(panel, 'old');
    await button('展开全文').click();
    await expect(card.locator('.katex')).toHaveCount(1);
    await expect(card.locator('li')).toHaveCount(2);
    await onPreview?.(panel, 'expanded');
    await button('回到 PDF 第 1 页').click();
    await expect(page.getByLabel('PDF 第 1 页', { exact: true })).toBeVisible();
    assert.equal(writes.length, 0);
    assert.equal(await readBody(), originalBody);
    await button('写想法').click();
    const mine = '**发射端均衡** 能把拖尾压到多小？';
    await page.getByRole('textbox', { name: '我的想法' }).fill(mine);
    await button('完成').click();
    await expect(page.locator('.note-thought strong')).toHaveText('发射端均衡');
    await expect.poll(async () => (await read()).notesZh).toContain(mine);
    await button('编辑这条想法').click();
    await expect(page.getByRole('textbox', { name: '我的想法' })).toHaveValue(mine);
    await page.getByRole('textbox', { name: '我的想法' }).fill(mine + '\n\n下一步画出均衡前后的眼图。');
    await button('完成').click();
    await expect.poll(async () => (await read()).notesZh).toContain('> 下一步画出均衡前后的眼图。');
    await expect(panel.locator('.save-row [role="status"]')).toHaveText('已保存到 Obsidian 仓库');
    await onPreview?.(panel, 'reading');
    await button('收起').click();
    await onPreview?.(panel, 'thought');
    await page.locator('.note-modes').getByRole('button', { name: '编辑' }).click();
    const raw = await page.getByRole('textbox', { name: '笔记', exact: true }).inputValue();
    assert.ok(raw.startsWith(old));
    assert.equal(raw, (await read()).notesZh);
    await page.reload();
    await expect(page.locator('.note-thought strong')).toHaveText('发射端均衡');
    await tab('AI');
    await button('开始 Codex 对话').click();
    const connect = page.getByRole('button', { name: /^(连接 Codex|重新检查连接)$/ });
    await connect.click();
    await expect(page.getByLabel('Codex 模型', { exact: true })).toHaveValue('synthetic-model');
    const quote = page.locator('.textLayer span').filter({ hasText: 'Evidence from page 01' }).first();
    await quote.scrollIntoViewIfNeeded();
    const box = await quote.boundingBox();
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('[data-reading-selection]')).toContainText('Evidence from page 01');
    await page.getByLabel('发给 Codex 的问题').fill('为什么要关注通道带宽？');
    await button('发送给 Codex').click();
    await expect.poll(() => mock.calls.some(call => call.method === 'turn/start')).toBe(true);
    const thread = mock.calls.find(call => call.method === 'turn/start').params.threadId;
    mock.finish(thread, '**要点**：通道带宽有限，窄脉冲会展宽。\n\n相邻脉冲可能互相干扰。\n\n比较不同码率时，先算出码元周期 $T = 1/R_s$。');
    await button('保存回答到笔记').click();
    await button('清空').click();
    await expect(button('确认追加回答')).toBeDisabled();
    await button('只留首段').click();
    await page.getByRole('checkbox', { name: '第 3 段' }).check();
    await onPreview?.(page.locator('.codex-save-dialog'), 'picker');
    await button('确认追加回答').click();
    await expect(page.locator('.codex-save-dialog')).toHaveCount(0);
    await tab('笔记');
    const excerpt = page.locator('.note-answer').last();
    await expect(excerpt).toContainText('Codex 摘录');
    await excerpt.getByRole('button', { name: '展开全文' }).click();
    await expect(excerpt.locator('.katex')).toHaveCount(1);
    // A valid message URI alone cannot vouch for a replaced PDF.
    const isSession = url => url.pathname.startsWith('/api/documents/' + document.id + '/codex/sessions/') &&
      !url.pathname.split('/codex/sessions/')[1].includes('/');
    await page.route(isSession, async route => {
      const response = await route.fetch();
      const json = await response.json();
      json.session.turns[0].snapshot.pdfSha256 = '0'.repeat(64);
      await route.fulfill({ response, json });
    });
    await excerpt.getByRole('button', { name: '看原文' }).click();
    await expect(excerpt.locator('.note-evidence')).toContainText('暂时无法核对');
    await expect(excerpt.locator('.note-evidence blockquote')).toHaveCount(0);
    await page.unroute(isSession);
    await excerpt.getByRole('button', { name: '收起参考' }).click();
    await excerpt.getByRole('button', { name: '看原文' }).click();
    await expect(excerpt.locator('.note-evidence blockquote')).toContainText('Evidence from page 01');
    const saved = (await read()).notesZh;
    assert.ok(saved.startsWith(raw));
    assert.ok(!saved.includes('相邻脉冲可能互相干扰') && saved.includes('**要点**') && saved.includes('$T = 1/R_s$'));
    await page.setViewportSize({ width: 760, height: 810 });
    if (!await panel.isVisible()) await button('展开笔记面板').click();
    await expect(excerpt).toBeVisible();
    assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth));
    await onPreview?.(panel, 'narrow');
    await page.evaluate(() => { document.documentElement.dataset.theme = 'ink'; });
    await onPreview?.(panel, 'ink');
    assert.ok(await panel.evaluate(node => node.scrollWidth <= node.clientWidth));
    await excerpt.getByRole('button', { name: '查看 Codex 原消息' }).click();
    await expect(page.locator('.codex-message-focused')).toContainText('相邻脉冲可能互相干扰');
    assert.equal(mock.calls.filter(c => c.method === 'turn/start').length, 1);
    await tab('笔记');
    await button('记本页').click();
    await page.getByRole('textbox', { name: '我的想法' }).fill('按页记录的问题');
    await button('完成').click();
    await expect(page.locator('.note-thought')).toHaveCount(2);
    await expect.poll(async () => (await read()).notesZh).toContain('> 按页记录的问题');
    await page.locator('.note-modes').getByRole('button', { name: '编辑' }).click();
    const editor = page.getByRole('textbox', { name: '笔记', exact: true });
    await editor.evaluate(field => field.setSelectionRange(field.value.lastIndexOf('按页记录的问题'), field.value.length));
    await page.locator('.note-format').getByRole('button', { name: '加粗' }).click();
    await expect(editor).toHaveValue(/\*\*按页记录的问题\*\*$/);
    await page.locator('.note-modes').getByRole('button', { name: '阅读' }).click();
    await expect(page.locator('.note-thought').last().locator('strong')).toHaveText('按页记录的问题');
    await expect.poll(async () => (await read()).notesZh).toContain('**按页记录的问题**');
    const markdown = await readBody();
    assert.ok(markdown.includes(old) && markdown.includes('> [!note] 我的想法 · PDF 第 1 页\n> ' + mine));
    assert.ok(markdown.includes('**要点**') && markdown.includes('$T = 1/R_s$') && !markdown.includes('相邻脉冲可能互相干扰'));
    assert.ok(markdown.includes('> **按页记录的问题**'));
    assert.deepEqual(errors, []);
    console.log('PASS: legacy rendered notebook, page return, personal thoughts, raw round trip, partial answer and original source');
  } finally {
    await page?.close();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await runtime?.close();
    await rm(root, { recursive: true, force: true });
  }
}
