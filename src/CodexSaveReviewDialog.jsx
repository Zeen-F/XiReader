import React, { useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { cliEngineMeta } from '../shared/cli-engines.mjs';
import CodexMarkdown from './codex-markdown.jsx';

export default function CodexSaveReviewDialog({ saveReview, busy, error, onChange, onClose, onConfirm }) {
  const saveDialog = useRef(null);
  const saveCancel = useRef(null);
  const selectedParts = useMemo(() => new Set(saveReview?.indices), [saveReview?.indices]);

  useEffect(() => {
    if (!saveReview || !saveDialog.current) return;
    const dialog = saveDialog.current;
    dialog.showModal();
    saveCancel.current?.focus();
    return () => { if (dialog.open) dialog.close(); };
  }, [saveReview?.turn.requestId, saveReview?.target]);

  if (!saveReview) return null;

  return createPortal(
    <dialog
      ref={saveDialog}
      aria-label={`核对保存的 ${cliEngineMeta(saveReview.turn.engine).label} 回答`}
      className="codex-save-dialog"
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          event.preventDefault();
          if (!busy) onClose();
        }
      }}
      onCancel={event => {
        event.stopPropagation();
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <h3>{saveReview.target === 'annotation' ? '追加到本轮原批注' : '追加到本篇笔记'}</h3>
      {saveReview.target === 'notes' ? <>
        <p>勾选想留下的段落。笔记会保留原对话入口。</p>
        <section className="answer-picker" aria-label="选择回答段落">
          {saveReview.parts.length > 1 && <header>
            <span>已选 {saveReview.indices.length} / {saveReview.parts.length} 段</span>
            <button type="button" disabled={busy} onClick={() => onChange({ ...saveReview, indices: [0] })}>只留首段</button>
            <button type="button" disabled={busy} onClick={() => onChange({ ...saveReview,
              indices: saveReview.indices.length === saveReview.parts.length ? [] : saveReview.parts.map((_, i) => i),
            })}>{saveReview.indices.length === saveReview.parts.length ? '清空' : '全选'}</button>
          </header>}
          <div className="answer-parts">
            {saveReview.parts.map((part, index) => <label key={index}>
              <input type="checkbox" disabled={busy} checked={selectedParts.has(index)}
                aria-label={`第 ${index + 1} 段`} onChange={event => onChange({ ...saveReview,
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
        <button type="button" ref={saveCancel} disabled={busy} onClick={onClose}>取消保存</button>
        <button type="button" className="answer-accept" disabled={busy || saveReview.indices?.length === 0} onClick={onConfirm}>确认追加回答</button>
      </div>
    </dialog>,
    window.document.body,
  );
}
