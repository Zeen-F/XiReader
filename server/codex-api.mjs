import { originalAnswer } from './answer-export.mjs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  CLI_ENGINES,
  DEFAULT_CLI_ENGINE,
  cliEngineMeta,
  isCliEngine,
} from '../shared/cli-engines.mjs';
import {
  antigravityCommand,
  buildAntigravityPrompt,
  queryAntigravityCapabilities,
  runAntigravityTurn,
} from './antigravity-cli.mjs';
import {
  queryReadingCapabilities,
  validateModelSelection,
  connectionFailure,
} from './codex-capabilities.mjs';
import { readBoundedDocumentPages } from './codex-document-tool.mjs';
import { createCodexStore } from './codex-store.mjs';
import { createReadingRuntime } from './codex-runtime.mjs';
import { CodexReadingSession } from './codex-session.mjs';
import { buildReadingSnapshot } from './codex-reading-context.mjs';

const ACTIVE = new Set(['preparing', 'sending', 'running', 'stopping', 'approval']);
const MAX_ANSWER = 100_000;
const comparable = (s) => JSON.stringify({ ...s, capturedAt: undefined, digest: undefined });

function turnAnswerText(turn) {
  return (turn.items || [])
    .map((item) => (typeof item.text === 'string' ? item.text : ''))
    .join('')
    .trim();
}

function buildCrossEngineExcerpt(session, targetEngine) {
  const turns = session.turns || [];
  const hasOwnThread =
    targetEngine === 'codex-cli'
      ? Boolean(session.threadIds?.['codex-cli'] || session.threadId)
      : Boolean(session.threadIds?.[targetEngine]);

  let sliceStart = 0;
  if (hasOwnThread) {
    let lastOwnIndex = -1;
    for (let i = turns.length - 1; i >= 0; i--) {
      const turnEngine = turns[i].engine || DEFAULT_CLI_ENGINE;
      if (turns[i].status === 'completed' && turnEngine === targetEngine && turnAnswerText(turns[i])) {
        lastOwnIndex = i;
        break;
      }
    }
    if (lastOwnIndex >= 0) {
      sliceStart = lastOwnIndex + 1;
    }
  }

  const candidateTurns = turns
    .slice(sliceStart)
    .filter((t) => {
      const turnEngine = t.engine || DEFAULT_CLI_ENGINE;
      return t.status === 'completed' && turnAnswerText(t) && (!hasOwnThread || turnEngine !== targetEngine);
    })
    .slice(-6);

  if (!candidateTurns.length) return '';

  const lines = [];
  let totalChars = 0;
  for (const prev of candidateTurns) {
    const label = cliEngineMeta(prev.engine).label;
    const chunk = `问：${String(prev.question || '').slice(0, 500)}\n${label} 答：${turnAnswerText(prev).slice(0, 1400)}`;
    if (totalChars + chunk.length > 8000) break;
    lines.push(chunk);
    totalChars += chunk.length;
  }
  return lines.join('\n\n');
}

