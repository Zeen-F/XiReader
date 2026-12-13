import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, Eye, LoaderCircle, Square, X } from 'lucide-react';
import { completedAnswer } from '../shared/answer-export.mjs';
import CodexContextTray from './CodexContextTray.jsx';
import CodexConnection, { useCodexConnection } from './CodexConnection.jsx';
import { backgroundPolling, usePanelPoll } from './use-panel-poll.js';
import CodexMarkdown from './codex-markdown.jsx';
import { answerParagraphs } from './note-sections.mjs';
import {
  CLI_ENGINES,
  DEFAULT_CLI_ENGINE,
  cliEngineMeta,
  isCliEngine,
} from '../shared/cli-engines.mjs';
import { api } from './api.js';
import { createDiscussionDraftStore } from './discussion-drafts.mjs';
import './codex-chat.css';

const ownerId = crypto.randomUUID();
const activeStates = new Set(['preparing', 'sending', 'running', 'stopping', 'approval']);
const labels = {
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

function Composer({
  libraryId, document, session, onSession, capture, annotation, onStateChange,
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
  const selectedParts = React.useMemo(() => new Set(saveReview?.indices), [saveReview?.indices]);
  const [savedMessage, setSavedMessage] = useState(null);
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [storageError, setStorageError] = useState(draftStore.storageError);
  const saveDialog = useRef(null);
  const saveCancel = useRef(null);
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
  const active = activeStates.has(live?.status);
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
    if (!saveReview || !saveDialog.current) return;
    const dialog = saveDialog.current;
    dialog.showModal();
    saveCancel.current?.focus();
    return () => { if (dialog.open) dialog.close(); };
  }, [saveReview?.turn.requestId, saveReview?.target]);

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
                <Snapshot context={turn.snapshot} />
              </details>
            </div>
            <div className="codex-answer">
              <header className="codex-role-heading">
                <strong><span aria-hidden="true" className="codex-role-mark">{turnMeta.badge}</span> {turnMeta.label}</strong>
                <small className={`codex-turn-status status-${turn.status}`} role="status">{labels[turn.status]}</small>
              </header>
              {turn.items.length > 1 && (
                <details className="codex-process">
                  <summary>查看处理过程（{turn.items.length - 1}）</summary>
                  {turn.items.slice(0, -1).map(item => <p key={item.id}>{item.text}</p>)}
                </details>
              )}
              {turn.items.slice(-1).map(item => <CodexMarkdown key={item.id} text={item.text} />)}
              {activeStates.has(turn.status) && !turn.items.length && (
                <p className="codex-response-pending">
                  {turn.retrying
                    ? `网络或连接短暂波动，${turnMeta.label} 正在自动重试…`
                    : turn.toolReads?.some(t => t.status === 'running')
                      ? '正在补读文献…'
                      : `请求已接收，等待 ${turnMeta.label} 输出…`}
                </p>
              )}
              {activeStates.has(turn.status) && turn.items.length > 0 && turn.retrying && (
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
            <Snapshot context={preview.context} />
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

      {saveReview && createPortal(
        <dialog
          ref={saveDialog}
          aria-label={`核对保存的 ${cliEngineMeta(saveReview.turn.engine).label} 回答`}
          className="codex-save-dialog"
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              event.preventDefault();
              if (!busy) setSaveReview(null);
            }
          }}
          onCancel={event => {
            event.stopPropagation();
            event.preventDefault();
            if (!busy) setSaveReview(null);
          }}
        >
          <h3>{saveReview.target === 'annotation' ? '追加到本轮原批注' : '追加到本篇笔记'}</h3>
          {saveReview.target === 'notes' ? <>
            <p>勾选想留下的段落。笔记会保留原对话入口。</p>
            <section className="answer-picker" aria-label="选择回答段落">
              {saveReview.parts.length > 1 && <header>
                <span>已选 {saveReview.indices.length} / {saveReview.parts.length} 段</span>
                <button type="button" disabled={busy} onClick={() => setSaveReview({ ...saveReview, indices: [0] })}>只留首段</button>
                <button type="button" disabled={busy} onClick={() => setSaveReview({ ...saveReview,
                  indices: saveReview.indices.length === saveReview.parts.length ? [] : saveReview.parts.map((_, i) => i),
                })}>{saveReview.indices.length === saveReview.parts.length ? '清空' : '全选'}</button>
              </header>}
              <div className="answer-parts">
                {saveReview.parts.map((part, index) => <label key={index}>
                  <input type="checkbox" disabled={busy} checked={selectedParts.has(index)}
                    aria-label={`第 ${index + 1} 段`} onChange={event => setSaveReview({ ...saveReview,
                      indices: event.target.checked
                        ? [...saveReview.indices, index].sort((a, b) => a - b)
                        : saveReview.indices.filter(i => i !== index),
                    })}/>
                  <CodexMarkdown text={part}/>
                </label>)}
              </div>
            </section>
          </> : <>
            <p>保留原评论，并附上这条回答的对话来源。</p>
            <textarea aria-label="待保存的真实回答" readOnly value={saveReview.item.text} />
          </>}
          {error && <p role="alert" className="inline-error">{error}</p>}
          <div>
            <button type="button" ref={saveCancel} disabled={busy} onClick={() => setSaveReview(null)}>取消保存</button>
            <button type="button" className="answer-accept" disabled={busy || saveReview.indices?.length === 0} onClick={saveAnswer}>确认追加回答</button>
          </div>
        </dialog>,
        window.document.body,
      )}
    </>
  );
}

function Snapshot({ context }) {
  if (!context.included) return <p>不发送阅读上下文。</p>;
  return (
    <div className="codex-snapshot-body">
      {context.allowDocumentRead && <p>本轮允许 Codex 按需补读本篇 PDF；每次最多 3 页，每轮最多 4 次，过程将显示在本消息中。</p>}
      <p>{context.title} · 第 {context.page} 页</p>
      {context.visible?.length > 0 && (
        <p>可见范围：{context.visible.map(item => `第 ${item.page} 页（横向 ${Math.round(item.rect.x * 100)}–${Math.round((item.rect.x + item.rect.width) * 100)}%，纵向 ${Math.round(item.rect.y * 100)}–${Math.round((item.rect.y + item.rect.height) * 100)}%）`).join('；')}</p>
      )}
      {context.selection && (
        <section>
          <strong>选区 · 第 {context.selection.page} 页{context.selection.truncated ? ' · 已截断' : ''}</strong>
          <blockquote>{context.selection.quote || '区域选区：未发送图片或 OCR 文字'}</blockquote>
        </section>
      )}
      {context.annotation && (
        <section>
          <strong>批注 · 第 {context.annotation.page} 页{context.annotation.truncated ? ' · 已截断' : ''}</strong>
          <blockquote>{context.annotation.quote}</blockquote>
          <p>用户评论：{context.annotation.comment}</p>
        </section>
      )}
      {context.pages.map(page => (
        <section key={page.page}>
          <strong>第 {page.page} 页{page.truncated ? ' · 已截断' : ''}</strong>
          <p>{page.text || '没有可提取文字'}</p>
        </section>
      ))}
      {context.limitations.map((line, i) => <small key={i}>{line}</small>)}
    </div>
  );
}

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
  const pollDelay = !activeStates.has(latestTurn?.status) ? (backgroundPolling ? 3000 : 0)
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
        <Composer
          key={current.id}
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
