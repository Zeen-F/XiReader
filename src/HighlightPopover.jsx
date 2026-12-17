import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Pencil, Trash2 } from 'lucide-react';
import { HIGHLIGHT_COLORS, isPureHighlight } from '../shared/highlight-colors.mjs';
import { selectionAnchorBox } from './translation-popover-position.mjs';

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
  onCopyCitation,
  onDelete,
  onClose,
}) {
  const ref = useRef(null);
  const [position, setPosition] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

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
    const width = box?.width > 0 ? box.width : 340;
    const height = box?.height > 0 ? box.height : 42;

    const preferAbove = anchor.top - GAP - height >= safeTop;
    const rawTop = preferAbove ? anchor.top - GAP - height : anchor.bottom + GAP;
    const top = Math.round(clamp(rawTop, safeTop, Math.max(safeTop, safeBottom - height)));

    const horizMin = container ? Math.max(MARGIN, container.left + 8) : MARGIN;
    const horizMax = container
      ? Math.min(vw - MARGIN - width, container.right - width - 8)
      : vw - MARGIN - width;
    const left = Math.round(clamp(
      anchor.left + (anchor.width - width) / 2,
      Math.min(horizMin, Math.max(MARGIN, vw - MARGIN - width)),
      Math.max(MARGIN, horizMax),
    ));

    setPosition({ left, top, placement: preferAbove ? 'above' : 'below' });
  }, [annotation]);

  useLayoutEffect(() => {
    if (!annotation) { setPosition(null); return; }
    computePosition();
  }, [annotation, confirmDelete, computePosition]);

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
      // Clicking inside .pdf-paper is handled by PdfPage click hit-testing (to switch or toggle cleanly).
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

  const pure = isPureHighlight(annotation);

  return createPortal(
    <div
      ref={ref}
      role="toolbar"
      aria-label="高亮快捷操作"
      className="pdf-highlight-popover"
      data-placement={position?.placement || 'above'}
      style={position
        ? { left: `${position.left}px`, top: `${position.top}px`, visibility: 'visible' }
        : { left: '-9999px', top: '-9999px', visibility: 'hidden' }}
      onPointerDown={event => event.stopPropagation()}
    >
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
          <span className="highlight-popover-divider" aria-hidden="true" />
          <button
            type="button"
            className="highlight-popover-btn"
            disabled={busy}
            onClick={() => onAnnotate(annotation)}
          >
            <Pencil size={13} /> {pure ? '写批注' : '编辑批注'}
          </button>
          {pure && annotation.kind === 'text' && onCopyCitation && (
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
            title={pure ? '移除这条高亮' : '删除这条批注'}
            onClick={() => {
              if (pure) void onDelete(annotation);
              else setConfirmDelete(true);
            }}
          >
            <Trash2 size={13} /> {pure ? '取消高亮' : '删除'}
          </button>
        </>
      )}
    </div>,
    window.document.body,
  );
}