export function registerCodexApi({
  app,
  reader = app,
  db,
  dataDir,
  vaultStore,
  libraryId,
  documentOr404,
  readingDocument = documentOr404,
  verifyDocument,
  HttpError,
  objectBody,
  uuidValue,
  options = {},
}) {
  let stored;
  const storage = () => stored || (stored = createCodexStore({ dataDir, vaultStore, HttpError }));
  const store = {
    read: (...args) => storage().read(...args),
    mutate: (...args) => storage().mutate(...args),
    close: () => stored?.close(),
  };

  const live = new Map();
  const creating = new Map();
  const previews = new Map();
  const antigravityActive = new Map();
  const runtimeFailedSessions = new Set();

  let runtimePromise = null;
  let closing = false;
  const requestGuards = new Map();
  const cwd = path.join(dataDir, 'codex-empty-runtime');
  const antigravityCwd = path.join(dataDir, 'antigravity-empty-runtime');

  // Cache discovery only for the lifetime of this particular, still connected child.
  let readyRpc;
  let readyUntil = 0;
  const runtime = async () => {
    if (runtimePromise) {
      const pending = runtimePromise;
      const previous = await pending;
      if (!previous.closed && requestGuards.has(previous)) return previous;
      if (runtimePromise === pending) runtimePromise = null;
      else return runtime();
    }
    return (
      runtimePromise ||
      (runtimePromise = (options.runtimeFactory || createReadingRuntime)({ cwd })
        .then((rpc) => {
          const guard = (message) => {
            queueMicrotask(() => {
              if (!closing && ![...live.values()].some((s) => s.state.threadId === message.params?.threadId)) {
                rpc.rejectRequest(message.id);
              }
            });
          };
          guard.account = ({method}) => {
            if (method !== 'account/updated' || rpc !== readyRpc) return;
            readyRpc = undefined;
            connections['codex-cli'] = {
              state: 'disconnected', message: '登录状态已变化，请重新检查连接。', models: [],
            };
          };
          guard.disconnect = () => {
            rpc.off('notification', guard.account);
            rpc.off('disconnect', guard.disconnect);
            rpc.off('request', guard);
            requestGuards.delete(rpc);
            readyRpc = undefined;
            if (!closing) {
              connections['codex-cli'] = {
                state: 'error',
                message: 'Codex CLI 连接已断开。请重新检查连接；原消息不会自动重发。',
                models: [],
              };
            }
          };
          rpc.on('request', guard);
          rpc.on('notification', guard.account);
          rpc.on('disconnect', guard.disconnect);
          requestGuards.set(rpc, guard);
          return rpc;
        })
        .catch((error) => {
          runtimePromise = null;
          throw error;
        }))
    );
  };

  const connections = {
    'codex-cli': { state: 'disconnected', message: '尚未检查 Codex CLI 连接。', models: [] },
    'antigravity-cli': { state: 'disconnected', message: '尚未检查 Antigravity CLI 连接。', models: [] },
  };
  const connectionWork = new Map();

  const resolveEngine = (value) => {
    if (value === undefined) return DEFAULT_CLI_ENGINE;
    if (!isCliEngine(value)) throw new HttpError(400, '不支持的 AI 引擎。');
    return value;
  };

  const connect = async (engine = DEFAULT_CLI_ENGINE, { forceRefresh = false } = {}) => {
    const existingWork = connectionWork.get(engine);
    if (existingWork) return existingWork;
    if (!forceRefresh && engine === 'codex-cli' && readyRpc && !readyRpc.closed &&
        performance.now() < readyUntil && connections[engine].state === 'ready') {
      return connections[engine];
    }
    const label = cliEngineMeta(engine).label;
    connections[engine] = {
      state: 'connecting',
      message: `正在检查 ${label} CLI、已有认证和模型列表…`,
      models: [],
    };
    const work = (async () => {
      try {
        if (engine === 'antigravity-cli') {
          const queryFn = options.antigravity?.queryCapabilities || queryAntigravityCapabilities;
          connections[engine] = await queryFn({
            command: options.antigravity?.command || antigravityCommand(),
            forceRefresh,
          });
        } else {
          readyRpc = undefined;
          const rpc = await runtime();
          const capabilities = await queryReadingCapabilities(rpc);
          if (rpc.closed || !requestGuards.has(rpc)) throw new Error('Codex CLI 连接已断开。');
          connections[engine] = capabilities;
          if (capabilities.state === 'ready') {
            readyRpc = rpc;
            readyUntil = performance.now() + 60_000;
          }
        }
      } catch (error) {
        connections[engine] =
          engine === 'antigravity-cli'
            ? { state: 'error', message: `连接检查失败：${error.message}`, models: [] }
            : connectionFailure(error);
      }
      return connections[engine];
    })();
    connectionWork.set(engine, work);
    try {
      return await work;
    } finally {
      if (connectionWork.get(engine) === work) connectionWork.delete(engine);
    }
  };

  reader.get('/api/codex/engines', (_req, res) => {
    res.json({
      engines: CLI_ENGINES.map((meta) => ({
        ...meta,
        connection: connections[meta.id],
      })),
    });
  });

  reader.get('/api/codex/connection', (req, res) => {
    const engine = resolveEngine(req.query.engine);
    res.json(connections[engine]);
  });

  reader.post('/api/codex/connection', async (req, res) => {
    const body = objectBody(req.body, ['engine']);
    const engine = resolveEngine(body.engine);
    if (closing) throw new HttpError(503, '服务正在关闭。');
    res.json(await connect(engine, { forceRefresh: true }));
  });

  const getDoc = (req, input) => {
    if (input.libraryId !== libraryId) throw new HttpError(409, '当前文献库与请求不一致。');
    return readingDocument(uuidValue(req.params.id, '文献'));
  };

  const load = (doc) => {
    const state = store.read(doc.id);
    if (
      state.sessions.some(
        (s) =>
          !live.has(s.id) &&
          !antigravityActive.has(s.id) &&
          s.turns.some((t) => ACTIVE.has(t.status)),
      )
    ) {
      store.mutate(doc.id, (d) => {
        for (const s of d.sessions) {
          if (!live.has(s.id) && !antigravityActive.has(s.id)) {
            for (const t of s.turns) {
              if (ACTIVE.has(t.status)) {
                t.status = t.status === 'preparing' ? 'failed' : 'uncertain';
                t.approvals = [];
                t.error = '应用曾中断；请核对原会话，不会自动重发。';
              }
            }
          }
        }
      });
    }
    return store.read(doc.id);
  };

  const getSession = (doc, id) => {
    const s = load(doc).sessions.find((item) => item.id === uuidValue(id, '会话'));
    if (!s) throw new HttpError(404, '会话不属于当前文献。');
    if (s.binding.libraryId !== libraryId || s.binding.pdfSha256 !== doc.sha256) {
      throw new HttpError(409, '会话来源身份不一致，请保留原记录。');
    }
    return live.get(s.id)?.disposed || runtimeFailedSessions.has(s.id)
      ? {
          ...s,
          runtimeError:
            '会话保存失败，已请求停止且未覆盖外部记录。请保留输入，恢复本机存储后重新打开应用。',
        }
      : s;
  };

  async function session(doc, id) {
    if (closing) throw new HttpError(503, '服务正在关闭。');
    if (live.has(id)) {
      const value = live.get(id);
      if (value.state.binding.documentId !== doc.id) throw new HttpError(409, '会话文献不一致。');
      if (!value.rpc.closed && requestGuards.has(value.rpc)) return value;
      value.dispose();
      live.delete(id);
    }
    if (creating.has(id)) return creating.get(id);
    const work = (async () => {
      const state = getSession(doc, id);
      const rpc = await runtime();
      let expected = JSON.stringify(state);
      const value = new CodexReadingSession({
        rpc,
        cwd,
        state,
        readPages: async (args, binding) =>
          readBoundedDocumentPages({
            arguments: args,
            binding,
            document: await readingDocument(doc.id),
            verifyDocument,
            readPage: (number) =>
              db.prepare('SELECT text FROM pages WHERE document_id=? AND page=?').get(doc.id, number)
                ?.text || '',
          }),
        save: (next) => {
          store.mutate(doc.id, (record) => {
            const index = record.sessions.findIndex((item) => item.id === id);
            if (index < 0 || JSON.stringify(record.sessions[index]) !== expected) {
              throw new HttpError(409, '其他窗口或外部程序已修改会话，请保留输入并重新读取。');
            }
            record.sessions[index] = next;
          });
          expected = JSON.stringify(next);
        },
      });
      live.set(id, value);
      return value;
    })();
    creating.set(id, work);
    try {
      return await work;
    } finally {
      creating.delete(id);
    }
  }

  const snapshot = (doc, request) =>
    buildReadingSnapshot({
      request,
      libraryId,
      document: doc,
      verifyDocument,
      readPage: (number) =>
        db.prepare('SELECT text FROM pages WHERE document_id=? AND page=?').get(doc.id, number)?.text ||
        '',
      readAnnotation: (id) =>
        db.prepare('SELECT * FROM annotations WHERE document_id=? AND id=?').get(doc.id, id),
    });

  const base = '/api/documents/:id/codex';

  reader.get(`${base}/sessions`, async (req, res) => {
    const doc = await getDoc(req, req.query);
    res.json({
      sessions: load(doc).sessions.map((s) => ({
        id: s.id,
        title: s.title,
        ownerId: s.ownerId,
        engine: s.engine || DEFAULT_CLI_ENGINE,
        turnCount: s.turns.length,
        status: s.turns.at(-1)?.status || 'empty',
      })),
    });
  });

  reader.post(`${base}/sessions`, async (req, res) => {
    const body = objectBody(req.body, ['libraryId', 'pdfSha256', 'ownerId', 'requestId', 'title']);
    const doc = await getDoc(req, body);
    verifyDocument(doc);
    if (body.pdfSha256 !== doc.sha256) throw new HttpError(409, 'PDF 身份已变化。');
    const id = uuidValue(body.requestId, '请求');
    const ownerId = uuidValue(body.ownerId, '窗口');
    const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : '阅读对话';
    const result = store.mutate(doc.id, (state) => {
      const existing = state.sessions.find((s) => s.id === id);
      if (existing) {
        if (existing.ownerId !== ownerId) throw new HttpError(409, '会话创建请求冲突。');
        return existing;
      }
      if (state.sessions.length >= 50) throw new HttpError(413, '本篇已有 50 个会话，请先保留导出记录。');
      const s = {
        id,
        ownerId,
        title: title || '阅读对话',
        binding: { libraryId, documentId: doc.id, pdfSha256: doc.sha256 },
        threadId: null,
        turns: [],
      };
      state.sessions.push(s);
      return s;
    });
    res.status(201).json({ session: result });
  });

  reader.get(`${base}/sessions/:sessionId`, async (req, res) => {
    const doc = await getDoc(req, req.query);
    res.json({ session: getSession(doc, req.params.sessionId) });
  });

  reader.post(`${base}/context`, async (req, res) => {
    const body = objectBody(req.body, ['libraryId', 'capture']);
    const doc = await getDoc(req, body);
    const context = await snapshot(doc, body.capture);
    for (const [key, value] of previews) {
      if (Date.now() - value.at > 300_000) previews.delete(key);
    }
    if (previews.size >= 500) throw new HttpError(429, '上下文核对过于频繁，请稍候。');
    const previewId = randomUUID();
    previews.set(previewId, { at: Date.now(), documentId: doc.id, context });
    res.json({ previewId, context });
  });

  reader.post(`${base}/sessions/:sessionId/turns`, async (req, res) => {
    const body = objectBody(req.body, [
      'libraryId',
      'requestId',
      'question',
      'previewId',
      'capture',
      'modelSelection',
      'engine',
    ]);
    const engine = resolveEngine(body.engine);
    const doc = await getDoc(req, body);
    const saved = getSession(doc, req.params.sessionId);
    uuidValue(body.requestId, '发送请求');

    const existing = saved.turns.find((t) => t.requestId === body.requestId);
    if (existing) {
      if (
        existing.question !== body.question ||
        existing.previewId !== body.previewId ||
        (existing.engine || DEFAULT_CLI_ENGINE) !== engine ||
        JSON.stringify(existing.modelSelection || null) !== JSON.stringify(body.modelSelection || null)
      ) {
        throw new HttpError(409, '不能修改已接收的发送请求。');
      }
      return res.json({ session: saved, replayed: true });
    }

    const preview = previews.get(body.previewId);
    if (!preview || preview.documentId !== doc.id || Date.now() - preview.at > 300_000) {
      throw new HttpError(409, '上下文预览已过期，请重新核对。');
    }
    const current = await snapshot(doc, body.capture);
    if (comparable(current) !== comparable(preview.context)) {
      throw new HttpError(409, '阅读位置或参考内容已变化，请重新核对上下文后发送。');
    }

    let modelSelection;
    if (body.modelSelection !== undefined) {
      try {
        modelSelection = validateModelSelection(
          body.modelSelection,
          await connect(engine),
          cliEngineMeta(engine).label,
        );
      } catch (error) {
        throw new HttpError(400, error.message);
      }
    }

    if (engine === 'codex-cli') {
      if (antigravityActive.has(saved.id)) {
        throw new HttpError(409, '请先等待或停止当前回答。');
      }
      const historyExcerpt = buildCrossEngineExcerpt(saved, 'codex-cli');
      const value = await session(doc, saved.id);
      // The session owns accepted work even if the requesting HTTP window disappears.
      await value.send({
        requestId: body.requestId,
        question: body.question,
        snapshot: current,
        modelSelection,
        previewId: body.previewId,
        historyExcerpt,
        engine,
        beforeDispatch: async () => {
          const latest = await snapshot(doc, { ...body.capture, capturedAt: Date.now() });
          if (comparable(latest) !== comparable(current)) {
            throw new HttpError(409, '发送前原文或批注已变化；未发送问题，请重新核对。');
          }
        },
      });
      return res.json({ session: value.view(), replayed: false });
    }

    // Antigravity CLI turn
    if (
      antigravityActive.has(saved.id) ||
      live.get(saved.id)?.active() ||
      saved.turns.some((t) => ACTIVE.has(t.status) || t.status === 'uncertain')
    ) {
      throw new HttpError(409, '请先等待或核对上一轮回答。');
    }
    if (saved.turns.length >= 100) {
      throw new HttpError(413, '本会话已达 100 轮，请另开会话；原记录保留。');
    }
    if (runtimeFailedSessions.has(saved.id)) {
      throw new HttpError(409, '会话不可用，请先恢复本机存储。');
    }

    if (live.has(saved.id)) {
      live.get(saved.id).dispose();
      live.delete(saved.id);
    }

    const historyExcerpt = buildCrossEngineExcerpt(saved, 'antigravity-cli');
    const prompt = buildAntigravityPrompt({
      question: body.question,
      snapshot: current,
      historyExcerpt,
    });
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          engine,
          prompt,
          modelSelection: modelSelection || null,
        }),
      )
      .digest('hex');

    const latest = await snapshot(doc, { ...body.capture, capturedAt: Date.now() });
    if (comparable(latest) !== comparable(current)) {
      throw new HttpError(409, '发送前原文或批注已变化；未发送问题，请重新核对。');
    }

    const agySnapshot = structuredClone(current);
    agySnapshot.allowDocumentRead = false;

    const initialTurn = {
      requestId: body.requestId,
      ...(body.previewId ? { previewId: body.previewId } : {}),
      fingerprint,
      question: body.question,
      engine: 'antigravity-cli',
      snapshot: agySnapshot,
      ...(modelSelection ? { modelSelection } : {}),
      status: 'sending',
      turnId: null,
      items: [],
      approvals: [],
      toolReads: [],
      createdAt: new Date().toISOString(),
    };

    let expected = '';
    const initialSession = store.mutate(doc.id, (record) => {
      const index = record.sessions.findIndex((item) => item.id === saved.id);
      if (index < 0) throw new HttpError(404, '会话不属于当前文献。');
      const target = record.sessions[index];
      if (target.turns.length >= 100) throw new HttpError(413, '本会话已达 100 轮，请另开会话；原记录保留。');
      target.engine = 'antigravity-cli';
      target.turns.push(initialTurn);
      return target;
    });
    expected = JSON.stringify(initialSession);

    const controller = new AbortController();
    const mutateTurn = (fn) => {
      if (runtimeFailedSessions.has(saved.id)) return false;
      try {
        const updated = store.mutate(doc.id, (record) => {
          const index = record.sessions.findIndex((item) => item.id === saved.id);
          if (index < 0 || JSON.stringify(record.sessions[index]) !== expected) {
            throw new HttpError(409, '其他窗口或外部程序已修改会话，请保留输入并重新读取。');
          }
          const targetSession = record.sessions[index];
          const targetTurn = targetSession.turns.find((t) => t.requestId === body.requestId);
          if (!targetTurn) return targetSession;
          fn(targetSession, targetTurn);
          return targetSession;
        });
        expected = JSON.stringify(updated);
        return true;
      } catch {
        runtimeFailedSessions.add(saved.id);
        controller.abort();
        return false;
      }
    };

    const runFn = options.antigravity?.runTurn || runAntigravityTurn;
    const commandOverride = options.antigravity?.command;
    const priorConversationId = saved.threadIds?.['antigravity-cli'] || undefined;

    const promise = (async () => {
      try {
        const answer = await runFn({
          command: commandOverride,
          workspace: antigravityCwd,
          conversationId: priorConversationId,
          prompt,
          modelSelection,
          signal: controller.signal,
          onConversationId: (convId) => {
            mutateTurn((targetSession) => {
              targetSession.engine = 'antigravity-cli';
              targetSession.threadIds = {
                ...(targetSession.threadIds || {}),
                'antigravity-cli': convId,
              };
            });
          },
          onDispatch: () => {
            mutateTurn((_targetSession, targetTurn) => {
              if (targetTurn.status === 'sending') targetTurn.status = 'running';
            });
          },
          onDelta: (delta) => {
            mutateTurn((_targetSession, targetTurn) => {
              if (!targetTurn.items.length) {
                targetTurn.items.push({ id: 'agy-1', text: '' });
              }
              const item = targetTurn.items[0];
              const remaining = Math.max(0, MAX_ANSWER - item.text.length);
              if (remaining > 0) item.text += delta.slice(0, remaining);
              if (targetTurn.status === 'sending') targetTurn.status = 'running';
            });
          },
        });
        mutateTurn((_targetSession, targetTurn) => {
          if (answer.length > MAX_ANSWER) targetTurn.answerTruncated = true;
          targetTurn.items = [{ id: 'agy-1', text: answer.slice(0, MAX_ANSWER) }];
          targetTurn.status = 'completed';
          delete targetTurn.error;
        });
      } catch (error) {
        mutateTurn((_targetSession, targetTurn) => {
          if (controller.signal.aborted || error?.name === 'AbortError') {
            targetTurn.status = 'interrupted';
            delete targetTurn.error;
          } else {
            targetTurn.status = 'failed';
            targetTurn.error =
              error instanceof Error && error.message
                ? error.message
                : 'Antigravity 未完成这一轮；输入和已收到内容保留。';
          }
        });
      } finally {
        const entry = antigravityActive.get(saved.id);
        if (entry?.requestId === body.requestId) {
          antigravityActive.delete(saved.id);
        }
      }
    })();

    antigravityActive.set(saved.id, {
      controller,
      requestId: body.requestId,
      promise,
      mutateTurn,
    });

    return res.json({ session: initialSession, replayed: false });
  });

  reader.post(`${base}/sessions/:sessionId/stop`, async (req, res) => {
    objectBody(req.body, ['libraryId']);
    const doc = await getDoc(req, req.body);
    const saved = getSession(doc, req.params.sessionId);
    const activeAgy = antigravityActive.get(saved.id);
    if (activeAgy) {
      activeAgy.mutateTurn((_targetSession, targetTurn) => {
        if (ACTIVE.has(targetTurn.status)) targetTurn.status = 'stopping';
      });
      activeAgy.controller.abort();
      await Promise.race([
        activeAgy.promise.catch(() => {}),
        new Promise((r) => setTimeout(r, 3000)),
      ]);
      return res.json({ session: getSession(doc, saved.id) });
    }
    const value = live.get(saved.id);
    if (value) await value.stop();
    res.json({ session: value?.view() || saved });
  });

  reader.post(`${base}/sessions/:sessionId/recover`, async (req, res) => {
    objectBody(req.body, ['libraryId']);
    const doc = await getDoc(req, req.body);
    const saved = getSession(doc, req.params.sessionId);
    const hasUncertainAgy = saved.turns.some(
      (t) => t.status === 'uncertain' && (t.engine || DEFAULT_CLI_ENGINE) === 'antigravity-cli',
    );
    if (hasUncertainAgy) {
      store.mutate(doc.id, (record) => {
        const target = record.sessions.find((item) => item.id === saved.id);
        if (!target) return;
        for (const t of target.turns) {
          if (t.status === 'uncertain' && (t.engine || DEFAULT_CLI_ENGINE) === 'antigravity-cli') {
            const hasText = (t.items || []).some((i) => typeof i.text === 'string' && i.text.trim());
            t.status = hasText ? 'interrupted' : 'failed';
            t.approvals = [];
            t.error = hasText
              ? '已核对中断的 Antigravity 轮次；已收到部分内容保留，可继续提问。'
              : '已核对中断的 Antigravity 轮次；原内容已保留，可继续提问。';
          }
        }
      });
    }
    const after = getSession(doc, req.params.sessionId);
    const hasUncertainCodex = after.turns.some(
      (t) => t.status === 'uncertain' && (t.engine || DEFAULT_CLI_ENGINE) === 'codex-cli',
    );
    if (hasUncertainCodex || after.threadId) {
      const value = await session(doc, after.id);
      await value.recover();
      return res.json({ session: value.view() });
    }
    return res.json({ session: after });
  });

  reader.post(`${base}/sessions/:sessionId/deny`, async (req, res) => {
    objectBody(req.body, ['libraryId', 'approvalId']);
    const doc = await getDoc(req, req.body);
    const saved = getSession(doc, req.params.sessionId);
    const value = live.get(saved.id);
    if (!value) throw new HttpError(409, '审批连接已断开，请恢复会话。');
    value.deny(req.body.approvalId);
    res.json({ session: value.view() });
  });

  return {
    answerForExport(doc, sessionId, requestId, itemId) {
      return originalAnswer(doc, getSession(doc, sessionId), requestId, itemId, HttpError);
    },
    async close() {
      closing = true;
      for (const activeAgy of antigravityActive.values()) {
        activeAgy.controller.abort();
      }
      await Promise.allSettled([
        ...creating.values(),
        ...[...antigravityActive.values()].map((v) => v.promise),
      ]);
      for (const value of live.values()) await value.stop().catch(() => {});
      try {
        await Promise.allSettled(
          [...live.values()].flatMap((value) => [...value.toolWork.values()]),
        );
        if (runtimePromise) await (await runtimePromise.catch(() => null))?.close();
      } finally {
        for (const [rpc, guard] of requestGuards) {
          rpc.off('request', guard);
          rpc.off('disconnect', guard.disconnect);
          rpc.off('notification', guard.account);
        }
        requestGuards.clear();
        for (const value of live.values()) value.dispose();
        live.clear();
        antigravityActive.clear();
        store.close();
      }
    },
  };
}
