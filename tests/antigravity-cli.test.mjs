import test from 'node:test';
import { originalAnswer } from '../server/answer-export.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import {
  antigravityCommand,
  parseAgyModelsOutput,
  queryAntigravityCapabilities,
  runAntigravityTurn,
} from '../server/antigravity-cli.mjs';
import { mockCodex } from './fixtures/codex-rpc.mjs';

const sample = await readFile(new URL('../public/examples/reading-demo.pdf', import.meta.url));

async function makeFakeAgy(root) {
  const isWin = process.platform === 'win32';
  const scriptPath = path.join(root, 'fake-agy.mjs');
  await writeFile(
    scriptPath,
    [
      '#!/usr/bin/env node',
      "import fs from 'node:fs';",
      'const args = process.argv.slice(2);',
      "if (args[0] === 'models') {",
      "  const mode = process.env.FAKE_AGY_MODE || 'ready';",
      "  if (mode === 'signed-out') { process.stderr.write('not logged in: run agy login\\n'); process.exit(1); }",
      "  process.stdout.write('\\r⠋ Fetching...\\ngemini-4-neon-high  Gemini 4 Neon (High)\\ncustom-model  Custom Model\\n');",
      '  process.exit(0);',
      '}',
      "const convArg = args.find((_a, i) => args[i - 1] === '--conversation') || '';",
      "const printArg = args.find((a) => a.startsWith('--print=')) || '';",
      "const promptFile = /^--print=Read the task file (\\S+\\/prompt\\.txt) /.exec(printArg)?.[1];",
      "const prompt = promptFile ? fs.readFileSync(promptFile, 'utf8') : printArg.slice(8);",
      "const logPath = process.env.FAKE_AGY_LOG || '';",
      "if (logPath) fs.appendFileSync(logPath, JSON.stringify({ args, convArg, prompt }) + '\\n');",
      "const cid = convArg || '11111111-2222-4333-8444-555555555555';",
      "process.stdout.write(JSON.stringify({ event: 'init', conversation_id: cid }) + '\\n');",
      "if (prompt.includes('__HANG__')) {",
      "  process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'agent_response', text_delta: '部分内容' } }) + '\\n');",
      '  setInterval(() => {}, 1000);',
      '} else {',
      "  process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, step_type: 'agent_response', text_delta: '流式前段 ' } }) + '\\n');",
      "  setTimeout(() => {",
      "    process.stdout.write(JSON.stringify({ event: 'step_update', step_update: { step_index: 2, step_type: 'agent_response', text_delta: '流式后段' } }) + '\\n');",
      "    process.stdout.write(JSON.stringify({ event: 'result', result: { conversation_id: cid, status: 'SUCCESS', response: 'Antigravity 完整回答：' + prompt.slice(0, 20) } }) + '\\n');",
      '  }, 30);',
      '}',
    ].join('\n'),
  );
  await chmod(scriptPath, 0o755);
  let binPath = scriptPath;
  if (isWin) {
    binPath = path.join(root, 'fake-agy.cmd');
    await writeFile(binPath, `@echo off\r\nnode "${scriptPath}" %*\r\n`);
  }
  return binPath;
}

test('parseAgyModelsOutput handles spinner noise, embedded effort, and default selection', () => {
  const parsed = parseAgyModelsOutput(
    '\r⠋ Fetching...\r\x1b[2Kgemini-4-neon-high  Gemini 4 Neon (High)\nclaude-sonnet-5-5-medium  Claude Sonnet 5.5 (Medium)\ncustom-model  Custom Model\n',
  );
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].id, 'gemini-4-neon-high');
  assert.equal(parsed[0].isDefault, true);
  assert.deepEqual(parsed[0].efforts, []);
  assert.equal(parsed[0].defaultEffort, null);
  assert.equal(parsed[1].isDefault, false);
  assert.deepEqual(parsed[2].efforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(parsed[2].defaultEffort, 'medium');
});

