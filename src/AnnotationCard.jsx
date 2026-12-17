import LegacyDiscussionHistory from './LegacyDiscussionHistory.jsx';
import CodexMarkdown from './codex-markdown.jsx';
import { codexMessageSources } from '../shared/codex-message-source.mjs';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronUp, Copy, Pencil, Trash2, ScanLine, MessageSquare, Send } from 'lucide-react';

const SOURCE_LINK_LINE = /^\s*\[查看原对话\]\((xireader-message:\/\/[^()\s]+)\)\s*$/gim;
function annotationDisplayText(text) {
  if (!text) return '';
  const cleaned = text
    .replace(SOURCE_LINK_LINE, (line, url) => (codexMessageSources(url)[0]?.url === url ? '' : line))
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return cleaned || text;
}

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
}) {
  const initial = useRef(drafts.edit(annotation));
  const [editing, setEditing] = useState(Boolean(initial.current));
  const [comment, setComment] = useState(initial.current?.comment ?? annotation.comment);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const [conflicted, setConflicted] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const draft = drafts.edit(annotation);
  const change = value => {
    setComment(value);
    setError('');
    const base = drafts.edit(annotation) || drafts.editDraft(annotation, value);
    drafts.write({ ...base, comment: value });
  };
  const discard = () => {
    const value = drafts.edit(annotation);
    if (value) drafts.clear(value);
    setComment(annotation.comment);
    setEditing(false);
    setError('');
    setConflicted(false);
  };
  const save = async () => {
    if (busy) return;
    const snapshot = drafts.write(drafts.edit(annotation) || drafts.editDraft(annotation, comment));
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
        if (alive.current) { setComment(next.comment); setEditing(false); setConflicted(false); }
      } else if (retained && retained.baseUpdatedAt === snapshot.baseUpdatedAt) {
        drafts.write({ ...retained, baseUpdatedAt: next.updatedAt, baseComment: next.comment, baseColor: next.color });
      }
    } catch (failure) {
      if (alive.current) {
        if (failure.status === 409) setConflicted(true);
        setError(failure.status === 409 ? '批注已在其他窗口更新，你的草稿仍在这里。请载入最新评论并手动合并。' : '保存失败，草稿已保留。');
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
      if (alive.current) { setComment(next.comment); setEditing(false); setError(''); setConflicted(false); }
    } catch (failure) {
      if (alive.current) setError(failure.message);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  return (
    <article data-annotation-id={annotation.id} className={`annotation-card border-${annotation.color}`}>
      <div className="annotation-top">
        <button className="page-link" onClick={() => onJump(annotation)}>第 {annotation.page} 页 <ArrowUpRight size={12} /></button>
        <div>
          <button className="icon-button small" disabled={busy} aria-label="编辑批注" onClick={() => { setEditing(!editing); setComment(drafts.edit(annotation)?.comment ?? annotation.comment); }}><Pencil size={13} /></button>
          <button className="icon-button small" disabled={busy} aria-label="删除批注" onClick={() => setConfirm(true)}><Trash2 size={13} /></button>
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
      {editing ? (
        <div className="annotation-edit">
          <textarea aria-label="编辑批注内容" placeholder="支持 Markdown 与 LaTeX 公式（如 $V_X$、$$...$$、\[...\]）" value={comment} maxLength={20000} onChange={event => change(event.target.value)} />
          {draft && <p className="draft-hint">评论草稿保留在当前浏览器，尚未保存到文献库。</p>}
          {error && <p role="alert" className="inline-error">{error}</p>}
          <div className="button-row">
            <button className="text-button" disabled={busy} onClick={() => setEditing(false)}>取消</button>
            {draft && <button className="text-button" disabled={busy} onClick={discard}>放弃草稿</button>}
            <button disabled={busy} className="mini-primary" onClick={save}>保存</button>
          </div>
          {conflicted && <button className="text-button" disabled={busy} onClick={reload}>载入最新评论，保留草稿</button>}
        </div>
      ) : (() => {
        const displayComment = annotationDisplayText(annotation.comment);
        const longComment = displayComment.length > 520 || displayComment.split('\n').length > 14;
        return (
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
              <p className="annotation-comment annotation-comment-empty">{annotation.kind === 'region' ? '仅标记区域，暂无评论' : '仅高亮，暂无评论'}</p>
            )}
            {draft && <button className="text-button" onClick={() => { setComment(draft.comment); setEditing(true); }}>继续编辑评论草稿</button>}
          </>
        );
      })()}
      <div className="v2-ann-card-actions">
        {onDiscuss && (
          <button className="annotation-discuss" onClick={() => onDiscuss(annotation)}>
            <MessageSquare size={13} /> 问 Codex · 讨论这条批注<ArrowUpRight size={12} />
          </button>
        )}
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
    </article>
  );
}
