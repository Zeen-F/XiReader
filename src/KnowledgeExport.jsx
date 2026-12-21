import { useEffect, useRef, useState } from 'react';
import { api } from './api';

// Lives outside the selection toolbar so a focus change cannot discard a send attempt.
export default function KnowledgeExport({ draft, onClose, notify }) {
  const [comment, setComment] = useState(() => String(draft.initialComment || ''));
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(null);
  const [error, setError] = useState('');
  const [original, setOriginal] = useState(null);
  const lock = useRef(false);
  const answer = draft.answer;
  useEffect(() => {
    if (!answer) return;
    let current = true;
    api('/integrations/knowledge/answer/preview', { method:'POST', body:JSON.stringify(answer) })
      .then(value => {
        if (!current) return;
        setOriginal(value);
        setComment(value.comment);
      })
      .catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [answer]);
  const send = async () => {
    if (lock.current || (answer && (!original || original.saved))) return;
    lock.current = true;
    setBusy(true); setError('');
    const payload = attempt || (answer ? { ...answer, previewHash:original.previewHash, comment } : {
      requestId: crypto.randomUUID(),
      documentId: draft.documentId,
      page: draft.page,
      rects: draft.rects,
      quote: draft.quote || '',
      comment,
      ...(draft.preview ? { image: draft.preview } : {}),
    });
    setAttempt(payload);
    try {
      await api(answer ? '/integrations/knowledge/answer' : '/integrations/knowledge/export', { method: 'POST', body: JSON.stringify(payload) });
      onClose();
      notify('已导出，等待接收。可在萃思收集箱确认。', 'success');
    } catch (e) { setError(e.message); }
    finally { lock.current = false; setBusy(false); }
  };
  const onKeyDown = e => {
    e.stopPropagation();
    if (e.key === 'Tab') {
      const items = [...e.currentTarget.querySelectorAll('button:not(:disabled),textarea:not(:disabled)')];
      const first = items[0], last = items.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    }
  };
  return (
    <div className="modal-backdrop" onPointerDown={e => e.stopPropagation()} onKeyDown={onKeyDown}>
      <section className="annotation-modal" role="dialog" aria-modal="true" aria-label="发送到知识库">
        <div className="modal-heading">
          {answer ? <h2>收藏 AI 解读 <small>{original?.saved?'已导出，等待接收':'预览'}</small></h2>
            : <h2>留给下一次理解 <small>第 {draft.page} 页</small></h2>}
          <button disabled={busy} onClick={onClose}>{original?.saved?'关闭':'放弃本次发送'}</button>
        </div>
        {answer ? (original ? <AnswerPreview original={original}/> : !error && <p role="status">正在核对原回答…</p>) : draft.preview ? (
          <figure className="region-preview"><img src={draft.preview} alt="原始选区" /></figure>
        ) : draft.quote ? (
          <blockquote>{draft.quote}</blockquote>
        ) : (
          <p className="notes-intro">按 PDF 第 {draft.page} 页区域来源发送到知识工作台收集箱。</p>
        )}
        <label htmlFor="knowledge-comment">你的想法（可选）</label>
        <textarea id="knowledge-comment" autoFocus value={comment} disabled={busy || Boolean(attempt) || (Boolean(answer) && (!original || original.saved))} maxLength={20000} onChange={e => setComment(e.target.value)} />
        {error && <p className="inline-error" role="alert">{error} {attempt && '可按原内容重试，请求标识保持不变。'}</p>}
        <div className="modal-footer">
          <p>{original?.saved?'接收和审核状态请在萃思收集箱查看。':answer?'仅保存原回答、本轮参考和附言，不会再次调用 AI。':'保留原图和来源，不会调用 AI。'}</p>
          {!original?.saved && <button className="primary-button" disabled={busy || (Boolean(answer) && !original)} onClick={send}>{busy ? '正在保存…' : attempt ? '重试发送' : '发送到知识库'}</button>}
        </div>
      </section>
    </div>
  );
}

function AnswerPreview({original}) {
  const e = original.evidence;
  const pages = (items, label) => items.map((item,index) =>
    <details key={label+index}>
      <summary>{label} · 第 {item.page} 页{item.truncated?' · 已截断':''}</summary>
      <p>{item.text || '本页无可用文字'}</p>
    </details>);
  return <div className="knowledge-answer">
    <p className="notes-intro">{original.engine==='codex-cli'?'Codex':'Antigravity'}{original.model?' · '+original.model:''}</p>
    <div className="knowledge-original" aria-label="完整原回答">{original.answer}</div>
    {!e ? <p>本轮未附带阅读上下文。</p> : <details>
      <summary>本轮参考 · {e.title} · PDF 第 {e.page} 页</summary>
      {e.selection && <p>第 {e.selection.page} 页 · {e.selection.kind==='region'?'区域选区，未传图或 OCR':('选文'+(e.selection.truncated?'（已截断）':'')+'\n'+e.selection.quote)}</p>}
      {e.annotation && <p>第 {e.annotation.page} 页 · 批注{e.annotation.truncated?'（已截断）':''}{'\n'+e.annotation.quote+'\n'+e.annotation.comment}</p>}
      {pages(e.pages,'页面文字')}
      {e.limitations.map((text,i)=><p key={i}>{text}</p>)}
      {e.supplements.map((read,i)=><div key={i}>{pages(read.pages,'补读')}{read.limitations.map((text,j)=><p key={j}>{text}</p>)}</div>)}
    </details>}
  </div>;
}