test('antigravity-cli discovers fake binary, parses capabilities, streams turns, resumes, and aborts', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'paperdesk-agy-unit-'));
  const prevEnv = process.env.PAPERDESK_AGY_CLI;
  const prevMode = process.env.FAKE_AGY_MODE;
  const prevLog = process.env.FAKE_AGY_LOG;
  t.after(async () => {
    if (prevEnv === undefined) delete process.env.PAPERDESK_AGY_CLI;
    else process.env.PAPERDESK_AGY_CLI = prevEnv;
    if (prevMode === undefined) delete process.env.FAKE_AGY_MODE;
    else process.env.FAKE_AGY_MODE = prevMode;
    if (prevLog === undefined) delete process.env.FAKE_AGY_LOG;
    else process.env.FAKE_AGY_LOG = prevLog;
    await rm(root, { recursive: true, force: true });
  });

  assert.equal(antigravityCommand({ PAPERDESK_AGY_CLI: 'relative/path/agy' }), null);
  assert.equal(antigravityCommand({ PAPERDESK_AGY_CLI: '/nonexistent/agy' }), null);
  const missing = await queryAntigravityCapabilities({ command: '/nonexistent/agy', forceRefresh: true });
  assert.equal(missing.state, 'cli-missing');

  const fakeBin = await makeFakeAgy(root);
  process.env.PAPERDESK_AGY_CLI = fakeBin;
  const logFile = path.join(root, 'agy.log');
  process.env.FAKE_AGY_LOG = logFile;
  assert.equal(antigravityCommand(), fakeBin);

  process.env.FAKE_AGY_MODE = 'signed-out';
  const signedOut = await queryAntigravityCapabilities({ forceRefresh: true });
  assert.equal(signedOut.state, 'auth-required');

  process.env.FAKE_AGY_MODE = 'ready';
  const ready = await queryAntigravityCapabilities({ forceRefresh: true });
  assert.equal(ready.state, 'ready');
  assert.equal(ready.models[0].id, 'gemini-4-neon-high');

  const workspace = path.join(root, 'ws');
  let capturedConv = '';
  const deltas = [];
  const answer = await runAntigravityTurn({
    workspace,
    prompt: '第一问：解释跨导',
    modelSelection: { model: 'gemini-4-neon-high', effort: null },
    onConversationId: (id) => {
      capturedConv = id;
    },
    onDelta: (delta) => deltas.push(delta),
  });
  assert.equal(capturedConv, '11111111-2222-4333-8444-555555555555');
  assert.equal(deltas.join(''), '流式前段 流式后段');
  assert.match(answer, /^Antigravity 完整回答：/);

  await runAntigravityTurn({
    workspace,
    conversationId: capturedConv,
    prompt: '第二问继续',
    modelSelection: { model: 'custom-model', effort: 'high' },
  });
  const logs = (await readFile(logFile, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(logs[1].convArg, capturedConv);
  assert.ok(logs[1].args.includes('--effort'));
  assert.ok(!logs[0].args.includes('--effort'));

  const controller = new AbortController();
  const abortPromise = runAntigravityTurn({
    workspace,
    prompt: '__HANG__ abort test',
    signal: controller.signal,
    onDelta: () => controller.abort(),
  });
  await assert.rejects(abortPromise, (err) => err.name === 'AbortError');
});

