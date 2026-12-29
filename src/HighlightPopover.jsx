import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, PanelRightOpen, Pencil, Trash2, X } from 'lucide-react';
import { HIGHLIGHT_COLORS, isPureHighlight } from '../shared/highlight-colors.mjs';
import { annotationDisplayText } from '../shared/annotation-sync.mjs';
import { selectionAnchorBox } from './translation-popover-position.mjs';
import CodexMarkdown from './codex-markdown.jsx';

const GAP = 8;
const MARGIN = 12;

function clamp(value, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

export default function HighlightPopover({
  annotation,
  busy = false,
  onChangeColor,
  onAnnotate,
  onRevealInSidebar,
  onCopyCitation,
  onDelete,
  onClose,
}) {
  const ref = useRef(null);
  const [position, setPosition] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const pure = isPureHighlight(annotation);

  useEffect(() => {
    setConfirmDelete(false);
  }, [annotation?.id]);

  const computePosition = useCallback(() => {
    if (!annotation) { setPosition(null); return; }
    const paper = window.document.querySelector(`.reader .pdf-paper[data-page="${annotation.page}"]`);
    if (!paper) { setPosition(null); return; }
    const anchor = selectionAnchorBox(paper.getBoundingClientRect(), annotation.rects);
    if (!anchor) { setPosition(null); return; }
    const scroller = window.document.querySelector('.reader .pdf-scroll');
    const container = scroller?.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const safeTop = container ? Math.max(MARGIN, container.top + 6) : MARGIN;
    const safeBottom = container ? Math.min(vh - MARGIN, container.bottom - 6) : vh - MARGIN;

    // Hide cleanly when the anchor has scrolled completely out of the reader viewport.
    if (anchor.bottom < safeTop - 4 || anchor.top > safeBottom + 4) {
      setPosition(null);
      return;
    }

    const box = ref.current?.getBoundingClientRect();
    const width = box?.width > 0 ? box.width : (pure ? 340 : Math.min(440, vw - MARGIN * 2));
    const height = box?.height > 0 ? box.height : (pure ? 42 : 200);

    const spaceAbove = anchor.top - GAP - safeTop;
    const spaceBelow = safeBottom - (anchor.bottom + GAP);

    let placement;
    let rawTop;
    let maxBodyHeight;
    if (pure) {
      placement = spaceAbove >= height ? 'above' : 'below';
      rawTop = placement === 'above' ? anchor.top - GAP - height : anchor.bottom + GAP;
    } else if (spaceBelow >= height || (spaceBelow >= 140 && spaceBelow >= spaceAbove)) {
      placement = 'below';
      rawTop = anchor.bottom + GAP;
      maxBodyHeight = Math.round(clamp(spaceBelow - 56, 110, Math.min(340, vh * 0.46)));
    } else if (spaceAbove >= 140) {
      placement = 'above';
      maxBodyHeight = Math.round(clamp(spaceAbove - 56, 110, Math.min(340, vh * 0.46)));
      const clampedHeight = Math.min(height, maxBodyHeight + 56);
      rawTop = anchor.top - GAP - clampedHeight;
    } else {
      placement = 'below';
      maxBodyHeight = Math.round(clamp(safeBottom - safeTop - 68, 100, 280));
      rawTop = safeBottom - Math.min(height, maxBodyHeight + 56);
    }

    const top = Math.round(clamp(rawTop, safeTop, Math.max(safeTop, safeBottom - Math.min(height, safeBottom - safeTop))));

    const horizMin = container ? Math.max(MARGIN, container.left + 8) : MARGIN;
    const horizMax = container
      ? Math.min(vw - MARGIN - width, container.right - width - 8)
      : vw - MARGIN - width;
    const targetLeft = pure ? anchor.left + (anchor.width - width) / 2 : anchor.left;
    const left = Math.round(clamp(
      targetLeft,
      Math.min(horizMin, Math.max(MARGIN, vw - MARGIN - width)),
      Math.max(MARGIN, horizMax),
    ));

    setPosition({ left, top, placement, maxBodyHeight });
  }, [annotation, pure]);

  useLayoutEffect(() => {
    if (!annotation) { setPosition(null); return; }
    computePosition();
  }, [annotation, confirmDelete, annotation?.comment, annotation?.color, computePosition]);

  useEffect(() => {
    if (!annotation) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { frame = 0; computePosition(); });
    };
    const scroller = window.document.querySelector('.reader .pdf-scroll');
    scroller?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', computePosition);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    if (observer && ref.current) observer.observe(ref.current);
    if (observer && scroller) observer.observe(scroller);
    return () => {
      cancelAnimationFrame(frame);
      scroller?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', computePosition);
      observer?.disconnect();
    };
  }, [annotation, computePosition]);

  useEffect(() => {
    if (!annotation) return;
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = event => {
      if (ref.current?.contains(event.target)) return;
      // Clicking inside .pdf-paper (or its inline badges) is handled by PdfPage click hit-testing.
      if (event.target.closest?.('.pdf-paper')) return;
      onClose();
    };
    window.document.addEventListener('keydown', onKeyDown, true);
    window.document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.document.removeEventListener('keydown', onKeyDown, true);
      window.document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [annotation, onClose]);

  if (!annotation) return null;

  const displayText = annotationDisplayText(annotation.comment);

  const colorButtons = (
    <div className="highlight-popover-colors" role="group" aria-label="修改高亮颜色">
      {HIGHLIGHT_COLORS.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          className={`v2-hl-dot ${id}`}
          aria-label={`高亮颜色：${label}`}
          title={`切换为${label}高亮`}
          aria-pressed={annotation.color === id}
          disabled={busy}
          onClick={() => void onChangeColor(annotation, id)}
        >{annotation.color === id && <Check size={11} />}</button>
      ))}
    </div>
  );

  return createPortal(
    <div
      ref={ref}
      role="toolbar"
      aria-label="高亮快捷操作"
      className={`pdf-highlight-popover ${pure ? 'is-compact-pill' : `is-rich-preview border-${annotation.color}`}`}
      data-placement={position?.placement || 'above'}
      style={position
        ? { left: `${position.left}px`, top: `${position.top}px`, visibility: 'visible' }
        : { left: '-9999px', top: '-9999px', visibility: 'hidden' }}
      onPointerDown={event => event.stopPropagation()}
    >
      {pure ? (
        <>
          {colorButtons}
          <span className="highlight-popover-divider" aria-hidden="true" />
          <button
            type="button"
            className="highlight-popover-btn"
            disabled={busy}
            onClick={() => onAnnotate(annotation)}
          >
            <Pencil size={13} /> 写批注
          </button>
          {annotation.kind === 'text' && onCopyCitation && (
            <button
              type="button"
              className="highlight-popover-btn icon-only"
              aria-label="复制高亮引文"
              title="复制带页码引文"
              disabled={busy}
              onClick={() => { void onCopyCitation(annotation); onClose(); }}
            >
              <Copy size={13} />
            </button>
          )}
          <button
            type="button"
            className="highlight-popover-btn danger"
            disabled={busy}
            title="移除这条高亮"
            onClick={() => void onDelete(annotation)}
          >
            <Trash2 size={13} /> 取消高亮
          </button>
        </>
      ) : (
        <>
          <div className="highlight-popover-header">
            {confirmDelete ? (
              <div className="highlight-popover-confirm">
                <span>含批注，确认删除？</span>
                <button
                  type="button"
                  className="highlight-popover-btn danger"
                  disabled={busy}
                  onClick={() => void onDelete(annotation)}
                >确认删除</button>
                <button
                  type="button"
                  className="highlight-popover-btn"
                  disabled={busy}
                  onClick={() => setConfirmDelete(false)}
                >取消</button>
              </div>
            ) : (
              <>
                {colorButtons}
                <div className="highlight-popover-actions">
                  {onRevealInSidebar && (
                    <button
                      type="button"
                      className="highlight-popover-btn icon-only"
                      aria-label="在侧栏定位批注"
                      title="在右侧批注栏中定位"
                      disabled={busy}
                      onClick={() => onRevealInSidebar(annotation)}
                    >
                      <PanelRightOpen size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="highlight-popover-btn"
                    disabled={busy}
                    onClick={() => onAnnotate(annotation)}
                  >
                    <Pencil size={13} /> 编辑批注
                  </button>
                  <button
                    type="button"
                    className="highlight-popover-btn icon-only danger"
                    aria-label="删除批注"
                    title="删除这条批注"
                    disabled={busy}
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 size={13} />
                  </button>
                  <button
                    type="button"
                    className="highlight-popover-btn icon-only"
                    aria-label="关闭批注预览"
                    title="关闭（Esc）"
                    onClick={onClose}
                  >
                    <X size={13} />
                  </button>
                </div>
              </>
            )}
          </div>
          <div
            className="highlight-popover-body annotation-comment-rich"
            aria-label="贴文批注预览"
            style={position?.maxBodyHeight ? { maxHeight: `${position.maxBodyHeight}px` } : undefined}
          >
            {displayText ? (
              <CodexMarkdown text={displayText} />
            ) : (
              <p className="annotation-comment-empty">区域批注，暂无文字说明 · 点击「编辑批注」补充内容。</p>
            )}
          </div>
        </>
      )}
    </div>,
    window.document.body,
  );
}
