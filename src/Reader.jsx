import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ArrowLeft, ArrowRight, Bookmark, ChevronLeft, ChevronRight, Highlighter, LoaderCircle, FileWarning, ListTree, ScanLine, X } from 'lucide-react';
import { readPdfSelection } from './selection.js';
import { captureReaderViewport, restoreReaderViewport } from './reader-viewports.js';
import { groupGeometry, groupStart, PAGE_GAP, PAGE_LAYOUTS, readDisplayPreferences, saveDisplayPreferences } from './reader-layout.js';
import Contents from './Contents.jsx';
import Bookmarks from './Bookmarks.jsx';
import PdfPage from './PdfPage.jsx';
import { computeVisibleAnnotations } from '../shared/annotation-sync.mjs';
import './regions.css';
import './reader-layout.css';
GlobalWorkerOptions.workerSrc = workerUrl;

const FALLBACK_PAGE = { width: 612, height: 792 };
const endpointLayer = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest('.pdf-paper .textLayer');

export default function Reader({ readingSnapshotRef, regionPreviewRef, document, page, onPage, annotations, selection, onSelection, selectionLocked: externalSelectionLocked, find, focusedAnnotation, activeHighlightId, hoveredAnnotationId, onSelectHighlight, onHoverAnnotation, onReadingSync, sourceFocus, translationAnchor, onDismissSource, historyState, onHistory, focusTick, tocOpen, navigationTab: controlledNavTab, onNavigationTabChange, onToggleToc, onBookmarkStateChange, toolbarSlot, sidebarNavSlot, onOverlaySlot, sidebarVisible = true }) {
  const [displayOpen, setDisplayOpen] = useState(false);
  const displayButton = useRef(null);
  const [preferences, setPreferences] = useState(readDisplayPreferences);
  const { mode, count, zoom } = preferences;
  const [pdf, setPdf] = useState(null), [loadedId, setLoadedId] = useState(null), [error, setError] = useState('');
  const [viewport, setViewport] = useState({ width: 650, height: 650 });
  const [dimensions, setDimensions] = useState(() => new Map()), [fallback, setFallback] = useState(FALLBACK_PAGE);
  const [readyPages, setReadyPages] = useState(() => new Set());
  const [pageInput, setPageInput] = useState(String(page)), [regionMode, setRegionMode] = useState(false), [selectionError, setSelectionError] = useState('');
  const [visibleWindow, setVisibleWindow] = useState({ first: 0, last: 2 });
  const [internalNavTab, setInternalNavTab] = useState('contents');
  const navigationTab = controlledNavTab || internalNavTab;
  const setNavigationTab = useCallback(next => {
    setInternalNavTab(next);
    onNavigationTabChange?.(next);
  }, [onNavigationTabChange]);
  const [bookmarkState, setBookmarkState] = useState({ busy: false, dirty: false });
  const selectionLocked=externalSelectionLocked||bookmarkState.busy||bookmarkState.dirty;
  const scrollRef = useRef(null), readerRef = useRef(null), tocButtonRef = useRef(null), bookmarkButtonRef=useRef(null);
  const bookmarkChanged=useCallback(value=>{setBookmarkState(value);onBookmarkStateChange?.(value);},[onBookmarkStateChange]);
  const tiles = useRef(new Map()), groupsRef = useRef([]), scrollFrame = useRef(0), selectionFrame = useRef(0), dragging = useRef(false);
  const internalPage = useRef(null), pendingJump = useRef(null), jumpInFlight = useRef(null);
  const focusAnchor = useRef(null), lastFocusedNavigation = useRef(null);
  const historyViewports = useRef(new Map()), pendingViewport = useRef(null), previousHistoryIndex = useRef(historyState?.index);
  const positionKey = JSON.stringify([historyState?.index, document.id, page, sourceFocus?.captureId, focusedAnnotation, find]);
  const latest = useRef(null), chatFocusHandoff = useRef(false), selectionGesture = useRef(0), lastSyncKeyRef = useRef('');
  latest.current = { documentId: document.id, pdfSha256: document.pdfSha256, page, onPage, onSelection, selection, selectionLocked, regionMode, mode, count, pageCount: document.pageCount, positionKey, annotations, onReadingSync };
  const currentStart = groupStart(page, count), currentIndex = (currentStart - 1) / count;
  const groups = useMemo(() => Array.from({ length: Math.ceil(document.pageCount / count) }, (_, index) => groupGeometry({
    start: index * count + 1, pageCount: document.pageCount, count, zoom,
    width: viewport.width, height: viewport.height, dimensions, fallback,
  })), [document.pageCount, count, zoom, viewport, dimensions, fallback]);
  // A viewport is display-only, bounded to this window; durable page writes still
  // go through App's existing queue. Match both history slot and source identity.
  useLayoutEffect(() => {
    if (previousHistoryIndex.current !== historyState?.index) {
      const saved = historyViewports.current.get(positionKey);
      pendingViewport.current = saved ? { ...saved, key: positionKey, focusTick } : null;
      previousHistoryIndex.current = historyState?.index;
    } else if (pendingViewport.current && (pendingViewport.current.key !== positionKey || pendingViewport.current.focusTick !== focusTick)) {
      // A failed/slow tile must not suppress a later source jump or replacement.
      pendingViewport.current = null;
    }
  }, [historyState?.index, positionKey, focusTick]);
  const rememberViewport = useCallback(() => {
    const state = latest.current, root = scrollRef.current, tile = tiles.current.get(state.page);
    // Once positioning has finished, a real scroll must update its anchor even
    // while the next animation frame still holds the continuous-page guard.
    if (!root || !tile?.ready || tile.documentId !== state.documentId || pendingViewport.current || pendingJump.current || internalPage.current) return;
    const bounds = root.getBoundingClientRect(), rect = tile.paper.getBoundingClientRect();
    const saved = captureReaderViewport(bounds, rect, state.documentId, state.page);
    if (!saved) return;
    historyViewports.current.set(state.positionKey, saved);
    // Old branches and replaced scroll positions have no lasting storage.
    if (historyViewports.current.size > 100) historyViewports.current.delete(historyViewports.current.keys().next().value);
  }, []);
  const pdfLoaded = Boolean(pdf) && loadedId === document.id;
  const busy = !pdfLoaded || !readyPages.has(page);

  useEffect(() => {
    if (!regionPreviewRef || !pdfLoaded) return;
    const preview = async (documentId, pageNumber, rects) => {
      if (documentId !== document.id || !rects?.length) throw new Error('当前文献或选区已变化，请重新选择。');
      const left = Math.min(...rects.map(rect => rect.x));
      const top = Math.min(...rects.map(rect => rect.y));
      const width = Math.max(...rects.map(rect => rect.x + rect.width)) - left;
      const height = Math.max(...rects.map(rect => rect.y + rect.height)) - top;
      const source = await pdf.getPage(pageNumber);
      const original = source.getViewport({ scale: 1 });
      const scale = Math.min(2, 960 / Math.max(width * original.width, height * original.height));
      const viewport = source.getViewport({ scale });
      const canvas = window.document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(width * viewport.width));
      canvas.height = Math.max(1, Math.ceil(height * viewport.height));
      const canvasContext = canvas.getContext('2d');
      if (!canvasContext) throw new Error('无法生成区域原图。');
      await source.render({
        canvasContext,
        viewport,
        transform: [1, 0, 0, 1, -left * viewport.width, -top * viewport.height],
      }).promise;
      return canvas.toDataURL('image/png');
    };
    regionPreviewRef.current = preview;
    return () => {
      if (regionPreviewRef.current === preview) regionPreviewRef.current = null;
    };
  }, [regionPreviewRef, document.id, pdf, pdfLoaded]);

  useEffect(() => { saveDisplayPreferences(preferences); }, [preferences]);
  useEffect(()=>{setDisplayOpen(false);},[document.id]);
  useEffect(()=>{if(externalSelectionLocked)setDisplayOpen(false);},[externalSelectionLocked]);
  useEffect(()=>{if(!displayOpen)return;const dismiss=event=>{if(!event.target.closest('.reader-toolbar'))setDisplayOpen(false);};window.document.addEventListener('pointerdown',dismiss);return()=>window.document.removeEventListener('pointerdown',dismiss);},[displayOpen]);
  useEffect(() => { setPageInput(String(page)); }, [page]);
  useLayoutEffect(() => {
    const element = scrollRef.current;
    const measure = () => {
      const style = getComputedStyle(element);
      const width = Math.max(24, element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
      // Reserve the page footer; captions are included in groupGeometry.
      const height = Math.max(48, element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - 36);
      setViewport(value => Math.abs(value.width - width) < .5 && Math.abs(value.height - height) < .5 ? value : { width, height });
    };
    const observer = new ResizeObserver(measure); observer.observe(element); measure();
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let alive = true;
    setPdf(null); setLoadedId(null); setError(''); setReadyPages(new Set()); setDimensions(new Map()); setFallback(FALLBACK_PAGE); setRegionMode(false); setSelectionError('');
    tiles.current.clear(); groupsRef.current = []; internalPage.current = null;
    pendingJump.current = { page: latest.current.page, documentId: document.id };
    const task = getDocument({ url: `/api/documents/${document.id}/file`, cMapUrl: '/pdf-assets/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdf-assets/standard_fonts/', wasmUrl: '/pdf-assets/wasm/', isEvalSupported: false });
    task.promise.then(async value => {
      const first = await value.getPage(1);
      if (!alive) return;
      const base = first.getViewport({ scale: 1 });
      setFallback({ width: base.width, height: base.height }); setLoadedId(document.id); setPdf(value);
    }).catch(err => { if (alive) setError(`无法打开 PDF：${err.message}`); });
    return () => { alive = false; task.destroy().catch(() => {}); };
  }, [document.id, document.pdfSha256]);

  const registerTile = useCallback((number, record, previous) => {
    if (record) tiles.current.set(number, record);
    else if (tiles.current.get(number) === previous) tiles.current.delete(number);
  }, []);
  const markReady = useCallback((number, value) => {
    setReadyPages(previous => {
      const ready = value === true || value === 'error';
      if (previous.has(number) === ready) return previous;
      const next = new Set(previous); ready ? next.add(number) : next.delete(number); return next;
    });
  }, []);
  const rememberDimensions = useCallback((number, value) => {
    setDimensions(previous => {
      const old = previous.get(number);
      if (old?.width === value.width && old?.height === value.height) return previous;
      const next = new Map(previous); next.set(number, value); return next;
    });
  }, []);
  const clearSelection = useCallback(() => {
    if (latest.current.selectionLocked) return;
    window.getSelection()?.removeAllRanges(); latest.current.onSelection(null); setSelectionError('');
  }, []);
  const syncPage = useCallback((number, source) => {
    const state = latest.current;
    if (state.selectionLocked || number < 1 || number > state.pageCount || state.page === number) return;
    // Only skip the scroll for a page change emitted here. An unchanged scroll
    // sample must not leave a marker that suppresses a later history jump.
    internalPage.current = number;
    state.onPage(number, { source });
  }, []);
  const acceptSelection = useCallback(value => {
    const state = latest.current;
    if (state.selectionLocked || (value && value.documentId !== state.documentId)) return;
    if (value) { focusAnchor.current = null; pendingJump.current = null; jumpInFlight.current = null; syncPage(value.page, 'selection'); }
    const previous = state.selection;
    // Pointer/key release also samples when a preview action is clicked. Keep
    // the confirmed source identity if its text and page geometry did not change.
    if (value?.kind === 'text' && previous?.kind === 'text'
      && value.gesture === previous.gesture && value.documentId === previous.documentId && value.page === previous.page && value.quote === previous.quote
      && value.rects.length === previous.rects.length
      && value.rects.every((rect, index) => ['x', 'y', 'width', 'height'].every(key => Math.abs(rect[key] - previous.rects[index][key]) < 1e-8))) return;
    state.onSelection(value);
  }, [syncPage]);
  const activateTile = useCallback(number => {
    if (!latest.current.selectionLocked) { focusAnchor.current = null; pendingJump.current = null; jumpInFlight.current = null; syncPage(number, 'selection'); }
  }, [syncPage]);
  const getPdfSelection = useCallback(() => {
    const native = window.getSelection();
    if (!native?.rangeCount || native.isCollapsed) return { result: null, crossPage: false };
    let layer;
    for (let index = 0; index < native.rangeCount; index++) {
      const range = native.getRangeAt(index);
      const start = endpointLayer(range.startContainer), end = endpointLayer(range.endContainer);
      if (!start && !end) continue;
      // Separate pages must never become a partial-page quote.
      if (!start || start !== end || (layer && layer !== start)) return { result: null, crossPage: true };
      layer = start;
    }
    if (!layer) return { result: null, crossPage: false };
    const paper = layer.closest('.pdf-paper'), number = Number(paper.dataset.page), record = tiles.current.get(number);
    if (!record?.ready || record.documentId !== latest.current.documentId || record.text !== layer) return { result: null, crossPage: false };
    const quote = readPdfSelection(layer, paper, native);
    return { result: quote ? { documentId: latest.current.documentId, page: number, kind: 'text', gesture: selectionGesture.current, ...quote } : null, crossPage: false };
  }, []);
  useLayoutEffect(() => {
    if(!readingSnapshotRef)return;
    const capture=()=>{
      const state=latest.current,root=scrollRef.current;
      if(!root||!tiles.current.get(state.page)?.ready||tiles.current.get(state.page)?.documentId!==state.documentId)throw new Error('当前页面尚未完成渲染，请稍候核对。');
      const bounds=root.getBoundingClientRect(),visible=[];
      for(const [number,tile] of tiles.current){
        if(!tile.ready||tile.documentId!==state.documentId)continue;
        const rect=tile.paper.getBoundingClientRect(),left=Math.max(bounds.left,rect.left),top=Math.max(bounds.top,rect.top),right=Math.min(bounds.right,rect.right),bottom=Math.min(bounds.bottom,rect.bottom);
        if(right<=left||bottom<=top||rect.width<=0||rect.height<=0)continue;
        const round=value=>Math.round(value*10000)/10000;
        visible.push({page:number,rect:{x:round((left-rect.left)/rect.width),y:round((top-rect.top)/rect.height),width:round(round((right-rect.left)/rect.width)-round((left-rect.left)/rect.width)),height:round(round((bottom-rect.top)/rect.height)-round((top-rect.top)/rect.height))}});
      }
      const nativeSelection=getPdfSelection();
      if(nativeSelection.crossPage)throw new Error('当前选区跨页，请清除或重新选择同一页的文字。');
      const selected=nativeSelection.result||state.selection;
      return{documentId:state.documentId,pdfSha256:state.pdfSha256,capturedAt:Date.now(),page:state.page,visible:visible.sort((a,b)=>Math.abs(a.page-state.page)-Math.abs(b.page-state.page)).slice(0,3),selection:selected?.documentId===state.documentId?{documentId:selected.documentId,page:selected.page,kind:selected.kind,quote:selected.quote||''}:null};
    };
    readingSnapshotRef.current=capture;
    return()=>{if(readingSnapshotRef.current===capture)readingSnapshotRef.current=null;};
  },[readingSnapshotRef,getPdfSelection,document.id]);
  useEffect(() => {
    const owner = window.document;
    const capture = () => {
      selectionFrame.current = 0;
      if (latest.current.selectionLocked || latest.current.regionMode) return;
      const { result, crossPage } = getPdfSelection();
      setSelectionError(crossPage ? '请在同一页内选择文字。跨页选区不能保存为批注。' : '');
      // A clicked chat control may unmount itself before selectionchange fires.
      // Retain its focus ownership until the next explicit pointer/focus target.
      if(!result&&(chatFocusHandoff.current||owner.activeElement?.closest?.('.codex-chat, .codex-save-dialog'))&&!crossPage)return;
      acceptSelection(result);
    };
    const schedule = () => { cancelAnimationFrame(selectionFrame.current); selectionFrame.current = requestAnimationFrame(capture); };
    const down = event => {
      chatFocusHandoff.current=Boolean(event.target.closest?.('.codex-chat, .codex-save-dialog'));
      if (event.target.closest?.('.region-selection-layer') && scrollRef.current.contains(event.target)) { dragging.current = true; return; }
      const layer = endpointLayer(event.target);
      if (!layer || !scrollRef.current.contains(layer) || latest.current.regionMode) return;
      selectionGesture.current++;
      // Returning from a removed chat chip may leave a native PDF range selected.
      // A fresh plain pointer gesture must start a new range rather than consume
      // the drag by collapsing the old one. Shift gestures still extend it.
      const native=window.getSelection();
      if(event.button===0&&!event.shiftKey&&!latest.current.selectionLocked&&native?.rangeCount&&!native.isCollapsed&&endpointLayer(native.anchorNode)===layer)native.removeAllRanges();
      dragging.current = true; layer.classList.add('selecting');
    };
    const finish = () => {
      dragging.current = false;
      for (const tile of tiles.current.values()) tile.text.classList.remove('selecting');
      schedule();
    };
    const focus = event => {if(event.target!==owner.body)chatFocusHandoff.current=Boolean(event.target.closest?.('.codex-chat, .codex-save-dialog'));};
    owner.addEventListener('focusin',focus);
    owner.addEventListener('selectionchange', schedule); owner.addEventListener('pointerdown', down);
    // Dragging an already-selected range can end with dragend/pointercancel instead
    // of pointerup. Complete that gesture too, so reselecting a removed reference
    // is sampled after the gesture completes.
    owner.addEventListener('pointerup', finish); owner.addEventListener('pointercancel', finish); owner.addEventListener('dragend', finish); owner.addEventListener('keyup', finish); window.addEventListener('blur', finish);
    return () => {
      cancelAnimationFrame(selectionFrame.current);
      owner.removeEventListener('focusin',focus);
      owner.removeEventListener('selectionchange', schedule); owner.removeEventListener('pointerdown', down);
      owner.removeEventListener('pointerup', finish); owner.removeEventListener('pointercancel', finish); owner.removeEventListener('dragend', finish); owner.removeEventListener('keyup', finish); window.removeEventListener('blur', finish);
    };
  }, [getPdfSelection, acceptSelection]);
  const copySelection = event => {
    if (regionMode) return;
    const { result } = getPdfSelection();
    if (result && event.clipboardData) { event.clipboardData.setData('text/plain', result.quote); event.preventDefault(); }
  };
  // Region rectangles survive zoom/resize. Replaced text layers cannot retain
  // native character endpoints, so clear only an unlocked text draft.
  useEffect(() => {
    if (!latest.current.selectionLocked && latest.current.selection?.kind === 'text') clearSelection();
  }, [viewport.width, viewport.height, zoom, clearSelection]);

  const updateScrollWindow = useCallback(() => {
    const element = scrollRef.current, nodes = groupsRef.current;
    if (!element || latest.current.mode !== 'continuous' || !nodes.length) return;
    const indexAt = position => {
      let low = 0, high = nodes.length - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if ((nodes[middle]?.offsetTop || 0) <= position) low = middle; else high = middle - 1;
      }
      return low;
    };
    const first = indexAt(element.scrollTop + 1), last = indexAt(element.scrollTop + element.clientHeight - 1);
    const windowValue = { first: Math.max(0, first - 1), last: Math.min(nodes.length - 1, last + 1) };
    setVisibleWindow(value => value.first === windowValue.first && value.last === windowValue.last ? value : windowValue);
    const state = latest.current;
    if (state.selectionLocked || state.selection || dragging.current || jumpInFlight.current
      || (focusAnchor.current?.documentId === state.documentId && focusAnchor.current.page === state.page)) return;
    const bounds = element.getBoundingClientRect();
    const candidates = [...tiles.current.values()].filter(tile => {
      const rect = tile.paper.getBoundingClientRect();
      return rect.bottom > bounds.top + 2 && rect.top < bounds.bottom && rect.right > bounds.left && rect.left < bounds.right;
    }).map(tile => {
      const rect = tile.paper.getBoundingClientRect();
      return { page: tile.page, distance: Math.abs(rect.top - bounds.top - 24) };
    }).sort((a, b) => a.distance - b.distance || (a.page === state.page ? -1 : b.page === state.page ? 1 : a.page - b.page));
    if (candidates.length) syncPage(candidates[0].page, 'scroll');
  }, [syncPage]);
  const reportReadingSync = useCallback(() => {
    const state = latest.current, root = scrollRef.current;
    if (!state.onReadingSync || !root) return;
    const viewportBounds = root.getBoundingClientRect();
    const pageBounds = new Map();
    for (const [pageNumber, tile] of tiles.current) {
      if (!tile?.paper?.isConnected || tile.documentId !== state.documentId) continue;
      const rect = tile.paper.getBoundingClientRect();
      if (rect.height > 0) pageBounds.set(pageNumber, { top: rect.top, height: rect.height });
    }
    const next = computeVisibleAnnotations(state.annotations, pageBounds, viewportBounds, state.page);
    const key = `${state.documentId}|${next.primaryId || ''}|${next.visibleIds.join(',')}`;
    if (key === lastSyncKeyRef.current) return;
    lastSyncKeyRef.current = key;
    state.onReadingSync(next);
  }, []);
  // Capture the current document before a fast source response can replace it.
  // Continuous-page bookkeeping can wait for a frame; the reading anchor cannot.
  const onScroll = () => { rememberViewport(); scheduleScroll(); };
  const scheduleScroll = useCallback(() => {
    cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = requestAnimationFrame(() => { scrollFrame.current = 0; updateScrollWindow(); rememberViewport(); reportReadingSync(); });
  }, [updateScrollWindow, rememberViewport, reportReadingSync]);
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);
  useLayoutEffect(() => { if (pdf) scheduleScroll(); }, [pdf, groups, mode, page, readyPages, annotations, visibleWindow.first, visibleWindow.last, scheduleScroll]);

  const scrollToPage = useCallback(number => {
    const root = scrollRef.current, target = tiles.current.get(number)?.paper;
    const group = groupsRef.current[Math.floor((number - 1) / latest.current.count)];
    const element = target || group;
    if (!root || !element) return;
    const bounds = root.getBoundingClientRect(), rect = element.getBoundingClientRect();
    const style = getComputedStyle(root), topPadding = parseFloat(style.paddingTop), leftPadding = parseFloat(style.paddingLeft);
    const targetGroup = zoom === 'fit' || zoom === 'page' ? group || element : element;
    const targetRect = targetGroup.getBoundingClientRect();
    root.scrollTo({ top: root.scrollTop + targetRect.top - bounds.top - topPadding, left: Math.max(0, root.scrollLeft + rect.left - bounds.left - leftPadding), behavior: 'instant' });
    scheduleScroll();
  }, [zoom, scheduleScroll]);
  useLayoutEffect(() => {
    if (!pdf) return;
    if (internalPage.current === page) { internalPage.current = null; return; }
    pendingJump.current = { page, documentId: document.id }; jumpInFlight.current = page;
    setVisibleWindow({ first: Math.max(0, currentIndex - 1), last: Math.min(groups.length - 1, currentIndex + 1) });
    scrollToPage(page);
  }, [pdf, document.id, page, currentIndex, mode, count, scrollToPage]);
  useLayoutEffect(() => {
    const target = pendingJump.current;
    if (!target || target.documentId !== document.id || !pdf) return;
    scrollToPage(target.page);
    if (readyPages.has(target.page)) {
      pendingJump.current = null;
      requestAnimationFrame(() => { if (!pendingJump.current && jumpInFlight.current === target.page) { jumpInFlight.current = null; rememberViewport(); } });
    }
  }, [readyPages, pdf, document.id, groups, scrollToPage, rememberViewport]);
  useLayoutEffect(() => {
    if (!sourceFocus && !focusedAnnotation && !find) { focusAnchor.current = null; lastFocusedNavigation.current = null; return; }
    if (selectionLocked || !readyPages.has(page)) return;
    const identity = JSON.stringify([document.id,page,sourceFocus?.captureId,focusedAnnotation,find,focusTick,zoom,count,mode,viewport.width,viewport.height]);
    if (lastFocusedNavigation.current === identity) return;
    if (pendingViewport.current) { lastFocusedNavigation.current = identity; return; }
    const tile = tiles.current.get(page);
    let target;
    if (sourceFocus?.documentId === document.id && sourceFocus.page === page) target = tile?.paper.querySelector('[data-source-capture]');
    else if (focusedAnnotation) target = [...tile?.paper.querySelectorAll('[data-annotation]') || []].find(element => element.dataset.annotation === focusedAnnotation);
    else if (find) target = tile?.text.querySelector('.search-match');
    if (!target) return;
    lastFocusedNavigation.current = identity;
    focusAnchor.current = { documentId: document.id, page };
    target.scrollIntoView({ block: find ? 'nearest' : 'center', inline: 'nearest', behavior: 'instant' });
  }, [focusedAnnotation, sourceFocus, document.id, focusTick, find, readyPages, page, selectionLocked, zoom, count, mode, viewport.width, viewport.height]);

  useLayoutEffect(() => {
    const saved = pendingViewport.current, root = scrollRef.current, tile = tiles.current.get(page);
    if (!saved || saved.documentId !== document.id || saved.page !== page || !root || !tile?.ready || tile.documentId !== document.id || loadedId !== document.id || selectionLocked) return;
    const bounds = root.getBoundingClientRect(), rect = tile.paper.getBoundingClientRect();
    const position = restoreReaderViewport(bounds, rect, { top: root.scrollTop, left: root.scrollLeft }, saved);
    pendingViewport.current = null;
    if (!position) return;
    root.scrollTo({ ...position, behavior: 'instant' });
    focusAnchor.current = { documentId: document.id, page };
    scheduleScroll();
  }, [document.id, page, loadedId, readyPages, selectionLocked, groups, scheduleScroll, positionKey, focusTick]);

  const navigate = useCallback(next => {
    const state = latest.current;
    if (state.selectionLocked || next < 1 || next > state.pageCount) return;
    pendingViewport.current = null; focusAnchor.current = null; clearSelection(); pendingJump.current = { page: next, documentId: state.documentId }; jumpInFlight.current = next;
    state.onPage(next); scrollToPage(next);
    // Enter/blur on the already active page need no React page update, but must
    // still release the programmatic-scroll guard for later wheel navigation.
    if (state.page === next && tiles.current.get(next)?.ready) {
      pendingJump.current = null;
      requestAnimationFrame(() => { if (!pendingJump.current && jumpInFlight.current === next) jumpInFlight.current = null; });
    }
  }, [clearSelection, scrollToPage]);
  useEffect(() => {
    const handler = event => {
      const state = latest.current;
      if (state.mode !== 'paged' || state.selectionLocked || state.selection || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
      if (event.target.closest('input,textarea,select,button,[contenteditable="true"],.translation-card,.translation-history-window,.pdf-highlight-popover')) return;
      const direction = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
      if (!direction) return;
      const next = groupStart(state.page, state.count) + direction * state.count;
      if (next >= 1 && next <= state.pageCount) { event.preventDefault(); navigate(next); }
    };
    window.document.addEventListener('keydown', handler); return () => window.document.removeEventListener('keydown', handler);
  }, [navigate]);
  const gotoInput = (reposition = false) => {
    if (selectionLocked) { setPageInput(String(page)); return; }
    const next = Number(pageInput);
    if (Number.isInteger(next) && next >= 1 && next <= document.pageCount) {
      // Blur also occurs when a source jump disables the page field. Leaving an
      // unchanged field must not reset the reading offset or replace its history.
      if (next !== page || reposition) navigate(next);
      else setPageInput(String(page));
    } else setPageInput(String(page));
  };
  const changeDisplay = useCallback(patch => {
    if (latest.current.selectionLocked) return;
    setPreferences(value => {
      if (Object.entries(patch).every(([key, nextVal]) => value[key] === nextVal)) return value;
      if (patch.mode || patch.count) clearSelection(); else if (latest.current.selection?.kind !== 'region') clearSelection();
      pendingJump.current = { page: latest.current.page, documentId: latest.current.documentId };
      jumpInFlight.current = latest.current.page;
      return { ...value, ...patch };
    });
  }, [clearSelection]);
  const closeToc = () => { if (externalSelectionLocked||bookmarkState.busy) return; onToggleToc(false);(navigationTab==='bookmarks'?bookmarkButtonRef:tocButtonRef).current?.focus(); };
  const toggleNavigation = useCallback(tab => {
    if (externalSelectionLocked || bookmarkState.busy) return;
    const alreadyOpen = tocOpen && navigationTab === tab;
    setNavigationTab(tab);
    onToggleToc(!alreadyOpen);
  }, [externalSelectionLocked, bookmarkState.busy, tocOpen, navigationTab, onToggleToc]);
  const jumpFromToc = next => { navigate(next); if (readerRef.current.clientWidth <= 700) closeToc(); };
  // Choosing a mode is safe during tile relayout; capture layers still require ready tiles.
  const toggleRegion = useCallback(() => { if (pdfLoaded && !latest.current.selectionLocked) { clearSelection(); setRegionMode(value => !value); } }, [pdfLoaded, clearSelection]);
  useEffect(() => {
    const zoomSteps = ['0.8', '1', '1.25', '1.5', '2'];
    const handler = event => {
      const state = latest.current;
      if (state.selectionLocked || window.document.querySelector('[aria-modal="true"]')) return;
      const inEditable = Boolean(event.target.closest('input,textarea,select,[contenteditable="true"]'));
      if ((event.metaKey || event.ctrlKey) && !event.altKey) {
        if (event.key === '=' || event.key === '+') {
          event.preventDefault();
          const curIdx = zoomSteps.indexOf(String(zoom));
          changeDisplay({ zoom: zoomSteps[curIdx < 0 ? 2 : Math.min(zoomSteps.length - 1, curIdx + 1)] });
          return;
        }
        if (event.key === '-') {
          event.preventDefault();
          const curIdx = zoomSteps.indexOf(String(zoom));
          changeDisplay({ zoom: zoomSteps[curIdx < 0 ? 1 : Math.max(0, curIdx - 1)] });
          return;
        }
        if (event.key === '0' && !inEditable) {
          event.preventDefault();
          changeDisplay({ zoom: 'fit' });
          return;
        }
      }
      if (inEditable || event.target.closest('button,.translation-card,.translation-history-window,.pdf-highlight-popover') || event.metaKey || event.ctrlKey || event.altKey) return;
      if ((event.key === 'r' || event.key === 'R') && !event.shiftKey) {
        event.preventDefault();
        toggleRegion();
      } else if ((event.key === 'b' || event.key === 'B') && !event.shiftKey) {
        event.preventDefault();
        toggleNavigation('bookmarks');
      } else if (event.key === '[' && historyState?.back) {
        event.preventDefault();
        rememberViewport();
        onHistory(-1);
      } else if (event.key === ']' && historyState?.forward) {
        event.preventDefault();
        rememberViewport();
        onHistory(1);
      }
    };
    window.document.addEventListener('keydown', handler);
    return () => window.document.removeEventListener('keydown', handler);
  }, [zoom, changeDisplay, toggleRegion, toggleNavigation, historyState, rememberViewport, onHistory]);
  const pinnedIndex = selection?.documentId === document.id ? Math.floor((selection.page - 1) / count) : null;
  const mounted = mode === 'paged' ? [currentIndex] : groups.map((_, index) => index).filter(index => (index >= visibleWindow.first && index <= visibleWindow.last) || index === pinnedIndex || index === currentIndex);
  const mountedSet = new Set(mounted);
  const shownGroups = mode === 'paged' ? groups.slice(currentIndex, currentIndex + 1) : groups;
  const embedNavInSidebar = Boolean(sidebarVisible && sidebarNavSlot);
  const toolbarNode = <div className="reader-toolbar v2-inline-reader-toolbar">
      <div className="reader-navigation"><div className="reading-history" aria-label="阅读位置历史"><button className="icon-button" aria-label="返回上一阅读位置" title="返回上一阅读位置" disabled={!historyState?.back||selectionLocked} onClick={()=>{rememberViewport();onHistory(-1);}}><ArrowLeft size={15}/></button><button className="icon-button" aria-label="前进下一阅读位置" title="前进下一阅读位置" disabled={!historyState?.forward||selectionLocked} onClick={()=>{rememberViewport();onHistory(1);}}><ArrowRight size={15}/></button></div>{!embedNavInSidebar&&<><button ref={tocButtonRef} className={`contents-toggle ${tocOpen&&navigationTab==='contents' ? 'selected' : ''}`} aria-label={tocOpen&&navigationTab==='contents' ? '收起目录' : '展开目录'} aria-expanded={tocOpen&&navigationTab==='contents'} aria-controls="reader-navigation-panel" disabled={externalSelectionLocked||bookmarkState.busy} onClick={() => toggleNavigation('contents')}><ListTree size={15}/><span>目录</span></button><button ref={bookmarkButtonRef} className={`contents-toggle bookmarks-toggle ${tocOpen&&navigationTab==='bookmarks'?'selected':''}`} aria-label={tocOpen&&navigationTab==='bookmarks'?'收起书签':'展开书签'} aria-expanded={tocOpen&&navigationTab==='bookmarks'} aria-controls="reader-navigation-panel" disabled={externalSelectionLocked||bookmarkState.busy} onClick={()=>toggleNavigation('bookmarks')}><Bookmark size={14}/><span>书签</span></button></>}<div className="pager"><button className="icon-button" aria-label="上一页" disabled={currentStart <= 1 || busy || selectionLocked} onClick={() => navigate(Math.max(1, currentStart - count))}><ChevronLeft size={15}/></button><input aria-label="页码" type="number" min="1" max={document.pageCount} value={pageInput} disabled={selectionLocked} onChange={event => setPageInput(event.target.value)} onBlur={() => gotoInput()} onKeyDown={event => { if (event.key === 'Enter') gotoInput(true); }}/><span>/ {document.pageCount}</span><button className="icon-button" aria-label="下一页" disabled={currentStart + count > document.pageCount || busy || selectionLocked} onClick={() => navigate(currentStart + count)}><ChevronRight size={15}/></button></div></div>
      <div className="reader-tools"><button ref={displayButton} className="contents-toggle display-settings-toggle" aria-label="显示设置" aria-expanded={displayOpen} aria-controls="reader-display-settings" onKeyDown={event=>{if(event.key==='Escape'&&displayOpen){event.preventDefault();event.stopPropagation();setDisplayOpen(false);}}} onClick={()=>setDisplayOpen(value=>!value)}>显示设置</button><div id="reader-display-settings" className="reader-display-settings" hidden={!displayOpen} role="group" aria-label="阅读显示设置" onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();setDisplayOpen(false);displayButton.current?.focus();}}}><label>阅读方式<select aria-label="翻页方式" value={mode} disabled={selectionLocked} onChange={event => changeDisplay({ mode: event.target.value })}><option value="paged">左右翻页</option><option value="continuous">上下连续</option></select></label><label>每屏页数<select aria-label="页面布局" value={count} disabled={selectionLocked} onChange={event => { const next = Number(event.target.value); changeDisplay({ count: next, zoom: next > 1 ? 'page' : 'fit' }); }}>
        {PAGE_LAYOUTS.map(value => <option key={value} value={value}>{value} 页</option>)}
      </select></label><button className="text-button" aria-label="关闭显示设置" onClick={()=>{setDisplayOpen(false);displayButton.current?.focus();}}>完成</button></div><button className="region-toggle" aria-label="区域批注" title="区域批注 (R)" aria-pressed={regionMode} disabled={!pdfLoaded || selectionLocked} onClick={toggleRegion}><ScanLine size={15}/><span>区域</span></button><select aria-label="阅读缩放" value={zoom} disabled={selectionLocked} onChange={event => changeDisplay({ zoom: event.target.value })}><option value="fit">适合宽度</option><option value="page">适合整屏</option><option value="0.8">80%</option><option value="1">100%</option><option value="1.25">125%</option><option value="1.5">150%</option><option value="2">200%</option></select></div>
    </div>;
  const navPanelNode = <aside id="reader-navigation-panel" className={`contents-panel navigation-panel ${embedNavInSidebar ? 'v2-embedded-nav' : ''}`} aria-label="阅读导航" hidden={!tocOpen} onKeyDown={event=>{if(event.key==='Escape'){event.stopPropagation();closeToc();}}}>
        {!embedNavInSidebar&&<div className="navigation-tabs" role="tablist" aria-label="阅读导航类型"><button role="tab" aria-selected={navigationTab==='contents'} disabled={externalSelectionLocked||bookmarkState.busy} onClick={()=>setNavigationTab('contents')}>目录</button><button role="tab" aria-selected={navigationTab==='bookmarks'} disabled={externalSelectionLocked||bookmarkState.busy} onClick={()=>setNavigationTab('bookmarks')}>书签</button></div>}
        {tocOpen&&navigationTab==='contents'&&<Contents key={`contents:${document.id}:${document.pdfSha256}`} document={document} page={page} onJump={jumpFromToc} onClose={closeToc} embedded disabled={selectionLocked}/>}
        <Bookmarks key={`bookmarks:${document.id}`} document={document} page={page} active={tocOpen&&navigationTab==='bookmarks'} disabled={externalSelectionLocked} onJump={jumpFromToc} onClose={closeToc} onStateChange={bookmarkChanged}/>
      </aside>;
  return <section className={`reader reader-${mode} ${regionMode ? 'region-mode' : ''}`} aria-label="PDF 阅读器" tabIndex={-1} ref={readerRef}>
    {toolbarSlot ? createPortal(toolbarNode, toolbarSlot) : toolbarNode}
    {(sourceFocus||focusedAnnotation||find)&&<div className="source-return-status" role="status"><span>{sourceFocus?'已定位来源选区':focusedAnnotation?'已定位来源批注':'已定位搜索结果'} · PDF 第 {page} 页</span><div className="source-return-actions">{historyState?.back&&<button className="return-reading-button" disabled={selectionLocked} onClick={()=>{rememberViewport();onHistory(-1);}} title="返回跳转前的阅读位置"><ArrowLeft size={14}/>返回阅读</button>}<button className="icon-button small" aria-label="关闭来源定位" title="移除定位标记，留在本页" disabled={selectionLocked} onClick={onDismissSource}><X size={14}/></button></div></div>}
    <div className="reader-body">
      {embedNavInSidebar ? createPortal(navPanelNode, sidebarNavSlot) : navPanelNode}
      <div className="pdf-scroll" ref={scrollRef} onScroll={onScroll} onWheel={()=>{focusAnchor.current=null;}} onTouchStart={()=>{focusAnchor.current=null;}} onPointerDown={event=>{if(event.target===scrollRef.current)focusAnchor.current=null;}} onKeyDown={event=>{if(['PageDown','PageUp','Home','End','ArrowDown','ArrowUp'].includes(event.key))focusAnchor.current=null;}}>
        {busy && !error && <div className="reader-status" role="status"><LoaderCircle className="spin" size={17}/> 正在排版页面…</div>}
        {error && <div className="reader-error" role="alert"><FileWarning/><p>{error}</p><button onClick={() => window.location.reload()}>重新加载</button></div>}
        {pdf && loadedId === document.id && shownGroups.map(group => {
          const index = (group.start - 1) / count;
          return <div className={`pdf-group ${mountedSet.has(index) ? '' : 'pdf-group-unmounted'}`} key={group.start} data-group-start={group.start} ref={node => { groupsRef.current[index] = node; }} style={{ width: group.width, minHeight: group.height, gridTemplateColumns: group.columnWidths.map(value => `${value}px`).join(' '), gap: PAGE_GAP }}>
            {mountedSet.has(index) ? group.pages.map(geometry => <PdfPage key={`${document.id}:${geometry.page}`} pdf={pdf} documentId={document.id} geometry={geometry} layoutCount={count} captions={count > 1} annotations={annotations} focusedAnnotation={focusedAnnotation} activeHighlightId={activeHighlightId} hoveredAnnotationId={hoveredAnnotationId} sourceFocus={sourceFocus} translationAnchor={translationAnchor} find={find} regionMode={regionMode} selection={selection} selectionLocked={selectionLocked} onSelection={acceptSelection} onSelectHighlight={onSelectHighlight} onHoverAnnotation={onHoverAnnotation} onRegister={registerTile} onReady={markReady} onDimensions={rememberDimensions} onActivate={activateTile} onCopy={copySelection}/>) : <div className="pdf-group-placeholder" aria-label={`第 ${group.start} 至 ${group.pages.at(-1).page} 页`} style={{ gridColumn: '1 / -1', height: group.height }}>第 {group.start}{group.pages.length > 1 ? `–${group.pages.at(-1).page}` : ''} 页</div>}
          </div>;
        })}
        {selectionError && <p className="pdf-selection-error" role="status">{selectionError}</p>}
        {!document.textAvailable && <p className="scan-notice">这份 PDF 没有可提取的文字。点击“区域批注”，拖动框选图片、公式或文字区域并添加评论；仍可写笔记。区域批注不会识别图片中的文字。</p>}
        <div className="page-footer">{document.filename} <span>·</span> {page} / {document.pageCount}</div>
      </div>
      {onOverlaySlot && <div className="reader-overlay-slot" ref={onOverlaySlot}/>}
    </div>
  </section>;
}