test('multi-CLI API supports switching between Codex and Antigravity with isolated threads, stop, recover, and vault persistence', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'paperdesk-multi-cli-'));
  const dataDir = path.join(root, 'data');
  const vaultDir = path.join(root, 'vault');
  await mkdir(path.join(vaultDir, '.obsidian'), { recursive: true });
  const fakeBin = await makeFakeAgy(root);
  const agyLog = path.join(root, 'api-agy.log');

  const prevEnv = process.env.PAPERDESK_AGY_CLI;
  const prevLog = process.env.FAKE_AGY_LOG;
  process.env.PAPERDESK_AGY_CLI = fakeBin;
  process.env.FAKE_AGY_LOG = agyLog;

  let runtime;
  let server;
  const mock = mockCodex();
  const stop = async () => {
    server?.closeAllConnections();
    if (server) await new Promise((r) => server.close(r));
    await runtime?.close();
    server = null;
    runtime = null;
  };
  const start = async () => {
    runtime = createApp({
      dataDir,
      vaultDir,
      codexOptions: { runtimeFactory: async () => mock.rpc },
    });
    await runtime.ready;
    server = runtime.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
  };

  t.after(async () => {
    await stop();
    if (prevEnv === undefined) delete process.env.PAPERDESK_AGY_CLI;
    else process.env.PAPERDESK_AGY_CLI = prevEnv;
    if (prevLog === undefined) delete process.env.FAKE_AGY_LOG;
    else process.env.FAKE_AGY_LOG = prevLog;
    await rm(root, { recursive: true, force: true });
  });

  await start();
  const apiCall = async (route, method = 'GET', body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${route}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, json: JSON.parse(text) };
  };

  const { libraryId } = (await apiCall('/plugin/status')).json;
  const enginesRes = await apiCall('/codex/engines');
  assert.equal(enginesRes.status, 200);
  assert.deepEqual(
    enginesRes.json.engines.map((e) => e.id),
    ['codex-cli', 'antigravity-cli'],
  );

  const codexConn = await apiCall('/codex/connection', 'POST', {});
  assert.equal(codexConn.status, 200);
  assert.equal(codexConn.json.state, 'ready');

  const agyConn = await apiCall('/codex/connection', 'POST', { engine: 'antigravity-cli' });
  assert.equal(agyConn.status, 200);
  assert.equal(agyConn.json.state, 'ready');
  assert.equal(agyConn.json.models[0].id, 'gemini-4-neon-high');

  const form = new FormData();
  form.append('file', new Blob([sample]), 'multi-cli.pdf');
  const uploadRes = await fetch(`http://127.0.0.1:${server.address().port}/api/documents`, {
    method: 'POST',
    body: form,
  });
  assert.equal(uploadRes.status, 201);
  const { document: doc } = await uploadRes.json();

  const sessionRes = await apiCall(`/documents/${doc.id}/codex/sessions`, 'POST', {
    libraryId,
    pdfSha256: doc.pdfSha256,
    ownerId: randomUUID(),
    requestId: randomUUID(),
  });
  assert.equal(sessionRes.status, 201);
  const sessionId = sessionRes.json.session.id;

  const capture = () => ({
    libraryId,
    documentId: doc.id,
    pdfSha256: doc.pdfSha256,
    capturedAt: Date.now(),
    page: 1,
    visible: [],
    selection: null,
    annotationId: null,
    includeContext: true,
    mode: 'follow',
  });
  const preview = async () =>
    (await apiCall(`/documents/${doc.id}/codex/context`, 'POST', { libraryId, capture: capture() }))
      .json.previewId;

  // Turn 1: Codex
  const p1 = await preview();
  const r1 = await apiCall(`/documents/${doc.id}/codex/sessions/${sessionId}/turns`, 'POST', {
    libraryId,
    requestId: randomUUID(),
    question: 'Codex 第一问',
    engine: 'codex-cli',
    modelSelection: { model: 'synthetic-model', effort: 'low' },
    previewId: p1,
    capture: capture(),
  });
  assert.equal(r1.status, 200);
  const codexThreadId = r1.json.session.threadId;
  assert.ok(codexThreadId);
  mock.finish(codexThreadId, 'Codex 第一轮回答');

  // Turn 2: Switch to Antigravity in the same session
  const p2 = await preview();
  const r2 = await apiCall(`/documents/${doc.id}/codex/sessions/${sessionId}/turns`, 'POST', {
    libraryId,
    requestId: randomUUID(),
    question: 'Antigravity 第二问',
    engine: 'antigravity-cli',
    modelSelection: { model: 'gemini-4-neon-high', effort: null },
    previewId: p2,
    capture: capture(),
  });
  assert.equal(r2.status, 200);

  let afterTurn2;
  for (let i = 0; i < 60; i++) {
    afterTurn2 = (
      await apiCall(`/documents/${doc.id}/codex/sessions/${sessionId}?libraryId=${libraryId}`)
    ).json.session;
    if (afterTurn2.turns[1]?.status === 'completed') break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(afterTurn2.turns[1].status, 'completed');
  assert.equal(afterTurn2.turns[1].engine, 'antigravity-cli');
  const agyTurn = afterTurn2.turns[1];
  const exported = originalAnswer(
    {id:doc.id, sha256:doc.pdfSha256}, afterTurn2, agyTurn.requestId, agyTurn.items.at(-1).id, Error,
  );
  assert.equal(exported.engine, 'antigravity-cli');
  assert.equal(exported.answer, agyTurn.items.at(-1).text);
  assert.equal(exported.evidence.page, 1);
  assert.equal(exported.evidence.selection, null);
  assert.ok(!JSON.stringify(exported).includes(sessionId));
  assert.equal(afterTurn2.threadIds?.['codex-cli'], codexThreadId);
  assert.equal(afterTurn2.threadIds?.['antigravity-cli'], '11111111-2222-4333-8444-555555555555');

  const agyCalls = (await readFile(agyLog, 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(agyCalls[0].convArg, '');
  assert.match(agyCalls[0].prompt, /前序对话摘录/);
  assert.match(agyCalls[0].prompt, /Codex 第一轮回答/);

  // Turn 3: Switch back to Codex (injects Antigravity turn as excerpt)
  const p3 = await preview();
  const r3 = await apiCall(`/documents/${doc.id}/codex/sessions/${sessionId}/turns`, 'POST', {
    libraryId,
    requestId: randomUUID(),
    question: '回到 Codex 第三问',
    engine: 'codex-cli',
    modelSelection: { model: 'synthetic-model', effort: 'low' },
    previewId: p3,
    capture: capture(),
  });
  assert.equal(r3.status, 200);
  mock.finish(codexThreadId, 'Codex 第三轮回答');
  const codexThirdCall = mock.calls.filter((c) => c.method === 'turn/start').at(-1);
  assert.match(codexThirdCall.params.input[0].text, /前序对话摘录/);
  assert.match(codexThirdCall.params.input[0].text, /Antigravity 完整回答/);

  // Turn 4: Antigravity stop test
  const p4 = await preview();
  await apiCall(`/documents/${doc.id}/codex/sessions/${sessionId}/turns`, 'POST', {
    libraryId,
    requestId: randomUUID(),
    question: '__HANG__ 停止测试',
    engine: 'antigravity-cli',
    modelSelection: { model: 'gemini-4-neon-high', effort: null },
    previewId: p4,
    capture: capture(),
  });
  await new Promise((r) => setTimeout(r, 80));
  const stopRes = await apiCall(
    `/documents/${doc.id}/codex/sessions/${sessionId}/stop`,
    'POST',
    { libraryId },
  );
  assert.equal(stopRes.status, 200);
  assert.equal(stopRes.json.session.turns[3].status, 'interrupted');

  // Verify vault authoritative persistence survives deleting rebuildable SQLite cache
  const sidecar = path.join(vaultDir, 'Paperdesk', 'CodexConversations', `${doc.id}.json`);
  const sidecarData = JSON.parse(await readFile(sidecar, 'utf8'));
  assert.equal(sidecarData.sessions[0].turns.length, 4);

  await stop();
  await rm(dataDir, { recursive: true, force: true });
  await start();
  const reloaded = await apiCall(
    `/documents/${doc.id}/codex/sessions/${sessionId}?libraryId=${libraryId}`,
  );
  assert.equal(reloaded.status, 200);
  assert.equal(reloaded.json.session.turns.length, 4);
  assert.equal(reloaded.json.session.turns[1].engine, 'antigravity-cli');
  assert.equal(reloaded.json.session.turns[1].status, 'completed');
});
