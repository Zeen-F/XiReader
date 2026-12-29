import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, Eye, LoaderCircle, Square, X } from 'lucide-react';
import { completedAnswer } from '../shared/answer-export.mjs';
import { cliEngineMeta } from '../shared/cli-engines.mjs';
import { api } from './api.js';
import CodexConnection from './CodexConnection.jsx';
import CodexContextTray from './CodexContextTray.jsx';
import CodexMarkdown from './codex-markdown.jsx';
import CodexSaveReviewDialog from './CodexSaveReviewDialog.jsx';
import CodexSnapshot from './CodexSnapshot.jsx';
import { createDiscussionDraftStore } from './discussion-drafts.mjs';
import { answerParagraphs } from './note-sections.mjs';

export const CODEX_ACTIVE_STATES = new Set(['preparing', 'sending', 'running', 'stopping', 'approval']);

const TURN_STATUS_LABELS = {
  preparing: '准备连接',
  sending: '正在发送',
  running: '正在回答',
  stopping: '正在停止',
  approval: '等待你拒绝权限或停止',
  uncertain: '结果待核对',
  failed: '未完成',
  completed: '已完成',
  interrupted: '已停止',
};

export default function CodexComposer({
  ownerId, libraryId, document, session, onSession, capture, annotation, onStateChange,
  onSaveAnswer, onSendAnswerToKnowledge, vaultMode, engine, engines, onEngineChange,
  connection, modelSelection, controls, onModelSelection, readingPage, selection,
  onExplicitTurn, initialSelectionIncluded = true,
}) {
  const engineMeta = cliEngineMeta(engine);
  const engineLabel = engineMeta.label;
  const [draftStore] = useState(() => createDiscussionDraftStore({
    libraryId, documentId: document.id, threadId: `codex:${session.id}`, owner: ownerId,
  }));
  const [draft, setDraft] = useState(() => draftStore.read());
  const [include, setInclude] = useState(true);
  const [mode, setMode] = useState(annotation?.id ? 'annotation' : 'follow');
  const [allowRead, setAllowRead] = useState(false);
  const [includeSelection, setIncludeSelection] = useState(initialSelectionIncluded);
  const [saveReview, setSaveReview] = useState(null);
  const [savedMessage, setSavedMessage] = useState(null);
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [storageError, setStorageError] = useState(draftStore.storageError);
  const historyNode = useRef(null);
  const followOutput = useRef(true);
  const explicitTurn = useRef(null);
  const alive = useRef(true);
  const lock = useRef(false);
  const request = useRef(null);
  const previewSequence = useRef(0);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const base = `/documents/${document.id}/codex/sessions/${session.id}`;
  const live = session.turns.at(-1);
  const active = CODEX_ACTIVE_STATES.has(live?.status);
  const uncertain = session.turns.some(t => t.status === 'uncertain');

  useEffect(() => {
    const own = Boolean(live && explicitTurn.current === live.requestId);
    if (own) { followOutput.current = true; explicitTurn.current = null; }
    if (followOutput.current && historyNode.current) {
      const list = historyNode.current;
      const last = list.lastElementChild;
      if (last && (own || !live?.items.length || ['completed', 'interrupted'].includes(live?.status))) {
        list.scrollTop += last.getBoundingClientRect().top - list.getBoundingClientRect().top - 4;
      } else {
        list.scrollTop = list.scrollHeight;
      }
    }
  }, [session.turns.length, live?.status, live?.items.map(i => i.text.length).join(',')]);

  useEffect(() => {
    if (!savedMessage) return;
    const status = historyNode.current?.querySelector(`[data-codex-turn="${savedMessage.requestId}"] .codex-save-confirmation`);
    if (status && historyNode.current) {
      followOutput.current = false;
      const list = historyNode.current;
      const box = status.getBoundingClientRect();
      list.scrollTop += box.top - list.getBoundingClientRect().top - (list.clientHeight - box.height) / 2;
      status.focus({ preventScroll: true });
    }
  }, [savedMessage]);

  const store = value => {
    draftStore.write(value);
    setDraft(value);
    setStorageError(draftStore.storageError);
  };

  useEffect(() => {
    onStateChange({ dirty: Boolean(draft.question), storageError, busy });
  }, [draft.question, storageError, busy, onStateChange]);
  useEffect(() => () => onStateChange({ dirty: false, storageError: false, busy: false }), [onStateChange]);

  const currentCapture = () => {
    const reading = capture();
    return {
      ...reading,
      selection: includeSelection ? reading.selection : null,
      libraryId,
      includeContext: include,
      allowDocumentRead: include && engineMeta.supportsDocumentRead && allowRead,
      mode,
      annotationId: mode === 'annotation' ? annotation?.id || null : null,
    };
  };

  const invalidate = () => { ++previewSequence.current; setPreview(null); request.current = null; };
  useEffect(() => { invalidate(); }, [include, includeSelection, mode, allowRead, engine, annotation?.id, annotation?.comment]);
  useEffect(() => {
    if (annotation?.id) {
      setMode('annotation');
      setInclude(true);
      setNotice(`已将下一条消息的引用切换到 PDF 第 ${annotation.page} 页批注；历史和草稿未改变。`);
      window.document.querySelector('.codex-chat .v2-composer-card textarea')?.focus();
    }
  }, [annotation?.focusRequest]);

  const lastSelection = useRef(selection);
  useEffect(() => {
    if (lastSelection.current !== selection) {
      lastSelection.current = selection;
      setIncludeSelection(true);
    }
  }, [selection]);
  useEffect(() => { if (!annotation?.id) setMode('follow'); }, [annotation?.id]);
  useEffect(() => { request.current = null; }, [modelSelection?.model, modelSelection?.effort, engine]);

  const reviewNote = (turn, item) => {
    const parts = answerParagraphs(item.text);
    setSaveReview({ turn, item, target: 'notes', parts, indices: parts.map((_, i) => i) });
  };

  const saveAnswer = async () => {
    if (lock.current || !saveReview) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await onSaveAnswer({
        sessionId: session.id,
        requestId: saveReview.turn.requestId,
        itemId: saveReview.item.id,
        target: saveReview.target,
        selection: saveReview.target === 'notes'
          ? { original: saveReview.item.text, indices: saveReview.indices }
          : undefined,
      });
      setSavedMessage({
        requestId: saveReview.turn.requestId,
        text: saveReview.target === 'annotation'
          ? '✓ 已保存到此批注 · 原评论和对话来源已保留'
          : '✓ 已保存到笔记 · 原内容和对话来源已保留',
      });
      setSaveReview(null);
    } catch (e) {
      setError(e.message);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const check = async () => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    const seq = ++previewSequence.current;
    try {
      const result = await api(`/documents/${document.id}/codex/context`, {
        method: 'POST',
        body: JSON.stringify({ libraryId, capture: currentCapture() }),
      });
      if (alive.current && seq === previewSequence.current) {
        setPreview(result);
        request.current = null;
      }
    } catch (e) {
      if (alive.current) setError(e.message);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const canSend = !busy && !active && !uncertain && connection.state === 'ready' && Boolean(modelSelection?.model) && Boolean(draft.question.trim());

  const send = async () => {
    if (lock.current || !draft.question.trim() || active || uncertain || connection.state !== 'ready' || !modelSelection?.model) return;
    lock.current = true;
    followOutput.current = true;
    onExplicitTurn();
    setBusy(true);
    setError('');
    try {
      const snapCapture = currentCapture();
      let previewId = preview?.previewId;
      // Claudian-style direct send: if user hasn't opened an explicit preview,
      // capture & freeze the current reading snapshot automatically on submit.
      if (!previewId) {
        const fresh = await api(`/documents/${document.id}/codex/context`, {
          method: 'POST',
          body: JSON.stringify({ libraryId, capture: snapCapture }),
        });
        if (!alive.current) return;
        previewId = fresh.previewId;
      }
      const body = request.current || {
        libraryId,
        requestId: crypto.randomUUID(),
        question: draft.question.trim(),
        engine,
        modelSelection,
        previewId,
        capture: snapCapture,
      };
      request.current = body;
      explicitTurn.current = body.requestId;
      const result = await api(`${base}/turns`, { method: 'POST', body: JSON.stringify(body) });
      if (alive.current) {
        onSession(result.session);
        store({ ...draft, question: '' });
        setPreview(null);
        request.current = null;
      }
    } catch (e) {
      if (alive.current) {
        setError(e.message);
        if ([400, 409, 413, 422].includes(e.status)) {
          request.current = null;
          setPreview(null);
        } else {
          // A failed HTTP response is not proof that model work was rejected.
          try {
            const result = await api(`${base}?libraryId=${libraryId}`);
            onSession(result.session);
          } catch { /* preserve error */ }
        }
      }
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const action = async (kind, extra = {}) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await api(`${base}/${kind}`, { method: 'POST', body: JSON.stringify({ libraryId, ...extra }) });
      if (alive.current) onSession(result.session);
    } catch (e) {
      if (alive.current) setError(e.message);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };

  return (
    <>
      <ol
        ref={historyNode}
        onScroll={() => {
          const n = historyNode.current;
          if (n) followOutput.current = n.scrollHeight - n.scrollTop - n.clientHeight < 48;
        }}
        className="codex-chat-history"
        aria-label="Codex 对话记录"
      >
        {session.turns.map(turn => {
          const turnMeta = cliEngineMeta(turn.engine);
          return (
            <li key={turn.requestId} data-codex-turn={turn.requestId}>
              <div className="codex-question">
                <header className="codex-role-heading">
                  <strong>你</strong>
                  <span>已发送</span>
                </header>
                <p>{turn.question}</p>
                <small>
                  {turn.snapshot.included
                    ? `已发送参考 · PDF 第 ${turn.snapshot.page} 页${turn.snapshot.mode === 'annotation' ? ' · 固定批注' : ''}`
                    : '未附带阅读上下文'}
                </small>
                <details>
                  <summary>查看本轮冻结的参考</summary>
                  <CodexSnapshot context={turn.snapshot} />
                </details>
              </div>
              <div className="codex-answer">
                <header className="codex-role-heading">
                  <strong><span aria-hidden="true" className="codex-role-mark">{turnMeta.badge}</span> {turnMeta.label}</strong>
                  <small className={`codex-turn-status status-${turn.status}`} role="status">{TURN_STATUS_LABELS[turn.status]}</small>
                </header>
                {turn.items.length > 1 && (
                  <details className="codex-process">
                    <summary>查看处理过程（{turn.items.length - 1}）</summary>
                    {turn.items.slice(0, -1).map(item => <p key={item.id}>{item.text}</p>)}
                  </details>
                )}
                {turn.items.slice(-1).map(item => <CodexMarkdown key={item.id} text={item.text} />)}
                {CODEX_ACTIVE_STATES.has(turn.status) && !turn.items.length && (
                  <p className="codex-response-pending">
                    {turn.retrying
                      ? `网络或连接短暂波动，${turnMeta.label} 正在自动重试…`
                      : turn.toolReads?.some(t => t.status === 'running')
                        ? '正在补读文献…'
                        : `请求已接收，等待 ${turnMeta.label} 输出…`}
                  </p>
                )}
                {CODEX_ACTIVE_STATES.has(turn.status) && turn.items.length > 0 && turn.retrying && (
                  <p className="codex-response-pending" role="status">网络波动，{turnMeta.label} 正在自动重试续传…</p>
                )}
                {turn.modelSelection && (
                  <small>{turn.modelSelection.model} · {turn.modelSelection.effort || '默认推理'}</small>
                )}
                {completedAnswer(turn) && turn.items.slice(-1).map(item => (
                  <div className="codex-message-actions" key={item.id}>
                    <button type="button" disabled={busy} onClick={() => reviewNote(turn, item)}>保存回答到笔记</button>
                    {turn.snapshot.annotation && (
                      <button type="button" disabled={busy} onClick={() => setSaveReview({ turn, item, target: 'annotation' })}>保存到此批注</button>
                    )}
                    {onSendAnswerToKnowledge && (
                      <button
                        type="button"
                        disabled={busy || !vaultMode}
                        title={vaultMode ? '收藏原回答与本轮实际附带的参考资料' : '请先连接 Obsidian 知识库'}
                        onClick={() => onSendAnswerToKnowledge({ sessionId: session.id, turn, item })}
                      >
                        发送到知识库
                      </button>
                    )}
                  </div>
                ))}
                {savedMessage?.requestId === turn.requestId && (
                  <p className="codex-save-confirmation" role="status" tabIndex={-1}>{savedMessage.text}</p>
                )}
                {turn.answerTruncated && <p role="alert" className="inline-error">回答超过本机容量上限，已保留部分内容，无法收藏。</p>}
                {turn.error && <p role="alert" className="inline-error">{turn.error}</p>}
                {(turn.toolReads || []).map(tool => (
                  <details className="codex-tool-event" key={tool.id}>
                    <summary>
                      补读 PDF 第 {tool.pages?.join('、') || '—'} 页 · {({ running: '读取中', completed: '已读取', denied: '未授权', failed: '失败' })[tool.status] || tool.status}
                    </summary>
                    {tool.error && <p role="alert">{tool.error}</p>}
                    {tool.output && <pre>{JSON.stringify(tool.output, null, 2)}</pre>}
                  </details>
                ))}
                {turn.approvals.map(approval => (
                  <div key={String(approval.id)} className="codex-approval" role="alert">
                    <p>{approval.description}</p>
                    <code>{approval.method}</code>
                    <button type="button" disabled={busy} onClick={() => action('deny', { approvalId: approval.id })}>拒绝此次权限</button>
                  </div>
                ))}
              </div>
            </li>
          );
        })}
      </ol>

      {!session.turns.length && (
        <p className="codex-empty">直接向 {engineLabel} 提问当前阅读内容；发送时会自动附带并冻结当前页与选区参考。</p>
      )}

      <div className="codex-composer v2-claudian-composer">
        {/* Layer 1: Compact context tray + inline pills */}
        <CodexContextTray
          document={document}
          page={readingPage}
          included={include}
          selection={selection}
          selectionIncluded={includeSelection}
          annotation={annotation}
          mode={mode}
          disabled={busy}
          onRemoveDocument={() => setInclude(false)}
          onRemoveSelection={() => setIncludeSelection(false)}
          onRestoreSelection={() => setIncludeSelection(true)}
          onFollow={() => {
            setMode('follow');
            setInclude(true);
            setIncludeSelection(true);
            setNotice('下一条消息改为跟随阅读；已发送消息不变。');
          }}
        />

        <div className="codex-context-controls v2-ctx-pills">
          <label className={`v2-ctx-pill ${include ? 'active' : ''}`} title="发送时自动附带当前页与选区">
            <input type="checkbox" aria-label="附带本次阅读上下文" checked={include} disabled={busy} onChange={e => setInclude(e.target.checked)} />
            <span>附带阅读</span>
          </label>
          {include && (
            <label
              className={`v2-ctx-pill ${engineMeta.supportsDocumentRead && allowRead ? 'active' : ''}`}
              title={engineMeta.supportsDocumentRead ? '允许 Codex 本轮按需补读本篇 PDF（每次最多 3 页，最多 4 次）' : '当前仅 Codex CLI 支持按需翻页补读'}
            >
              <input
                type="checkbox"
                aria-label="允许本轮按需补读本篇 PDF（每次最多 3 页）"
                checked={engineMeta.supportsDocumentRead && allowRead}
                disabled={busy || !engineMeta.supportsDocumentRead}
                onChange={e => setAllowRead(e.target.checked)}
              />
              <span>允许补读</span>
            </label>
          )}
          {include && annotation && (
            <select aria-label={`${engineLabel} 参考方式`} value={mode} disabled={busy} onChange={e => setMode(e.target.value)}>
              <option value="follow">跟随阅读</option>
              <option value="annotation">固定批注</option>
            </select>
          )}
        </div>

        {/* Optional on-demand snapshot preview */}
        {preview && (
          <details open className="codex-snapshot v2-codex-preview">
            <summary>
              <span>将发送的参考 · 第 {preview.context.page} 页</span>
              <button
                type="button"
                className="v2-preview-close"
                aria-label="关闭上下文预览"
                onClick={event => { event.preventDefault(); event.stopPropagation(); setPreview(null); }}
              >
                <X size={12} />
              </button>
            </summary>
            <CodexSnapshot context={preview.context} />
          </details>
        )}

        {/* Disconnected / error banner (collapses into footer dot when ready) */}
        {connection.state !== 'ready' && (
          <CodexConnection
            compact
            engine={engine}
            engines={engines}
            connection={connection}
            controls={controls}
            selection={modelSelection}
            onSelection={onModelSelection}
            busy={busy || active}
          />
        )}

        {/* Layer 2 & 3: Unified Claudian input card + single-row bottom toolbar */}
        <div className="v2-composer-card">
          <textarea
            aria-label={`发给 ${engineLabel} 的问题`}
            value={draft.question}
            maxLength={12000}
            disabled={busy}
            placeholder={`向 ${engineLabel} 提问当前页或选区…（⌘↵ 发送）`}
            onChange={e => { request.current = null; store({ ...draft, question: e.target.value }); }}
            onKeyDown={e => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (canSend) void send();
              }
            }}
          />
          <div className="v2-composer-toolbar">
            <div className="v2-composer-toolbar-left">
              <select
                className="v2-engine-select"
                aria-label="选择 AI 引擎"
                title="切换本机 AI CLI 引擎"
                value={engine}
                disabled={busy || active}
                onChange={e => onEngineChange(e.target.value)}
              >
                {engines.map(item => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
              {connection.state === 'ready' && (
                <CodexConnection
                  compact
                  engine={engine}
                  engines={engines}
                  connection={connection}
                  controls={controls}
                  selection={modelSelection}
                  onSelection={onModelSelection}
                  busy={busy || active}
                />
              )}
            </div>
            <div className="codex-composer-actions v2-composer-toolbar-right">
              <button
                type="button"
                className={`v2-composer-icon-btn ${preview ? 'active' : ''}`}
                aria-label="核对上下文"
                title={`预览将发送给 ${engineLabel} 的完整上下文（可选）`}
                disabled={busy || active || uncertain}
                onClick={check}
              >
                <Eye size={13} />
              </button>
              {active && (
                <button
                  type="button"
                  className="secondary-button v2-composer-stop-btn"
                  aria-label="停止回答"
                  disabled={busy}
                  onClick={() => action('stop')}
                >
                  <Square size={11} />
                  <span>停止</span>
                </button>
              )}
              <button
                type="button"
                className="primary-button v2-composer-send-btn"
                aria-label={`发送给 ${engineLabel}`}
                title={connection.state !== 'ready' ? `请先连接 ${engineLabel}` : `发送给 ${engineLabel}（⌘↵）`}
                disabled={!canSend}
                onClick={send}
              >
                {busy ? <LoaderCircle size={13} className="spin" /> : <ArrowUp size={14} />}
                <span>{busy ? '发送中' : '发送'}</span>
              </button>
            </div>
          </div>
        </div>

        {uncertain && (
          <button type="button" className="secondary-button" disabled={busy} onClick={() => action('recover')}>核对原会话结果</button>
        )}
        {notice && <p role="status">{notice}</p>}
        {session.runtimeError && <p className="inline-error" role="alert">{session.runtimeError}</p>}
        {storageError && <p className="inline-error" role="alert">输入无法暂存，请保持窗口并保存后再切换。</p>}
        {error && <p className="inline-error" role="alert">{error}</p>}
      </div>

      <CodexSaveReviewDialog
        saveReview={saveReview}
        busy={busy}
        error={error}
        onChange={setSaveReview}
        onClose={() => setSaveReview(null)}
        onConfirm={saveAnswer}
      />
    </>
  );
}
