import React from 'react';
import { Check, Highlighter, LoaderCircle, ScanLine, X } from 'lucide-react';
import { HIGHLIGHT_COLORS } from '../shared/highlight-colors.mjs';

export default function AnnotationModal({
  open,
  selection,
  comment,
  color,
  annotationBusy,
  hasAttempt,
  storageError,
  onClose,
  onChangeComment,
  onChangeColor,
  onDiscard,
  onCreate,
}) {
  if (!open || !selection) return null;

  return (
    <div
      className="modal-backdrop"
      onKeyDown={e => {
        if (e.key === 'Escape' && !annotationBusy) onClose();
        if (e.key === 'Tab') {
          const items = [...e.currentTarget.querySelectorAll('button:not(:disabled),textarea')];
          const first = items[0];
          const last = items.at(-1);
          if (e.shiftKey && window.document.activeElement === first) {
            e.preventDefault();
            last?.focus();
          } else if (!e.shiftKey && window.document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }
      }}
    >
      <section className="annotation-modal" role="dialog" aria-modal="true" aria-labelledby="annotation-title">
        <div className="modal-heading">
          <div>
            <span className="section-eyebrow">LEAVE A THOUGHT</span>
            <h2 id="annotation-title">
              {selection.kind === 'region' ? '区域批注' : '高亮与批注'} <small>第 {selection.page} 页</small>
            </h2>
          </div>
          <button className="icon-button" disabled={annotationBusy} aria-label="关闭批注窗口" onClick={onClose}>
            <X size={20} />
          </button>
        </div>

        {selection.kind === 'region' ? (
          <figure className="region-preview">
            {selection.preview && <img src={selection.preview} alt={`第 ${selection.page} 页框选区域预览`} />}
            <figcaption>
              {selection.restored
                ? '已恢复原页与矩形坐标；浏览器草稿不保存区域图片，请核对页面标记后保存。'
                : '批注绑定这块区域；原始 PDF 保持不变。'}
            </figcaption>
          </figure>
        ) : (
          <blockquote>{selection.quote}</blockquote>
        )}

        <label className="comment-label" htmlFor="new-comment">
          你的想法 <span>可选</span>
        </label>
        <textarea
          autoFocus
          id="new-comment"
          aria-label="批注评论"
          placeholder={
            selection.kind === 'region'
              ? '记录这段内容、公式或图表的疑问与理解（支持 Markdown 与公式）。'
              : '为什么这句话值得留下？（支持 Markdown 与公式）'
          }
          maxLength={20000}
          disabled={hasAttempt}
          value={comment}
          onChange={e => onChangeComment(e.target.value)}
          onKeyDown={e => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing && !annotationBusy) {
              e.preventDefault();
              void onCreate();
            }
          }}
        />

        {hasAttempt && (
          <p className="draft-hint">
            该次保存结果尚未确认，请重试保存或核对文献中的批注后放弃草稿。重试使用同一份内容，避免重复新增。
          </p>
        )}
        {storageError && (
          <p role="alert" className="inline-error">
            浏览器草稿无法写入，请保留当前窗口并确认保存成功。
          </p>
        )}

        <div className="modal-footer">
          <button className="text-button" disabled={annotationBusy} onClick={onDiscard}>
            放弃草稿
          </button>
          <div className="color-picker" aria-label="高亮颜色">
            {HIGHLIGHT_COLORS.map(({ id: v, label }) => (
              <button
                key={v}
                aria-label={label}
                aria-pressed={color === v}
                className={`color-choice ${v}`}
                disabled={annotationBusy || hasAttempt}
                onClick={() => onChangeColor(v)}
              >
                {color === v && <Check size={15} />}
              </button>
            ))}
          </div>
          <button className="primary-button" disabled={annotationBusy} onClick={onCreate}>
            {annotationBusy
              ? <LoaderCircle className="spin" size={16} />
              : selection.kind === 'region'
                ? <ScanLine size={16} />
                : <Highlighter size={16} />}{' '}
            保存批注
          </button>
        </div>
      </section>
    </div>
  );
}
