import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { createApp } from '../server/app.mjs';
import { mockCodex } from '../tests/fixtures/codex-rpc.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const evidence = path.join(root, '.local/codex-sidebar');
await mkdir(evidence, { recursive: true });
const fixtureDir = await mkdtemp(path.join(evidence, 'multi-cli-browser-'));
const dataDir = path.join(fixtureDir, 'data');

const fakeScript = path.join(fixtureDir, 'fake-agy.mjs');
await writeFile(
  fakeScript,
  [
    '#!/usr/bin/env node',
    "import fs from 'node:fs';",
    'const args = process.argv.slice(2);',
    "if (args[0] === 'models') {",
    "  process.stdout.write('\\r⠋ Fetching...\\ngemini-4-neon-high  Gemini 4 Neon (High)\\nclaude-sonnet-5-5-medium  Claude Sonnet 5.5 (Medium)\\n');",
    '  process.exit(0);',
    '}',
    "const convArg = args.find((_a, i) => args[i - 1] === '--conversation') || '';",
    "const printArg = args.find((a) => a.startsWith('--print=')) || '';",
    "const promptFile = /^--print=Read the task file (\\S+\\/prompt\\.txt) /.exec(printArg)?.[1];",
    "const prompt = promptFile ? fs.readFileSync(promptFile, 'utf8') : printArg.slice(8);",
    "const cid = convArg || '22222222-3333-4444-8555-666666666666';",
    "process.stdout.write(JSON.stringify({ event: 'init', conversation_id: cid }) + '\\n');",
    "if (prompt.includes('__HANG__')) {",
    "  process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'agent_response', text_delta: '正在生成中…' } }) + '\\n');",
    '  setInterval(() => {}, 1000);',
    '} else {',
    "  process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'agent_response', text_delta: 'Antigravity 流式片段 ' } }) + '\\n');",
    '  setTimeout(() => {',
    "    process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'Antigravity 浏览器验收回答：已收到 PDF 第 1 页内容。' } }) + '\\n');",
    '  }, 60);',
    '}',
  ].join('\n'),
);
await chmod(fakeScript, 0o755);

let fakeBin = fakeScript;
if (process.platform === 'win32') {
  fakeBin = path.join(fixtureDir, 'fake-agy.cmd');
  await writeFile(fakeBin, `@echo off\r\nnode "${fakeScript}" %*\r\n`);
}

const prevAgy = process.env.PAPERDESK_AGY_CLI;
process.env.PAPERDESK_AGY_CLI = fakeBin;

const mock = mockCodex();
let runtime;
let server;
let browser;
const errors = [];

try {
  runtime = createApp({ dataDir, codexOptions: { runtimeFactory: async () => mock.rpc } });
  await runtime.ready;
  server = runtime.app.listen(0, '127.0.0.1');
  await once(server, 'listening');

  browser = await chromium.launch({
    headless: true,
    ...(process.env.PAPERDESK_CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.PAPERDESK_CHROMIUM_EXECUTABLE }
      : {}),
  });
  const context = await browser.newContext({ viewport: { width: 1400, height: 950 } });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.getByLabel('选择 PDF 文件', { exact: true }).setInputFiles(
    path.join(root, 'public/examples/reading-demo.pdf'),
  );
  await expect(page.locator('.pdf-paper[data-page="1"] .textLayer')).toBeVisible({
    timeout: 30000,
  });

  await page.getByRole('tab', { name: 'AI', exact: true }).click();
  await page.getByRole('button', { name: '开始 Codex 对话', exact: true }).click();
  await page.getByRole('button', { name: '连接 Codex', exact: true }).click();
  await expect(page.getByLabel('Codex 模型', { exact: true })).toHaveValue('synthetic-model');

  // Turn 1: Codex
  await page.getByLabel('发给 Codex 的问题', { exact: true }).fill('Codex 浏览器第一问');
  await page.getByRole('button', { name: '发送给 Codex', exact: true }).click();
  await expect(page.getByRole('button', { name: '停止回答', exact: true })).toBeVisible();
  const thread = mock.calls.find((c) => c.method === 'turn/start').params.threadId;
  mock.finish(thread, 'Codex 浏览器回答');
  await expect(page.locator('.codex-answer').first()).toContainText('C Codex');
  await expect(page.locator('.codex-answer').first()).toContainText('Codex 浏览器回答');

  // Switch engine to Antigravity (auto-connects and loads fake agy models)
  const engineSelect = page.getByLabel('选择 AI 引擎', { exact: true });
  await expect(engineSelect).toHaveCount(1);
  await engineSelect.selectOption('antigravity-cli');
  await expect(page.getByLabel('Antigravity 模型', { exact: true })).toHaveValue(
    'gemini-4-neon-high',
    { timeout: 15000 },
  );

  // Allow-read checkbox is disabled for Antigravity
  await expect(
    page.getByLabel('允许本轮按需补读本篇 PDF（每次最多 3 页）', { exact: true }),
  ).toBeDisabled();

  // Turn 2: Antigravity
  await page.getByLabel('发给 Antigravity 的问题', { exact: true }).fill('Antigravity 第二问');
  await page.getByRole('button', { name: '发送给 Antigravity', exact: true }).click();
  await expect(page.locator('.codex-answer').nth(1)).toContainText('A Antigravity');
  await expect(page.locator('.codex-answer').nth(1)).toContainText('已完成', { timeout: 15000 });
  await expect(page.locator('.codex-answer').nth(1)).toContainText(
    'Antigravity 浏览器验收回答：已收到 PDF 第 1 页内容。',
  );

  // Turn 3: Antigravity stop test
  await page.getByLabel('发给 Antigravity 的问题', { exact: true }).fill('__HANG__ 停止测试');
  await page.getByRole('button', { name: '发送给 Antigravity', exact: true }).click();
  await expect(page.getByRole('button', { name: '停止回答', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '停止回答', exact: true }).click();
  await expect(page.locator('.codex-answer').nth(2)).toContainText('已停止', { timeout: 15000 });

  // Reload and verify both engines' turns persist cleanly
  await page.reload();
  await page.getByRole('tab', { name: 'AI', exact: true }).click();
  await expect(page.locator('.codex-chat-history li')).toHaveCount(3);
  await expect(page.locator('.codex-answer').nth(0)).toContainText('C Codex');
  await expect(page.locator('.codex-answer').nth(1)).toContainText('A Antigravity');

  // Narrow viewport check
  await page.setViewportSize({ width: 480, height: 900 });
  await expect(page.getByLabel('选择 AI 引擎', { exact: true })).toBeVisible();
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    true,
    'Multi-CLI sidebar must fit a narrow viewport without horizontal overflow',
  );

  assert.deepEqual(errors, []);
  console.log(
    'PASS: multi-CLI browser switch (Codex <-> Antigravity), auto-connect, streaming, stop, reload persistence, and narrow viewport.',
  );
} finally {
  if (prevAgy === undefined) delete process.env.PAPERDESK_AGY_CLI;
  else process.env.PAPERDESK_AGY_CLI = prevAgy;
  await browser?.close();
  server?.closeAllConnections();
  if (server) await new Promise((r) => server.close(r));
  await runtime?.close();
  await rm(fixtureDir, { recursive: true, force: true });
}
