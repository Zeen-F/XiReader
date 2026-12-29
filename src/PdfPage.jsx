import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { TextLayer } from 'pdfjs-dist';
import { FileWarning, MessageSquareText } from 'lucide-react';
import { prepareTextLayer } from './selection.js';
import { rasterRatio } from './reader-layout.js';
import RegionSelection from './RegionSelection.jsx';
import { hitTestPageHighlight } from '../shared/highlight-colors.mjs';
import { annotationBadgeSnippet, layoutPageNoteBadges } from '../shared/annotation-sync.mjs';

function markMatches(container, query) {
  const spans = [...container.querySelectorAll('span')].filter(span => !span.children.length);
  spans.forEach(span => span.classList.remove('search-match'));
  const needle = query.trim().toLocaleLowerCase().replace(/\s+/g, '');
  if (!needle) return;
  let text = '';
  const offsets = spans.map(span => {
    const start = text.length;
    text += span.textContent.toLocaleLowerCase().replace(/\s+/g, '');
    return { span, start, end: text.length };
  });
  let at = text.indexOf(needle);
  while (at !== -1) {
    for (const item of offsets) if (item.end > at && item.start < at + needle.length) item.span.classList.add('search-match');
    at = text.indexOf(needle, at + needle.length);
  }
}

/** A tile owns only its page's rendering tasks and geometry. */
export default function PdfPage({ pdf, documentId, geometry, layoutCount, captions, annotations, focusedAnnotation, activeHighlightId, hoveredAnnotationId, sourceFocus, translationAnchor, find, regionMode, selection, selectionLocked, onSelection, onSelectHighlight, onHoverAnnotation, onRegister, onReady, onDimensions, onActivate, onCopy }) {
  const { page, scale, width, height } = geometry;
  const [ready, setReady] = useState(false), [error, setError] = useState('');
  const [hoveredHighlightId, setHoveredHighlightId] = useState(null);
  const paperRef = useRef(null), canvasRef = useRef(null), textRef = useRef(null);
  const pointerDownRef = useRef(null);
  const callbacks = useRef({ onRegister, onReady, onDimensions });
  callbacks.current = { onRegister, onReady, onDimensions };
  const pageAnnotations = annotations.filter(annotation => annotation.page === page);
  const noteBadges = ready && !regionMode ? layoutPageNoteBadges(pageAnnotations, width, height) : [];
  useEffect(() => {
    const record = { page, documentId, paper: paperRef.current, text: textRef.current, canvas: canvasRef.current, ready: false };
    callbacks.current.onRegister(page, record);
    let cancelled = false, renderTask, textLayer, pageProxy;
    setReady(false); setError(''); callbacks.current.onReady(page, false);
    (async () => {
      const source = await pdf.getPage(page);
      if (cancelled) return;
      pageProxy = source;
      const base = source.getViewport({ scale: 1 });
      callbacks.current.onDimensions(page, { width: base.width, height: base.height });
      const viewport = source.getViewport({ scale });
      const paper = paperRef.current;
      paper.style.width = `${viewport.width}px`; paper.style.height = `${viewport.height}px`;
      paper.style.setProperty('--user-unit', String(viewport.userUnit || 1));
      const textScale = scale * (viewport.userUnit || 1);
      paper.style.setProperty('--total-scale-factor', String(textScale));
      paper.style.setProperty('--scale-round-x', '1px'); paper.style.setProperty('--scale-round-y', '1px');
      const canvas = window.document.createElement('canvas');
      const ratio = rasterRatio(viewport.width, viewport.height, window.devicePixelRatio || 1, layoutCount);
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
      canvas.style.width = `${viewport.width}px`; canvas.style.height = `${viewport.height}px`;
      canvas.setAttribute('aria-label', `PDF 第 ${page} 页`);
      canvasRef.current.replaceChildren(canvas); textRef.current.replaceChildren();
      renderTask = source.render({ canvasContext: canvas.getContext('2d'), viewport, transform: ratio === 1 ? null : [ratio, 0, 0, ratio, 0, 0] });
      await renderTask.promise;
      if (cancelled) return;
      const content = await source.getTextContent();
      if (cancelled) return;
      textLayer = new TextLayer({ textContentSource: content, container: textRef.current, viewport });
      await textLayer.render();
      if (cancelled) return;
      prepareTextLayer(textRef.current, {
        rotation: viewport.rotation, paperBounds: paper.getBoundingClientRect(),
        textItems: content.items, scale: textScale,
      });
      const end = window.document.createElement('div'); end.className = 'endOfContent'; textRef.current.append(end);
      record.ready = true;
      setReady(true); callbacks.current.onReady(page, true);
    })().catch(err => {
      if (!cancelled && err.name !== 'RenderingCancelledException') {
        setError(`第 ${page} 页加载失败：${err.message}`);
        callbacks.current.onReady(page, 'error');
      }
    });
    return () => {
      cancelled = true; record.ready = false;
      renderTask?.cancel(); textLayer?.cancel();
      if (renderTask) renderTask.promise.catch(() => {}).finally(() => pageProxy?.cleanup());
      else pageProxy?.cleanup();
      callbacks.current.onRegister(page, null, record);
      callbacks.current.onReady(page, false);
      // Release the bitmap immediately when a continuous-reading tile unloads.
      for (const canvas of record.canvas.querySelectorAll('canvas')) { canvas.width = 0; canvas.height = 0; }
    };
  }, [pdf, documentId, page, scale, layoutCount]);
  useLayoutEffect(() => { if (ready) markMatches(textRef.current, find || ''); }, [ready, find]);
  useEffect(() => {
    if (hoveredHighlightId && !pageAnnotations.some(a => a.id === hoveredHighlightId)) setHoveredHighlightId(null);
  }, [hoveredHighlightId, pageAnnotations]);

  const hitTestEvent = event => {
    if (!ready || regionMode || selectionLocked || !pageAnnotations.length || !paperRef.current) return null;
    const bounds = paperRef.current.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return null;
    const nx = (event.clientX - bounds.left) / bounds.width;
    const ny = (event.clientY - bounds.top) / bounds.height;
    return hitTestPageHighlight(pageAnnotations, nx, ny, 3 / bounds.width, 3 / bounds.height);
  };

  const handlePointerDown = event => {
    onActivate(page);
    if (event.target.closest?.('.pdf-note-badge')) {
      pointerDownRef.current = null;
      return;
    }
    if (event.button === 0 && !regionMode && !selectionLocked && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      pointerDownRef.current = { x: event.clientX, y: event.clientY };
    } else {
      pointerDownRef.current = null;
    }
  };

  const handlePointerMove = event => {
    if (!ready || regionMode || selectionLocked || !pageAnnotations.length || event.buttons) {
      if (hoveredHighlightId) { setHoveredHighlightId(null); onHoverAnnotation?.(null); }
      return;
    }
    if (event.target.closest?.('.pdf-note-badge')) return;
    const matched = hitTestEvent(event);
    const nextId = matched?.id || null;
    if (nextId !== hoveredHighlightId) {
      setHoveredHighlightId(nextId);
      onHoverAnnotation?.(nextId);
    }
  };

  const handlePointerUp = event => {
    const down = pointerDownRef.current;
    pointerDownRef.current = null;
    if (!down || !onSelectHighlight || regionMode || selectionLocked || event.button !== 0) return;
    if (Math.hypot(event.clientX - down.x, event.clientY - down.y) >= 5) return;
    const native = window.getSelection();
    if (native && !native.isCollapsed && native.toString().trim()) return;
    const matched = hitTestEvent(event);
    onSelectHighlight(matched || null);
  };

  return <div className="pdf-tile" style={{ width }}>
    <div
      className={`pdf-paper ${ready ? '' : 'is-loading'} ${hoveredHighlightId ? 'has-hovered-highlight' : ''}`}
      style={{ width, height }}
      ref={paperRef}
      data-page={page}
      onPointerDownCapture={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerLeave={() => { if (hoveredHighlightId) { setHoveredHighlightId(null); onHoverAnnotation?.(null); } }}
      onPointerUp={handlePointerUp}
    >
      <div ref={canvasRef}/>
      <div className="textLayer" ref={textRef} tabIndex={0} aria-label="PDF 本页文字" onCopy={onCopy}/>
      {error && <div className="pdf-tile-error" role="alert"><FileWarning size={16}/>{error}</div>}
      {ready && <div className="highlight-layer" aria-hidden="true">{pageAnnotations.flatMap(annotation => annotation.rects.map((rect, index) => <span key={`${annotation.id}-${index}`} className={`highlight-rect ${annotation.color} ${annotation.kind === 'region' ? 'region-annotation' : ''} ${focusedAnnotation === annotation.id ? 'focused' : ''} ${hoveredHighlightId === annotation.id || hoveredAnnotationId === annotation.id ? 'is-hovered' : ''} ${hoveredAnnotationId === annotation.id ? 'is-linked-hover' : ''} ${activeHighlightId === annotation.id ? 'is-active-popover' : ''}`} data-annotation={annotation.id} style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` }}/>))}</div>}
      {ready && !regionMode && noteBadges.length > 0 && (
        <div className="annotation-badge-layer">
          {noteBadges.map(({ annotation, x, y }) => {
            const active = activeHighlightId === annotation.id;
            const linked = hoveredAnnotationId === annotation.id || hoveredHighlightId === annotation.id;
            const snippet = annotationBadgeSnippet(annotation);
            return (
              <button
                key={annotation.id}
                type="button"
                className={`pdf-note-badge ${annotation.color} ${annotation.kind === 'region' ? 'is-region' : ''} ${active ? 'is-active' : ''} ${linked ? 'is-linked' : ''}`}
                data-note-badge={annotation.id}
                aria-label={`查看第 ${page} 页批注：${annotationBadgeSnippet(annotation, 32)}`}
                aria-expanded={active}
                title={snippet}
                style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
                onPointerDown={event => { event.stopPropagation(); pointerDownRef.current = null; }}
                onPointerEnter={() => onHoverAnnotation?.(annotation.id)}
                onPointerLeave={() => onHoverAnnotation?.(null)}
                onClick={event => {
                  event.stopPropagation();
                  if (!selectionLocked) onSelectHighlight?.(annotation);
                }}
              >
                <MessageSquareText size={11} strokeWidth={2.2} />
              </button>
            );
          })}
        </div>
      )}
      {ready && sourceFocus?.documentId === documentId && sourceFocus.page === page && <div className="source-focus-layer" aria-label={`来源选区，PDF 第 ${page} 页`}>{sourceFocus.rects.map((rect,index)=><span key={`${sourceFocus.captureId}-${index}`} className="source-focus-rect" data-source-capture={sourceFocus.captureId} style={{left:`${rect.x*100}%`,top:`${rect.y*100}%`,width:`${rect.width*100}%`,height:`${rect.height*100}%`}}/>)}</div>}
      {ready && translationAnchor?.documentId === documentId && translationAnchor.page === page && translationAnchor.rects?.length > 0 && <div className="translation-anchor-layer" aria-hidden="true">{translationAnchor.rects.map((rect, index) => <span key={`trans-${index}`} className="translation-anchor-rect" style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` }}/>)}</div>}
      {ready && regionMode && <RegionSelection enabled={!selectionLocked} documentId={documentId} page={page} canvasRef={canvasRef} selection={selection} onSelection={onSelection}/>}
    </div>
    {captions && <div className="pdf-tile-caption">第 {page} 页</div>}
  </div>;
}
