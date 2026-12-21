import LegacyDiscussionHistory from './LegacyDiscussionHistory.jsx';
import CodexMarkdown from './codex-markdown.jsx';
import { codexMessageSources } from '../shared/codex-message-source.mjs';
import { HIGHLIGHT_COLORS } from '../shared/highlight-colors.mjs';
import { annotationDisplayText } from '../shared/annotation-sync.mjs';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight, Bold, Check, ChevronDown, ChevronUp, Copy, Eye, List,
  Maximize2, MessageSquare, Minimize2, Pencil, ScanLine, Send, Sigma, Trash2, X,
} from 'lucide-react';

const COLORS = HIGHLIGHT_COLORS.map(({ id, label }) => [id, label]);
const FORMATS = [
  [Bold, '加粗', '**', '**'],
  [List, '列表', '- ', ''],
  [Sigma, '行内公式', '$', '$'],
];

export default function AnnotationCard({
  annotation,
  drafts,
  onJump,
  onUpdate,
  onDelete,
  onReload,
  onDiscuss,
  onCopyCitation,
  onSendToKnowledge,
  vaultMode = false,
  libraryId,
  onOpenCodexSource,
  editRequestTick = 0,
  onEditClosed,
  isInViewport = false,
  isReadingActive = false,
  isLinkedHover = false,
  isPopoverActive = false,
  onHoverChange,
  onEditingChange,
}) {
  const initial = useRef(drafts.edit(annotation));
  const [editing, setEditing] = useState(Boolean(initial.current));
  const [expandedEditor, setExpandedEditor] = useState(false);
  const [preview, setPreview] = useState(false);
  const [comment, setComment] = useState(initial.current?.comment ?? annotation.comment);
  const [color, setColor] = useState(initial.current?.color ?? annotation.color);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const [conflicted, setConflicted] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const alive = useRef(true);
  const editorRef = useRef(null);
  const cardRef = useRef(null);
  const shouldFocusEditor = useRef(false);
  const handledEditTick = useRef(0);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    onEditingChange?.(annotation.id, editing);
    return () => { onEditingChange?.(annotation.id, false); };
  }, [annotation.id, editing, onEditingChange]);

  // Keep synced with external updates (e.g. AI answer appended) when not actively editing.
  useEffect(() => {
    if (!editing && !drafts.edit(annotation)) {
      setComment(annotation.comment);
      setColor(annotation.color);
    }
  }, [annotation.comment, annotation.color, annotation.updatedAt, editing, drafts]);

  const draft = drafts.edit(annotation);

  const openEditor = ({ expand = false } = {}) => {
    if (busy) return;
    const existing = drafts.edit(annotation);
    setComment(existing?.comment ?? annotation.comment);
    setColor(existing?.color ?? annotation.color);
    setPreview(false);
    setError('');
    setExpandedEditor(expand);
    shouldFocusEditor.current = true;
    setEditing(true);
  };

  const closeEditor = () => {
    if (busy) return;
    setEditing(false);
    setExpandedEditor(false);
    setPreview(false);
    onEditClosed?.(annotation.id);
  };

  useEffect(() => {
    if (!editRequestTick || editRequestTick === handledEditTick.current) return;
    handledEditTick.current = editRequestTick;
    if (busy) return;
    const existing = drafts.edit(annotation);
    setComment(existing?.comment ?? annotation.comment);
    setColor(existing?.color ?? annotation.color);
    setPreview(false);
    setError('');
    setExpandedEditor(false);
    shouldFocusEditor.current = true;
    setEditing(true);
    requestAnimationFrame(() => cardRef.current?.scrollIntoView({ block: 'nearest' }));
  }, [editRequestTick, busy, annotation, drafts]);

  // Auto-focus and size inline textarea comfortably when opening or expanding edit mode.
  useLayoutEffect(() => {
    if (!editing || preview) return;
    const node = editorRef.current;
    if (!node) return;
    if (!expandedEditor) {
      node.style.height = 'auto';
      node.style.height = `${Math.min(360, Math.max(120, node.scrollHeight + 4))}px`;
    }
    if (shouldFocusEditor.current) {
      shouldFocusEditor.current = false;
      node.focus({ preventScroll: true });
      const end = node.value.length;
      node.setSelectionRange(end, end);
      if (!expandedEditor) node.scrollIntoView({ block: 'nearest' });
    }
  }, [editing, preview, expandedEditor]);

  const persistDraft = (nextComment, nextColor) => {
    try {
      const base = drafts.edit(annotation) || drafts.editDraft(annotation, nextComment);
      drafts.write({ ...base, comment: nextComment, color: nextColor });
    } catch (failure) {
      setError(failure.message);
    }
  };

  const change = value => {
    setComment(value);
    setError('');
    persistDraft(value, color);
  };

  const changeColor = nextColor => {
    setColor(nextColor);
    setError('');
    persistDraft(comment, nextColor);
  };

  const insertFormat = (prefix, suffix) => {
    const field = editorRef.current;
    if (!field || busy) return;
    const { selectionStart: start, selectionEnd: end } = field;
    const block = !suffix;
    const left = block && start > 0 && comment[start - 1] !== '\n' ? `\n${prefix}` : prefix;
    const selected = comment.slice(start, end);
    const next = comment.slice(0, start) + left + selected + suffix + comment.slice(end);
    if (next.length > 20000) { setError('批注评论已达到 20,000 字符上限。'); return; }
    change(next);
    field.focus();
    requestAnimationFrame(() => field.setSelectionRange(start + left.length, end + left.length));
  };

  const insertBlockMath = () => {
    const field = editorRef.current;
    if (!field || busy) return;
    const { selectionStart: start, selectionEnd: end } = field;
    const selected = comment.slice(start, end);
    const prefix = (start > 0 && comment[start - 1] !== '\n' ? '\n' : '') + '$$\n';
    const suffix = '\n$$';
    const next = comment.slice(0, start) + prefix + selected + suffix + comment.slice(end);
    if (next.length > 20000) { setError('批注评论已达到 20,000 字符上限。'); return; }
    change(next);
    field.focus();
    requestAnimationFrame(() => field.setSelectionRange(start + prefix.length, end + prefix.length));
  };

  const discard = () => {
    const value = drafts.edit(annotation);
    if (value) drafts.clear(value);
    setComment(annotation.comment);
    setColor(annotation.color);
    setEditing(false);
    setExpandedEditor(false);
    setPreview(false);
    setError('');
    setConflicted(false);
    onEditClosed?.(annotation.id);
  };

  const save = async () => {
    if (busy) return;
    let snapshot;
    try {
      const base = drafts.edit(annotation) || drafts.editDraft(annotation, comment);
      snapshot = drafts.write({ ...base, comment, color });
    } catch (failure) {
      setError(failure.message);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const next = await onUpdate(annotation.documentId, annotation.id, {
        comment: snapshot.comment,
        color: snapshot.color,
        expectedAnnotationUpdatedAt: snapshot.baseUpdatedAt,
      });
      const retained = drafts.edit(annotation);
      if (retained?.generation === snapshot.generation) {
        drafts.clear(snapshot);
        if (alive.current) {
          setComment(next.comment);
          setColor(next.color);
          setEditing(false);
          setExpandedEditor(false);
          setPreview(false);
          setConflicted(false);
          onEditClosed?.(annotation.id);
        }
      } else if (retained && retained.baseUpdatedAt === snapshot.baseUpdatedAt) {
        drafts.write({ ...retained, baseUpdatedAt: next.updatedAt, baseComment: next.comment, baseColor: next.color });
      }
    } catch (failure) {
      if (alive.current) {
        if (failure.status === 409) setConflicted(true);
        setError(
          failure.status === 409
            ? '批注已在其他窗口更新，你的草稿仍在这里。请载入最新评论并手动合并。'
            : `保存失败，草稿已保留${failure.message ? `：${failure.message}` : '。'}`,
        );
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const reload = async () => {
    setBusy(true);
    try {
      const next = await onReload(annotation.documentId, annotation.id);
      const retained = drafts.edit(annotation);
      if (retained) drafts.clear(retained, { archive: true });
      if (alive.current) {
        setComment(next.comment);
        setColor(next.color);
        setEditing(false);
        setExpandedEditor(false);
        setPreview(false);
        setError('');
        setConflicted(false);
      }
    } catch (failure) {
      if (alive.current) setError(failure.message);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const handleEditorKeyDown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!busy) {
        if (expandedEditor) { shouldFocusEditor.current = true; setExpandedEditor(false); }
        else closeEditor();
      }
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      void save();
    }
  };

  const renderEditorBody = (inModal = false) => (
    <div className={`annotation-edit ${inModal ? 'is-modal-editor' : ''}`} onKeyDown={inModal ? undefined : handleEditorKeyDown}>
      <div className="annotation-edit-toolbar">
        <div className="annotation-edit-modes" role="group" aria-label="批注编辑视图">
          <button type="button" aria-pressed={!preview} onClick={() => { shouldFocusEditor.current = true; setPreview(false); }}>编辑</button>
          <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}><Eye size={12} /> 预览</button>
        </div>
        {!preview && (
          <div className="annotation-edit-formats" role="group" aria-label="批注排版工具">
            {FORMATS.map(([Icon, label, prefix, suffix]) => (
              <button
                type="button"
                key={label}
                aria-label={`插入${label}`}
                title={label}
                disabled={busy}
                onMouseDown={event => event.preventDefault()}
                onClick={() => insertFormat(prefix, suffix)}
              ><Icon size={13} /></button>
            ))}
            <button
              type="button"
              className="annotation-format-text-btn"
              aria-label="插入公式块"
              title="块级公式 $$...$$"
              disabled={busy}
              onMouseDown={event => event.preventDefault()}
              onClick={insertBlockMath}
            >$$</button>
          </div>
        )}
        <button
          type="button"
          className="icon-button small annotation-expand-editor-btn"
          aria-label={inModal ? '收起到侧栏编辑' : '放大编辑批注'}
          title={inModal ? '返回侧栏编辑' : '在宽窗口中编辑批注'}
          disabled={busy}
          onClick={() => { shouldFocusEditor.current = true; setExpandedEditor(!inModal); }}
        >{inModal ? <Minimize2 size={13} /> : <Maximize2 size={13} />}</button>
      </div>

      {preview ? (
        <div className="annotation-edit-preview annotation-comment-rich" aria-label="批注预览">
          {comment.trim()
            ? <CodexMarkdown text={annotationDisplayText(comment)} />
            : <p className="annotation-comment-empty">暂无批注内容，切回「编辑」输入文字或公式。</p>}
        </div>
      ) : (
        <textarea
          ref={editorRef}
          aria-label="编辑批注内容"
          placeholder="支持 Markdown 与 LaTeX 公式（如 $V_X$、$$...$$、\[...\]）"
          value={comment}
          maxLength={20000}
          onChange={event => change(event.target.value)}
        />
      )}

      {draft && <p className="draft-hint">评论草稿保留在当前浏览器，尚未保存到文献库。</p>}
      {error && <p role="alert" className="inline-error">{error}</p>}

      <div className="annotation-edit-footer">
        <div className="annotation-edit-colors" role="group" aria-label="修改高亮颜色">
          {COLORS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`v2-hl-dot ${value}`}
              aria-label={`高亮颜色：${label}`}
              title={`切换为${label}高亮`}
              aria-pressed={color === value}
              disabled={busy}
              onClick={() => changeColor(value)}
            >{color === value && <Check size={11} />}</button>
          ))}
        </div>
        <div className="button-row">
          <button type="button" className="text-button" disabled={busy} onClick={closeEditor}>取消</button>
          {draft && <button type="button" className="text-button" disabled={busy} onClick={discard}>放弃草稿</button>}
          <button type="button" disabled={busy} className="mini-primary" title="保存批注（⌘/Ctrl+Enter）" onClick={() => void save()}>保存</button>
        </div>
      </div>
      {conflicted && <button type="button" className="text-button" disabled={busy} onClick={() => void reload()}>载入最新评论，保留草稿</button>}
    </div>
  );

  const displayComment = annotationDisplayText(annotation.comment);
  const longComment = displayComment.length > 520 || displayComment.split('\n').length > 14;

  return (
    <article
      ref={cardRef}
      data-annotation-id={annotation.id}
      data-in-viewport={isInViewport ? 'true' : undefined}
      className={`annotation-card border-${editing ? color : annotation.color}${isInViewport ? ' is-in-viewport' : ''}${isReadingActive ? ' is-reading-active' : ''}${isLinkedHover ? ' is-linked-hover' : ''}${isPopoverActive ? ' is-popover-active' : ''}`}
      onMouseEnter={() => onHoverChange?.(annotation.id)}
      onMouseLeave={() => onHoverChange?.(null)}
    >
      <div className="annotation-top">
        <div className="annotation-top-left">
          <button className="page-link" onClick={() => onJump(annotation)}>第 {annotation.page} 页 <ArrowUpRight size={12} /></button>
          {isInViewport && <span className="annotation-in-view-tag" title="对应高亮正在当前阅读视口内">当前可见</span>}
        </div>
        <div>
          <button
            className={`icon-button small ${editing ? 'active' : ''}`}
            disabled={busy}
            aria-label="编辑批注"
            aria-pressed={editing}
            title={editing ? '退出编辑' : '编辑批注'}
            onClick={() => (editing ? closeEditor() : openEditor())}
          ><Pencil size={13} /></button>
          <button className="icon-button small" disabled={busy} aria-label="删除批注" title="删除批注" onClick={() => setConfirm(true)}><Trash2 size={13} /></button>
        </div>
      </div>
      {annotation.kind === 'region' ? (
        <button className="region-card-link" aria-label="框选区域" onClick={() => onJump(annotation)}>
          <ScanLine size={16} />
          <span>框选区域<small>回到页面查看标记</small></span>
          <ArrowUpRight size={14} />
        </button>
      ) : (
        <button className="annotation-quote-jump" aria-label={`回到第 ${annotation.page} 页批注原文`} onClick={() => onJump(annotation)}>
          <blockquote>{annotation.quote}</blockquote>
        </button>
      )}
      {editing && !expandedEditor ? renderEditorBody(false) : (
        <>
          {displayComment ? (
            <>
              <div className={`annotation-comment annotation-comment-rich ${longComment && collapsed ? 'is-collapsed' : ''}`}>
                <CodexMarkdown text={displayComment} />
              </div>
              {longComment && (
                <button
                  type="button"
                  className="annotation-expand-btn"
                  aria-expanded={!collapsed}
                  onClick={() => setCollapsed(value => !value)}
                >
                  {collapsed ? <><ChevronDown size={13} /> 展开全部批注</> : <><ChevronUp size={13} /> 收起长批注</>}
                </button>
              )}
            </>
          ) : (
            <button
              type="button"
              className="annotation-comment annotation-comment-empty annotation-add-comment-btn"
              disabled={busy}
              onClick={() => openEditor()}
            >{annotation.kind === 'region' ? '仅标记区域，暂无评论 · 点击添加批注' : '仅高亮，暂无评论 · 点击添加批注'}</button>
          )}
          {draft && !editing && <button type="button" className="text-button" onClick={() => openEditor()}>继续编辑评论草稿</button>}
        </>
      )}
      <div className="v2-ann-card-actions">
        {onDiscuss && (
          <button className="annotation-discuss" onClick={() => onDiscuss(annotation)}>
            <MessageSquare size={13} /> 问 Codex · 讨论这条批注<ArrowUpRight size={12} />
          </button>
        )}
        <button
          type="button"
          className={`v2-ann-action-btn ${editing ? 'active' : ''}`}
          disabled={busy}
          title={editing ? '收起编辑区' : '修改批注文字、公式或高亮颜色'}
          onClick={() => (editing ? closeEditor() : openEditor())}
        >
          <Pencil size={12} /> {editing ? '收起编辑' : '编辑'}
        </button>
        {onCopyCitation && (
          <button type="button" className="v2-ann-action-btn" aria-label="复制带页码引文" onClick={() => onCopyCitation(annotation)}>
            <Copy size={12} /> 复制引文
          </button>
        )}
        {onSendToKnowledge && (
          <button
            type="button"
            className="v2-ann-action-btn"
            disabled={!vaultMode}
            title={vaultMode ? '将此批注发送到知识工作台收集箱' : '请先连接 Obsidian 知识库'}
            onClick={() => onSendToKnowledge(annotation)}
          >
            <Send size={12} /> 知识库
          </button>
        )}
      </div>
      {codexMessageSources(annotation.comment).map(source => (
        <button key={source.url} className="text-button" onClick={() => onOpenCodexSource?.(source)}>查看原对话</button>
      ))}
      {libraryId && <LegacyDiscussionHistory libraryId={libraryId} documentId={annotation.documentId} annotationId={annotation.id} />}
      {confirm && (
        <div className="delete-confirm">
          删除这条批注？关联讨论会保留来源快照。
          <button className="text-button" disabled={busy} onClick={() => setConfirm(false)}>取消</button>
          <button className="text-button danger" disabled={busy} onClick={async () => {
            setBusy(true);
            setError('');
            try {
              await onDelete(annotation.documentId, annotation.id);
              const value = drafts.edit(annotation);
              if (value) drafts.clear(value);
              if (alive.current) setConfirm(false);
            } catch {
              if (alive.current) setError('删除结果未确认，草稿仍保留。请重新打开文献核对。');
            } finally {
              if (alive.current) setBusy(false);
            }
          }}>删除</button>
          {error && <p role="alert" className="inline-error">{error}</p>}
        </div>
      )}
      {editing && expandedEditor && createPortal(
        <div
          className="modal-backdrop annotation-edit-modal-backdrop"
          onPointerDown={event => { if (event.target === event.currentTarget && !busy) { shouldFocusEditor.current = true; setExpandedEditor(false); } }}
        >
          <section className="annotation-modal annotation-edit-modal" role="dialog" aria-modal="true" aria-label="编辑批注窗口" onKeyDown={handleEditorKeyDown}>
            <div className="modal-heading">
              <div>
                <span className="section-eyebrow">EDIT ANNOTATION</span>
                <h2>编辑批注 <small>第 {annotation.page} 页</small></h2>
              </div>
              <button type="button" className="icon-button" disabled={busy} aria-label="关闭编辑窗口" onClick={() => { shouldFocusEditor.current = true; setExpandedEditor(false); }}><X size={19} /></button>
            </div>
            {annotation.kind === 'text' && annotation.quote && <blockquote className="annotation-edit-modal-quote">{annotation.quote}</blockquote>}
            {renderEditorBody(true)}
          </section>
        </div>,
        window.document.body,
      )}
    </article>
  );
}
