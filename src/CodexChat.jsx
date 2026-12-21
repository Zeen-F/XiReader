import React, { useCallback, useEffect, useRef, useState } from 'react';
import CodexComposer, { CODEX_ACTIVE_STATES } from './CodexComposer.jsx';
import CodexConnection, { useCodexConnection } from './CodexConnection.jsx';
import CodexContextTray from './CodexContextTray.jsx';
import { backgroundPolling, usePanelPoll } from './use-panel-poll.js';
import {
  CLI_ENGINES,
  DEFAULT_CLI_ENGINE,
  cliEngineMeta,
  isCliEngine,
} from '../shared/cli-engines.mjs';
import { api } from './api.js';
import './codex-chat.css';

const ownerId = crypto.randomUUID();

function CodexChat({
  active, libraryId, document, page, selection, annotation, readingSnapshotRef,
  onStateChange, target, onSaveAnswer, onSendAnswerToKnowledge, vaultMode,
}) {
  const [engine, setEngineState] = useState(() => {
    try {
      const saved = localStorage.getItem('paperdesk-cli-engine');
      return isCliEngine(saved) ? saved : DEFAULT_CLI_ENGINE;
    } catch {
      return DEFAULT_CLI_ENGINE;
    }
  });
  const setEngine = useCallback((next) => {
    const valid = isCliEngine(next) ? next : DEFAULT_CLI_ENGINE;
    setEngineState(valid);
    try { localStorage.setItem('paperdesk-cli-engine', valid); } catch { /* ignore */ }
  }, []);
  const [connections, setConnections] = useState(() =>
    Object.fromEntries(
      CLI_ENGINES.map((item) => [
        item.id,
        {
          state: 'disconnected',
          message: '连接后可选择真实模型与推理强度；连接检查不发送阅读资料。',
          models: [],
        },
      ]),
    ),
  );
  const [modelSelections, setModelSelections] = useState({});
  const updateConnection = useCallback((targetEngine, valueOrUpdater) => {
    setConnections((prev) => {
      const currentConn = prev[targetEngine];
      const nextConn =
        typeof valueOrUpdater === 'function' ? valueOrUpdater(currentConn) : valueOrUpdater;
      if (JSON.stringify(currentConn) === JSON.stringify(nextConn)) return prev;
      return { ...prev, [targetEngine]: nextConn };
    });
  }, []);
  const updateModelSelection = useCallback((nextSelection) => {
    setModelSelections((prev) => ({ ...prev, [engine]: nextSelection }));
  }, [engine]);
  const connection = connections[engine];
  const controls = useCodexConnection({ engine, connection, onConnection: updateConnection, active });
  const modelSelection = modelSelections[engine] || null;
  const [sessions, setSessions] = useState([]);
  const [current, setCurrent] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pendingSelectionHidden, setPendingSelectionHidden] = useState(false);
  useEffect(() => setPendingSelectionHidden(false), [selection]);
  const [loaded, setLoaded] = useState(false);
  const [focusedMessage, setFocusedMessage] = useState(null);
  const createLock = useRef(false);
  const autoAttempt = useRef(null);
  const guard = useRef({});
  const reportState = useCallback(state => { guard.current = state; onStateChange(state); }, [onStateChange]);
  const safeSwitch = () => {
    if (guard.current.busy || (guard.current.dirty && guard.current.storageError)) {
      throw new Error('输入正在处理或无法暂存，请先保留草稿。');
    }
  };
  const generation = useRef(0);
  const alive = useRef(true);
  const currentRef = useRef(null);
  currentRef.current = current;
  const base = `/documents/${document.id}/codex`;

  useEffect(() => {
    if (connection?.state !== 'ready' || !connection.models?.length) return;
    const prior = [...(current?.turns || [])]
      .reverse()
      .find((t) => (t.engine || DEFAULT_CLI_ENGINE) === engine)?.modelSelection;
    setModelSelections((prevMap) => {
      const previous = prevMap[engine];
      const wanted = prior || previous;
      const model = connection.models.find(m => m.id === wanted?.model)
        || connection.models.find(m => m.isDefault)
        || connection.models[0];
      if (!model) return prevMap;
      const nextSel = {
        model: model.id,
        effort: model.efforts.includes(wanted?.effort) ? wanted.effort : (model.defaultEffort ?? null),
      };
      if (
        previous?.model === nextSel.model &&
        (previous?.effort ?? null) === (nextSel.effort ?? null)
      ) {
        return prevMap;
      }
      return { ...prevMap, [engine]: nextSel };
    });
  }, [connection, current?.id, engine]);

  const loadList = useCallback(async () => {
    const result = await api(`${base}/sessions?libraryId=${libraryId}`);
    if (alive.current) setSessions(result.sessions);
    return result.sessions;
  }, [base, libraryId]);

  const pointer = `paperdesk-codex-session:${libraryId}:${document.id}`;

  const choose = async (id, messageId) => {
    try { safeSwitch(); } catch (e) { setError(e.message); return; }
    const seq = ++generation.current;
    setError('');
    setBusy(true);
    try {
      const result = await api(`${base}/sessions/${id}?libraryId=${libraryId}`);
      if (alive.current && seq === generation.current) {
        if (messageId && !result.session.turns.some(t => t.requestId === messageId)) {
          throw new Error('原消息未找到，未切换到其他消息。');
        }
        setCurrent(result.session);
        setFocusedMessage(messageId || null);
        try { sessionStorage.setItem(pointer, id); localStorage.setItem(pointer, id); } catch { /* ignore */ }
      }
    } catch (e) {
      if (alive.current && seq === generation.current) setError(e.message);
    } finally {
      if (alive.current && seq === generation.current) setBusy(false);
    }
  };

  useEffect(() => {
    alive.current = true;
    loadList().then(async list => {
      let id;
      try { id = sessionStorage.getItem(pointer); } catch { /* ignore */ }
      if (id && list.some(s => s.id === id)) await choose(id);
      if (alive.current) setLoaded(true);
    }).catch(e => {
      if (alive.current) { setError(e.message); setLoaded(true); }
    });
    return () => { alive.current = false; ++generation.current; };
  }, [loadList]);

  const latestTurn = current?.turns.at(-1);
  const pollDelay = !CODEX_ACTIVE_STATES.has(latestTurn?.status) ? (backgroundPolling ? 3000 : 0)
    : latestTurn.items.some(item => item.text) ? 350 : 150;
  const sessionId = current?.id;
  const [pollError, setPollError] = useState('');
  useEffect(() => setPollError(''), [sessionId]);
  const readSession = useCallback(async signal => {
    const before = currentRef.current;
    const seq = generation.current;
    if (!before || before.id !== sessionId) return;
    try {
      const result = await api(`${base}/sessions/${sessionId}?libraryId=${libraryId}`, { signal });
      signal.throwIfAborted();
      // A slower read must never undo a newer send, stop or session switch.
      if (alive.current && seq === generation.current) {
        setPollError('');
        setCurrent(prev => prev === before ? result.session : prev);
      }
    } catch (error) {
      if (!signal.aborted && alive.current && seq === generation.current && currentRef.current === before) {
        setPollError(error.message);
      }
      throw error;
    }
  }, [base, libraryId, sessionId]);
  usePanelPoll(active, sessionId ? readSession : null, pollDelay);

  const create = async () => {
    if (busy || createLock.current) return;
    try { safeSwitch(); } catch (e) { setError(e.message); return; }
    createLock.current = true;
    setBusy(true);
    setError('');
    const seq = ++generation.current;
    try {
      const result = await api(`${base}/sessions`, {
        method: 'POST',
        body: JSON.stringify({
          libraryId,
          pdfSha256: document.pdfSha256,
          ownerId,
          requestId: crypto.randomUUID(),
          title: `阅读对话 ${sessions.length + 1}`,
        }),
      });
      if (alive.current && seq === generation.current) {
        setCurrent(result.session);
        try {
          sessionStorage.setItem(pointer, result.session.id);
          localStorage.setItem(pointer, result.session.id);
        } catch { /* ignore */ }
        const { id, title } = result.session;
        setSessions(list => list.some(s => s.id === id) ? list : [...list, { id, title }]);
      }
    } catch (e) {
      if (alive.current) setError(e.message);
    } finally {
      createLock.current = false;
      if (alive.current) setBusy(false);
    }
  };

  useEffect(() => {
    if (!loaded || !annotation?.id || current || busy || target?.sessionId || autoAttempt.current === annotation.focusRequest) return;
    autoAttempt.current = annotation.focusRequest;
    let remembered;
    try { remembered = localStorage.getItem(pointer); } catch { /* ignore */ }
    const found = sessions.find(s => s.id === remembered) || sessions.at(-1);
    if (found) void choose(found.id);
    else void create();
  }, [loaded, annotation?.focusRequest, current?.id, busy, sessions.length]);

  useEffect(() => {
    if (loaded && target?.sessionId) void choose(target.sessionId, target.requestId);
  }, [loaded, target?.focusRequest]);

  useEffect(() => {
    if (!focusedMessage || !current) return;
    const node = window.document.querySelector(`[data-codex-turn="${focusedMessage}"]`);
    node?.scrollIntoView({ block: 'center' });
    if (node) {
      node.classList.add('codex-message-focused');
      return () => node.classList.remove('codex-message-focused');
    }
  }, [focusedMessage, current?.id, current?.turns.length, target?.focusRequest]);

  const listedSessions = current && !sessions.some(item => item.id === current.id) ? [...sessions, current] : sessions;
  const capture = () => {
    if (!readingSnapshotRef.current) throw new Error('阅读器尚未准备好，请稍候。');
    return readingSnapshotRef.current();
  };

  return (
    <section className="codex-chat" aria-label="Codex 阅读对话">
      <header className="codex-chat-heading v2-codex-bar">
        <select
          aria-label="选择 Codex 会话"
          value={current?.id || ''}
          disabled={busy}
          onChange={e => e.target.value && choose(e.target.value)}
        >
          <option value="">选择历史会话或新建</option>
          {listedSessions.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
        </select>
        <button type="button" className="text-button v2-new-chat-btn" disabled={busy} onClick={create}>新对话</button>
      </header>
      {!current && (
        <CodexConnection
          engine={engine}
          engines={CLI_ENGINES}
          onEngineChange={setEngine}
          connection={connection}
          controls={controls}
          selection={modelSelection}
          onSelection={updateModelSelection}
          busy={busy}
        />
      )}
      {(error || pollError) && <p className="inline-error" role="alert">{error || pollError}</p>}
      {current ? (
        <CodexComposer
          key={current.id}
          ownerId={ownerId}
          libraryId={libraryId}
          document={document}
          session={current}
          onSession={setCurrent}
          capture={capture}
          annotation={annotation}
          onStateChange={reportState}
          onSaveAnswer={onSaveAnswer}
          onSendAnswerToKnowledge={onSendAnswerToKnowledge}
          vaultMode={vaultMode}
          engine={engine}
          engines={CLI_ENGINES}
          onEngineChange={setEngine}
          connection={connection}
          modelSelection={modelSelection}
          controls={controls}
          onModelSelection={updateModelSelection}
          onExplicitTurn={() => setFocusedMessage(null)}
          readingPage={page}
          selection={selection}
          initialSelectionIncluded={!pendingSelectionHidden}
        />
      ) : (
        <div className="codex-empty">
          <CodexContextTray
            document={document}
            page={page}
            included
            selection={selection}
            selectionIncluded={!pendingSelectionHidden}
            onRemoveSelection={() => setPendingSelectionHidden(true)}
            onRestoreSelection={() => setPendingSelectionHidden(false)}
          />
          <h3>从正在读的地方问起</h3>
          <p>新建对话后即可直接提问；发送时自动附带当前页、选区与批注，旧会话保留各轮冻结的参考。</p>
          <button type="button" className="primary-button" disabled={busy} onClick={create}>开始 {cliEngineMeta(engine).label} 对话</button>
        </div>
      )}
    </section>
  );
}

export default function LazyCodexChat({ active, ...props }) {
  const [opened, setOpened] = useState(active);
  useEffect(() => { if (active) setOpened(true); }, [active]);
  return opened ? <CodexChat active={active || backgroundPolling} {...props} /> : null;
}
