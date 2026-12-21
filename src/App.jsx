import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight, ArrowUpRight, Check, Download, Highlighter, History, Languages,
  Library, LoaderCircle, LockKeyhole, MessageSquare, PanelLeftClose, PanelLeftOpen,
  PanelRightClose, PanelRightOpen, Pencil, Search, Upload, X,
} from 'lucide-react';
import { completedAnswer } from '../shared/answer-export.mjs';
import { cliEngineMeta } from '../shared/cli-engines.mjs';
import { codexMessageSource } from '../shared/codex-message-source.mjs';
import { DOCUMENT_DRAG_TYPE } from '../shared/library.mjs';
import { createReadingHistory, sourceLinkSearch, validSourceRects } from '../shared/source-navigation.mjs';
import AnnotationModal from './AnnotationModal.jsx';
import AnnotationsTabPanel from './AnnotationsTabPanel.jsx';
import { api } from './api.js';
import { readDeepLink, useCodexContext } from './codex-context.js';
import CodexChat from './CodexChat.jsx';
import CommandPalette from './CommandPalette.jsx';
import HighlightPopover from './HighlightPopover.jsx';
import { useAnnotationsController } from './hooks/useAnnotationsController.js';
import { useVaultActions, useVaultState } from './hooks/useVaultLibrary.js';
import KnowledgeExport from './KnowledgeExport';
import LibraryPanel from './Library.jsx';
import { answerForNote } from './note-sections.mjs';
import Notes from './Notes.jsx';
import Reader from './Reader.jsx';
import { createReadingPositionQueue, installReadingPositionLifecycle } from './reading-position.js';
import { workspacePanels } from './reading-workspace-state.mjs';
import { useReadingPaneResize, useWorkspaceWidth } from './ReadingPaneResize.jsx';
import SelectionBar from './SelectionBar.jsx';
import Translation from './Translation.jsx';
import VaultPdfPicker from './VaultPdfPicker.jsx';
import VaultSettings from './VaultSettings.jsx';
import './codex.css';

const sourceNames = { text: '正文', title: '标题', notes: '笔记', annotation: '批注' };

function MarkedText({ text, query }) {
  const index = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (index < 0 || !query) return text;
  return <>{text.slice(0, index)}<mark>{text.slice(index, index + query.length)}</mark>{text.slice(index + query.length)}</>;
}

export default function App() {
  const viewportWidth = useWorkspaceWidth();
  const shelf = useReadingPaneResize({ name: 'library', min: 200, max: 360, fallback: 244 });
  const notebook = useReadingPaneResize({ name: 'notes', side: 'right', min: 280, max: 440, fallback: 348 });

  const [activeAuxiliary, setActiveAuxiliary] = useState('notes');
  const [chatAnnotation, setChatAnnotation] = useState(null);
  const [chatTarget, setChatTarget] = useState(null);
  const readingSnapshotRef = useRef(null);
  const regionPreviewRef = useRef(null);
  const chatStateRef = useRef({});
  const chatStateChanged = useCallback(state => { chatStateRef.current = state; }, []);
  const assertDiscussionSafe = () => {
    if (chatStateRef.current.busy || (chatStateRef.current.dirty && chatStateRef.current.storageError)) {
      throw new Error('Codex 输入正在发送或无法暂存，请先核对后再切换。');
    }
  };

  const [documents, setDocuments] = useState([]);
  const [current, setCurrent] = useState(null);
  const [page, setPage] = useState(1);
  const [tab, setTab] = useState('notes');
  const [showNotes, setShowNotes] = useState(true);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [find, setFind] = useState('');
  const [tocOpen, setTocOpen] = useState(false);
  const [navigationTab, setNavigationTab] = useState('contents');
  const [toolbarSlot, setToolbarSlot] = useState(null);
  const [sidebarNavSlot, setSidebarNavSlot] = useState(null);
  const [readerOverlaySlot, setReaderOverlaySlot] = useState(null);
  const [readingFocus, setReadingFocus] = useState(false);
  const [translationResultOpen, setTranslationResultOpen] = useState(false);
  const [translationAnchor, setTranslationAnchor] = useState(null);
  const [translationHistoryState, setTranslationHistoryState] = useState({ open: false, count: 0 });
  const [translationSettingsOpen, setTranslationSettingsOpen] = useState(false);
  const [notesState, setNotesState] = useState({ documentId: null, dirty: false });
  const [bookmarkState, setBookmarkState] = useState({ documentId: null, busy: false, dirty: false });
  const bookmarkStateRef = useRef(bookmarkState);
  const assertBookmarksSaved = () => {
    if (bookmarkStateRef.current.busy) throw new Error('书签正在保存，请完成后再切换或关闭。');
    if (bookmarkStateRef.current.dirty) throw new Error('仍有未保存或未确认的书签更改，请保存、读取确认或明确取消重命名后再切换。');
  };
  const [showLibrary, setShowLibrary] = useState(() => {
    try { return localStorage.getItem('paperdesk-library-collapsed') !== 'true'; } catch { return true; }
  });
  const librarySearchPending = useRef(false);
  const [selectionActionsHidden, setSelectionActionsHidden] = useState(false);
  // Hand the selection to chat without clearing its PDF anchor. Keep the floating
  // reading toolbar tucked away until the user returns to the reader.
  const routeSelectionActions = event => {
    if (event.target.closest?.('.codex-chat, .codex-save-dialog')) setSelectionActionsHidden(true);
    else if (event.target.closest?.('.reader')) setSelectionActionsHidden(false);
  };
  const [selection, setSelection] = useState(null);
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [importing, setImporting] = useState(false);
  const [toast, setToast] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [desktopSwitching, setDesktopSwitching] = useState(false);
  const [knowledgeDraft, setKnowledgeDraft] = useState(null);
  const regionExportSequence = useRef(0);
  const [commandOpen, setCommandOpen] = useState(false);
  const [themeState, setThemeState] = useState('paper');
  const themeToggleRef = useRef(null);
  const [paletteMeta, setPaletteMeta] = useState({ documentId: null, toc: [], bookmarks: [] });
  const [sourceFocus, setSourceFocus] = useState(null);
  const [historyState, setHistoryState] = useState({ back: false, forward: false, index: -1, length: 0 });
  const [libraryId, setLibraryId] = useState(null);

  const readingHistory = useRef(null);
  if (!readingHistory.current) readingHistory.current = createReadingHistory();
  const openController = useRef(null);
  const sourceLinkHandler = useRef(null);
  const knowledgeDraftRef = useRef(null);
  knowledgeDraftRef.current = knowledgeDraft;
  const libraryIdentityPromise = useRef(null);
  const readingPositionRef = useRef(null);
  const currentIdRef = useRef(current?.id);
  currentIdRef.current = current?.id;
  const translationRef = useRef(null);
  const input = useRef(null);
  const notesRef = useRef(null);
  const openToken = useRef(0);
  const toastTimer = useRef(null);
  const searchSequence = useRef(0);
  const refreshSequence = useRef(0);
  const desktopBusy = useRef(false);

  const notify = useCallback((message, type = 'error') => {
    setToast({ message, type });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), type === 'error' ? 11000 : 5000);
  }, []);

  const visiblePanels = workspacePanels(
    { library: showLibrary, notes: Boolean(current) && showNotes, navigation: Boolean(current) && tocOpen },
    { focused: readingFocus, width: viewportWidth, active: activeAuxiliary },
  );

  const vault = useVaultState({ libraryVisible: visiblePanels.library, desktopBusy });
  const {
    storage, storageOpen, setStorageOpen, storageBusy, storageError,
    vaultPickerOpen, setVaultPickerOpen, vaultPreparing, setVaultPreparing, vaultOpening,
    vaultActionRef, vaultMode, vaultInventory, refreshVaultPdfs, refreshStorage,
  } = vault;

  desktopBusy.current = Boolean(knowledgeDraft) || importing || opening || exporting || storageBusy || vaultPreparing || vaultOpening || bookmarkState.busy;

  const bookmarkNavigationAllowed = () => {
    try { assertBookmarksSaved(); return true; } catch (error) { notify(error.message); return false; }
  };

  const commitPage = (number, id = currentIdRef.current) => {
    if (id) readingPositionRef.current?.enqueue(id, number);
    setPage(number);
  };

  const rememberNavigation = (target, options = {}) => {
    target = { ...target, libraryId: target.libraryId || libraryId };
    setHistoryState(readingHistory.current.visit(target, options));
    const search = sourceLinkSearch(target, window.location.search);
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${search}${window.location.hash}`);
  };

  const restoreNavigationUrl = () => {
    const target = readingHistory.current.current();
    if (target) {
      const search = sourceLinkSearch(target, window.location.search);
      window.history.replaceState(window.history.state, '', `${window.location.pathname}?${search}${window.location.hash}`);
    }
  };

  const revealNotes = () => {
    setReadingFocus(false);
    setActiveAuxiliary('notes');
    setShowNotes(true);
  };

  const ann = useAnnotationsController({
    current, currentIdRef, page, libraryId, selection, setSelection,
    tab, setTab, showNotes, readingFocus, revealNotes,
    popoverBlocked: Boolean(knowledgeDraft) || storageOpen || translationSettingsOpen || vaultPickerOpen || opening,
    bookmarkNavigationAllowed, rememberNavigation, restoreNavigationUrl,
    readingHistory, setHistoryState, commitPage, setSourceFocus, setFind, notify, translationRef,
  });
  const {
    annotations, setAnnotations, modal, setModal, comment, color, annotationBusy,
    focused, setFocused, focusTick, setFocusTick, annFilter, setAnnFilter,
    annColor, setAnnColor, activeHighlight, setActiveHighlightId, highlightActionBusy,
    editAnnotationRequest, setEditAnnotationRequest, hoveredAnnotationId, setHoveredAnnotationId,
    readingSync, followReading, setFollowReading, drafts, newDraftRef, annotationRequests,
    flushAnnotations, flushAnnotationsRef, annotationsContainerRef, annotationsListHoverRef,
    currentDrafts, historicalDrafts, annotatedItems, pureHighlightItems,
  } = ann;

  const ensureLibraryIdentity = () => {
    if (!libraryIdentityPromise.current) {
      libraryIdentityPromise.current = api('/plugin/status').then(status => {
        drafts.setLibrary(status.libraryId);
        readingPositionRef.current = createReadingPositionQueue({
          scope: status.libraryId,
          save: async (id, lastPage, { positionWriterId, positionSequence, keepalive }) => {
            const signal = AbortSignal.timeout(10_000);
            const result = await api(`/documents/${encodeURIComponent(id)}`, {
              method: 'PATCH', signal, keepalive,
              body: JSON.stringify({ lastPage, positionWriterId, positionSequence, expectedLibraryId: status.libraryId }),
            });
            signal.throwIfAborted();
            if (result.document?.id !== id) throw new Error('未能确认保存结果，已保留当前阅读位置。');
            return result;
          },
          onError: error => notify(`阅读位置未保存：${error.message}`),
          onStorageError: () => notify('浏览器无法暂存阅读位置。请保持页面打开，等待位置保存成功后再关闭。'),
        });
        setLibraryId(status.libraryId);
        return status.libraryId;
      }).catch(error => { libraryIdentityPromise.current = null; throw error; });
    }
    return libraryIdentityPromise.current;
  };

  useEffect(() => window.paperdeskDesktop?.onLibrarySwitch(setDesktopSwitching), []);
  useEffect(() => window.paperdeskDesktop?.onFlushRequest(async () => {
    assertBookmarksSaved();
    assertDiscussionSafe();
    if (desktopBusy.current || vaultActionRef.current) throw new Error('导入、关联、打开或导出尚未完成，请稍候再关闭。');
    await notesRef.current?.flush();
    if (notesRef.current?.isDirty()) throw new Error('仍有未保存的笔记，请确认保存后重试。');
    await flushAnnotationsRef.current();
    await readingPositionRef.current?.flush();
  }), []);
  useEffect(() => (libraryId && readingPositionRef.current ? installReadingPositionLifecycle(readingPositionRef.current) : undefined), [libraryId]);
  useEffect(() => {
    const warn = event => {
      if (chatStateRef.current.busy || (chatStateRef.current.dirty && chatStateRef.current.storageError)
        || knowledgeDraftRef.current || drafts.hasDrafts() || annotationRequests.current.size
        || bookmarkStateRef.current.busy || bookmarkStateRef.current.dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [drafts, annotationRequests]);

  const bookmarksChanged = useCallback(value => {
    if (value.documentId !== currentIdRef.current) return;
    bookmarkStateRef.current = value;
    setBookmarkState(value);
  }, []);

  const refresh = async () => {
    const sequence = ++refreshSequence.current;
    const data = await api('/documents');
    if (sequence === refreshSequence.current) {
      setDocuments(data.documents);
      setCurrent(value => {
        const doc = data.documents.find(item => item.id === value?.id);
        return doc ? { ...value, folderId: doc.folderId } : value;
      });
    }
    return data.documents;
  };

  const refreshLibrary = async () => {
    const docs = await refresh();
    if (vaultMode) await refreshVaultPdfs().catch(() => {});
    return docs;
  };

  const folderChanged = (id, folderId) => {
    ++refreshSequence.current;
    const apply = doc => (doc?.id === id ? { ...doc, folderId } : doc);
    setDocuments(items => items.map(apply));
    setCurrent(apply);
  };

  const cancelOpen = () => {
    ++openToken.current;
    openController.current?.abort();
    openController.current = null;
    setOpening(false);
    restoreNavigationUrl();
  };

  const openDocument = async (id, targetPage, options = {}) => {
    if (knowledgeDraftRef.current) { restoreNavigationUrl(); notify('请先完成或放弃本次发送。'); return false; }
    if (modal || translationSettingsOpen || storageOpen || (vaultPickerOpen && !options.allowPicker) || desktopSwitching) {
      restoreNavigationUrl();
      notify('请先保存或关闭当前窗口，再切换阅读位置。');
      return false;
    }
    try { assertBookmarksSaved(); assertDiscussionSafe(); } catch (error) { restoreNavigationUrl(); notify(error.message); return false; }
    const token = ++openToken.current;
    openController.current?.abort();
    const controller = new AbortController();
    openController.current = controller;
    const { signal } = controller;
    setOpening(true);
    try {
      const confirmedLibraryId = await ensureLibraryIdentity();
      if (options.libraryId && options.libraryId !== confirmedLibraryId) throw new Error('来源属于另一资料库，未跳转。请先打开正确的资料库。');
      await notesRef.current?.flush();
      if (notesRef.current?.isDirty()) throw new Error('仍有未保存的笔记，请先处理保留的草稿。');
      if (vaultMode) await flushAnnotations();
      if (currentIdRef.current) await readingPositionRef.current.flush(currentIdRef.current);
      if (token !== openToken.current) return false;
      const sourceQuery = `?expectedLibraryId=${encodeURIComponent(confirmedLibraryId)}${options.verifySource && options.pdfSha256 ? `&expectedPdfSha256=${encodeURIComponent(options.pdfSha256)}` : ''}`;
      const data = await api(`/documents/${encodeURIComponent(id)}${sourceQuery}`, { signal });
      if (token !== openToken.current) return false;
      if (options.pdfSha256 && data.document.pdfSha256 !== options.pdfSha256) throw new Error('来源 PDF 的身份已改变，未跳转。请核对原文。');
      const requested = targetPage ?? readingPositionRef.current.restore(data.document);
      if (!Number.isSafeInteger(requested) || requested < 1 || requested > data.document.pageCount) throw new Error('链接中的实际 PDF 页码无效，未跳转。');
      let rects = null;
      if (options.captureId) {
        const capture = await api(`/integrations/knowledge/capture/${encodeURIComponent(options.captureId)}`, { signal });
        if (capture.documentId !== id || capture.page !== requested || capture.pdfSha256 !== data.document.pdfSha256
          || !validSourceRects(capture.rects, 100)) throw new Error('采集来源与链接中的文献、页码或 PDF 身份不一致，未跳转。');
        rects = capture.rects;
      } else if (options.verifySource) {
        const mode = storage?.mode || (await api('/storage', { signal })).mode;
        if (mode === 'vault') {
          const source = await api(`/integrations/knowledge/source/${encodeURIComponent(id)}`, { signal });
          if (source.documentId !== id || source.pdfSha256 !== data.document.pdfSha256) throw new Error('来源 PDF 的身份已改变，未跳转。');
        }
      }
      if (options.annotationId) {
        const annotation = data.annotations.find(item => item.id === options.annotationId);
        if (!annotation || annotation.page !== requested || !validSourceRects(annotation.rects)) throw new Error('来源批注已删除或改变，未跳转。');
      }
      if (token !== openToken.current) return false;
      const target = {
        libraryId: confirmedLibraryId, documentId: id, page: requested, pdfSha256: data.document.pdfSha256,
        ...(options.captureId ? { captureId: options.captureId } : {}),
        ...(options.annotationId ? { annotationId: options.annotationId } : {}),
        ...(options.verifySource ? { verifySource: true } : {}),
        find: options.find || '',
      };
      if (targetPage !== undefined) readingPositionRef.current.restore(data.document);
      rememberNavigation(target, { historyIndex: options.historyIndex });
      if (currentIdRef.current !== id) {
        setChatAnnotation(null);
        setChatTarget(null);
        ann.resetForDocument();
      }
      currentIdRef.current = id;
      setCurrent(data.document);
      setAnnotations(data.annotations);
      commitPage(requested, id);
      setSelection(null);
      window.getSelection()?.removeAllRanges();
      setFind(target.find);
      setFocused(options.annotationId || null);
      setSourceFocus(rects ? { documentId: id, page: requested, rects, captureId: options.captureId } : null);
      setFocusTick(t => t + 1);
      if (options.tab) { setTab(options.tab); revealNotes(); }
      try { localStorage.setItem('paperdesk-current', id); } catch { /* ignore */ }
      return true;
    } catch (err) {
      if (token === openToken.current) {
        restoreNavigationUrl();
        if (err.name !== 'AbortError') notify(err.message);
      }
      return false;
    } finally {
      if (token === openToken.current) { setOpening(false); openController.current = null; }
    }
  };

  const openFromLibrary = async (id, targetPage, options = {}) => {
    if (vaultActionRef.current || desktopSwitching || importing || opening || exporting || storageBusy) {
      notify('文献正在处理，请稍后重试。');
      return false;
    }
    if (!vaultMode) return openDocument(id, targetPage, options);
    vaultActionRef.current = true;
    try { return await openDocument(id, targetPage, options); } finally { vaultActionRef.current = false; }
  };

  const followSourceLink = async () => {
    const link = readDeepLink();
    if (link.invalid) { cancelOpen(); notify('来源链接格式无效，未跳转。请核对文献、实际页码和采集标识。'); return false; }
    if (!link.documentId) return false;
    return openDocument(link.documentId, link.page, { ...link, verifySource: Boolean(link.pdfSha256) });
  };
  sourceLinkHandler.current = followSourceLink;

  useEffect(() => {
    (async () => {
      try {
        const docs = await refresh();
        const link = readDeepLink();
        let last;
        try { last = localStorage.getItem('paperdesk-current'); } catch { /* ignore */ }
        if (link.documentId || link.invalid) await sourceLinkHandler.current();
        else if (docs.length) await openDocument(docs.find(d => d.id === last)?.id || docs[0].id);
      } catch (err) {
        notify(`无法连接本地服务：${err.message}`);
      } finally {
        setLoading(false);
      }
    })();
    const follow = () => void sourceLinkHandler.current();
    window.addEventListener('popstate', follow);
    return () => {
      clearTimeout(toastTimer.current);
      ++openToken.current;
      openController.current?.abort();
      window.removeEventListener('popstate', follow);
    };
  }, []);

  const travelHistory = offset => {
    const history = readingHistory.current;
    const target = history.destination(offset);
    if (!target || opening || importing || exporting || vaultPreparing || vaultOpening || storageBusy) return;
    void openDocument(target.documentId, target.page, { ...target, historyIndex: history.snapshot().index + offset });
  };

  const dismissSourceFocus = () => {
    if (opening) return;
    setSourceFocus(null);
    setFocused(null);
    setFind('');
    const target = readingHistory.current.current();
    if (target) rememberNavigation({ documentId: target.documentId, page: target.page, pdfSha256: target.pdfSha256, find: '' }, { replace: true });
  };

  useEffect(() => {
    const seq = ++searchSequence.current;
    const controller = new AbortController();
    if (!query.trim()) { setResults([]); setSearching(false); return; }
    setSearching(true);
    const timer = setTimeout(() => api(`/search?q=${encodeURIComponent(query.trim())}`, { signal: controller.signal })
      .then(data => { if (seq === searchSequence.current) setResults(data.results); })
      .catch(err => { if (err.name !== 'AbortError') notify(err.message); })
      .finally(() => { if (seq === searchSequence.current) setSearching(false); }), 230);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query]);

  useEffect(() => {
    const handler = e => {
      if (window.document.querySelector('[aria-modal="true"]')) return;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen(true);
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setReadingFocus(false);
        setTocOpen(false);
        setActiveAuxiliary('library');
        if (window.document.getElementById('library-panel')?.classList.contains('collapsed')) {
          librarySearchPending.current = true;
          setShowLibrary(true);
        } else {
          window.document.getElementById('library-search')?.focus();
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  useEffect(() => {
    if (!commandOpen || !current?.id) return;
    const documentId = current.id;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const base = `/documents/${encodeURIComponent(documentId)}`;
    setPaletteMeta({ documentId: null, toc: [], bookmarks: [] });
    void Promise.all([
      api(`${base}/toc`, options).then(data => data.entries || []).catch(() => []),
      api(`${base}/bookmarks`, options).then(data => data.bookmarks || []).catch(() => []),
    ]).then(([toc, bookmarks]) => {
      if (!controller.signal.aborted) setPaletteMeta({ documentId, toc, bookmarks });
    });
    return () => controller.abort();
  }, [commandOpen, current?.id, libraryId]);

  const focusLibrarySearch = () => {
    setReadingFocus(false);
    setTocOpen(false);
    setActiveAuxiliary('library');
    if (window.document.getElementById('library-panel')?.classList.contains('collapsed')) {
      librarySearchPending.current = true;
      setShowLibrary(true);
    } else {
      window.document.getElementById('library-search')?.focus();
    }
  };

  useEffect(() => {
    try { localStorage.setItem('paperdesk-library-collapsed', String(!showLibrary)); } catch { /* ignore */ }
    if (showLibrary && !readingFocus && librarySearchPending.current) {
      librarySearchPending.current = false;
      window.document.getElementById('library-search')?.focus();
    }
  }, [showLibrary, readingFocus, activeAuxiliary]);

  const toggleLibrary = () => {
    setActiveAuxiliary(visiblePanels.library ? 'none' : 'library');
    if (visiblePanels.library) {
      setShowLibrary(false);
      requestAnimationFrame(() => window.document.querySelector('.library-toggle')?.focus());
    } else {
      setReadingFocus(false);
      setShowLibrary(true);
      setTocOpen(false);
    }
  };

  // Heartbeats and completed saves carry the revision they started from. A
  // delayed response must not roll a newer save (or a different book) backward.
  const savedDoc = useCallback((doc, expectedRevision) => {
    if (!doc) return;
    const apply = d => (d?.id === doc.id && (expectedRevision === undefined || d.notesRevision === expectedRevision || d.notesRevision === doc.notesRevision)
      ? { ...d, ...doc, folderId: d.folderId }
      : d);
    setDocuments(ds => ds.map(apply));
    setCurrent(apply);
  }, []);

  const notesDirtyChanged = useCallback((documentId, dirty) => {
    if (currentIdRef.current === documentId) {
      setNotesState(value => (value.documentId === documentId && value.dirty === dirty ? value : { documentId, dirty }));
    }
  }, []);

  const codex = useCodexContext({
    libraryId, document: current, page, selection,
    notesDirty: notesState.documentId === current?.id && notesState.dirty,
    onDocument: savedDoc, onError: notify,
  });

  const changePage = (n, { source } = {}) => {
    if (opening || bookmarkStateRef.current.busy || bookmarkStateRef.current.dirty
      || knowledgeDraft || modal || translationSettingsOpen || storageOpen || vaultPickerOpen || vaultPreparing
      || !Number.isSafeInteger(n) || n < 1 || n > (current?.pageCount || 0)) return;
    rememberNavigation({ documentId: current.id, page: n, pdfSha256: current.pdfSha256, find: '' }, { replace: source === 'scroll' || source === 'selection' });
    commitPage(n);
    if (source !== 'selection') setSelection(null);
    setFind('');
    setFocused(null);
    setSourceFocus(null);
  };

  const toggleToc = open => {
    setReadingFocus(false);
    setTocOpen(open);
    setActiveAuxiliary(open ? 'navigation' : 'none');
  };

  const selectSideNav = nextTab => {
    if (bookmarkStateRef.current.busy || desktopBusy.current) return;
    if (nextTab === 'library') { setTocOpen(false); setActiveAuxiliary('library'); return; }
    if (visiblePanels.navigation && navigationTab === nextTab) { setTocOpen(false); setActiveAuxiliary('library'); return; }
    setNavigationTab(nextTab);
    setTocOpen(true);
    setActiveAuxiliary('navigation');
  };
  const activeSideNavTab = visiblePanels.navigation && current ? (navigationTab === 'bookmarks' ? 'bookmarks' : 'contents') : 'library';

  const toggleNotes = () => {
    setActiveAuxiliary(visiblePanels.notes ? 'none' : 'notes');
    if (visiblePanels.notes) {
      setShowNotes(false);
      requestAnimationFrame(() => window.document.querySelector('.panel-toggle')?.focus());
    } else {
      setReadingFocus(false);
      setShowNotes(true);
    }
  };
  const chooseTab = value => { setTab(value); revealNotes(); };
  const tabKeyboard = event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = ['codex', 'annotations', 'notes'];
    let index = tabs.indexOf(tab);
    index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    event.preventDefault();
    setTab(tabs[index]);
    window.document.getElementById(`tab-${tabs[index]}`)?.focus();
  };

  useEffect(() => {
    if (current && libraryId) readingPositionRef.current.enqueue(current.id, page);
  }, [current?.id, page, libraryId]);

  const flushStorage = async () => {
    assertDiscussionSafe();
    assertBookmarksSaved();
    if (importing || opening || exporting) throw new Error('导入、打开或导出尚未完成，请稍候再试。');
    await notesRef.current?.flush();
    if (notesRef.current?.isDirty()) throw new Error('仍有未保存的笔记，请先处理保留的草稿。');
    await flushAnnotations();
    await readingPositionRef.current?.flush();
  };

  const documentBusy = importing || opening || exporting || storageBusy || vaultPreparing || vaultOpening || desktopSwitching || bookmarkState.busy;

  const {
    openStorage, openVaultPicker, chooseVaultPdf, acceptReplacement, openVaultPdfFromLibrary,
    refreshVault, openVaultNote, unlinkedVaultPdfs, matchingVaultPdfs, matchingLinkedVaultPdfs,
  } = useVaultActions({
    vault, documents, results, query, setQuery, current, currentIdRef, libraryId,
    desktopSwitching, importing, opening, exporting, modal, annotationBusy,
    knowledgeDraft, translationSettingsOpen, documentBusy,
    ensureLibraryIdentity, flushStorage, assertBookmarksSaved, assertDiscussionSafe,
    refresh, openDocument, savedDoc, setCurrent, setAnnotations, setSelection, setSourceFocus, setFocused, notify,
  });

  const importFiles = async files => {
    try { assertBookmarksSaved(); } catch (error) { notify(`导入未开始：${error.message}`); if (input.current) input.current.value = ''; return; }
    if (vaultActionRef.current || desktopSwitching || importing || opening || exporting || storageBusy) { notify('文献正在处理，请稍后重试。'); return; }
    if (vaultPickerOpen) { notify('请先关闭 PDF 选择器，再导入 PDF。'); return; }
    if (storageOpen) { notify('请先关闭资料位置，再导入 PDF。'); return; }
    if (translationSettingsOpen) { notify('请先关闭翻译设置，再导入 PDF。'); return; }
    if (modal || annotationBusy) { notify('请先保存或关闭批注窗口，再导入 PDF。'); return; }
    const list = [...files];
    if (!list.length) return;
    vaultActionRef.current = true;
    if (vaultMode) setVaultPreparing(true);
    try {
      if (vaultMode) { await ensureLibraryIdentity(); await flushStorage(); }
      setImporting(true);
      setVaultPreparing(false);
      let last, done = 0, duplicates = 0;
      const failures = [];
      for (const file of list) {
        try {
          if (!/\.pdf$/i.test(file.name)) throw new Error('请选择 PDF 文件');
          const body = new FormData();
          body.append('file', file);
          const data = await api('/documents', { method: 'POST', body });
          last = data.document.id;
          data.duplicate ? duplicates++ : done++;
        } catch (err) {
          failures.push(`${file.name}：${err.message}`);
        }
      }
      try {
        await refresh();
        if (vaultMode) { await refreshStorage(); await refreshVaultPdfs().catch(() => {}); }
        if (last) {
          setQuery('');
          if (!await openDocument(last)) failures.push('文献已导入，当前文献尚未切换。请保存草稿后重新打开。');
        }
      } catch (err) {
        failures.push(err.message);
      }
      if (failures.length) notify(failures.join('；'));
      else notify(duplicates && done === 0 ? '这份 PDF 已在文献库中，已为你打开。' : `已导入 ${done} 份文献${duplicates ? `，跳过 ${duplicates} 份重复文件` : ''}。`, 'success');
    } catch (error) {
      notify(`导入未开始，当前文献与草稿已保留：${error.message}`);
    } finally {
      vaultActionRef.current = false;
      setImporting(false);
      setVaultPreparing(false);
      if (input.current) input.current.value = '';
    }
  };

  const demo = async () => {
    if (vaultMode) { await openVaultPicker(); return; }
    try {
      const r = await fetch('/examples/reading-demo.pdf');
      if (!r.ok) throw new Error('示例文件暂时无法读取');
      const blob = await r.blob();
      await importFiles([new File([blob], 'reading-demo.pdf', { type: 'application/pdf' })]);
    } catch (err) {
      notify(err.message);
    }
  };

  const searchJump = result => openFromLibrary(result.documentId, result.page || 1, {
    pdfSha256: result.pdfSha256,
    verifySource: Boolean(result.pdfSha256),
    annotationId: result.source === 'annotation' ? result.annotationId : undefined,
    find: result.source === 'annotation' ? '' : query.trim(),
    tab: result.source === 'notes' ? 'notes' : result.source === 'annotation' ? 'annotations' : undefined,
  });

  const jumpToAnnotation = annotation => {
    if (!bookmarkNavigationAllowed()) return;
    rememberNavigation({ documentId: current.id, page: annotation.page, pdfSha256: current.pdfSha256, annotationId: annotation.id, find: '' });
    setSelection(null);
    commitPage(annotation.page);
    setFocused(annotation.id);
    setSourceFocus(null);
    setFocusTick(t => t + 1);
    setFind('');
    if (window.matchMedia('(max-width:780px)').matches) { setShowNotes(false); setTocOpen(false); }
  };

  const discussAnnotation = annotation => {
    setChatAnnotation({ ...annotation, focusRequest: crypto.randomUUID() });
    setFocused(annotation.id);
    chooseTab('codex');
  };

  const openCodexSource = source => {
    if (source.libraryId !== libraryId || source.documentId !== current?.id) {
      notify('对话来源属于其他文献或资料库；未切换会话。');
      return;
    }
    try {
      assertDiscussionSafe();
      setChatTarget({ ...source, focusRequest: crypto.randomUUID() });
      chooseTab('codex');
    } catch (e) {
      notify(e.message);
    }
  };

  const saveCodexAnswer = async ({ sessionId, requestId, itemId, target, selection: noteSelection }) => {
    const docId = current?.id, lib = libraryId;
    if (!docId) throw new Error('文献已关闭。');
    const result = await api(`/documents/${docId}/codex/sessions/${sessionId}?libraryId=${lib}`);
    const turn = result.session.turns.find(t => t.requestId === requestId);
    const item = completedAnswer(turn);
    if (!item || item.id !== itemId) throw new Error('只能保存已完成的真实回答。');
    if (currentIdRef.current !== docId) throw new Error('当前文献已变化，未保存。');
    const source = codexMessageSource({ libraryId: lib, documentId: docId, sessionId, requestId });
    if (target === 'notes') {
      if (!notesRef.current) throw new Error('笔记尚未准备好。');
      await notesRef.current.appendFromCodex(answerForNote(turn, itemId, noteSelection, source), source);
      return;
    }
    const engineLabel = cliEngineMeta(turn.engine).label;
    const block = `${engineLabel} AI 解读 · PDF 第 ${turn.snapshot.page} 页（用户选择保存，请核对原文）\n\n${item.text}\n\n[查看原对话](${source})`;
    if (target !== 'annotation' || !turn.snapshot.annotation) throw new Error('本轮没有关联批注，请保存到笔记或先针对批注提问。');
    const fresh = await api(`/documents/${docId}?expectedLibraryId=${lib}`);
    const anchor = turn.snapshot.annotation;
    const a = fresh.annotations.find(x => x.id === anchor.id);
    if (!a || a.page !== anchor.page || a.kind !== anchor.kind || !a.quote.startsWith(anchor.quote)) throw new Error('原批注已改变或删除，未保存。');
    if (drafts.edit(a)) throw new Error('该批注有未保存草稿，请先保存或明确放弃草稿。');
    if (a.comment.includes(source)) return;
    if (currentIdRef.current !== docId) throw new Error('文献已切换，未保存。');
    const nextComment = [a.comment, block].filter(Boolean).join('\n\n');
    if (nextComment.length > 20000) throw new Error('批注超过 20000 字符，请改存笔记。');
    await ann.updateAnnotation(docId, a.id, { comment: nextComment, expectedAnnotationUpdatedAt: a.updatedAt });
  };

  const copyCitation = async item => {
    if (!current || !item) return;
    const text = item.kind === 'region' || !item.quote?.trim()
      ? `${current.title}，PDF 第 ${item.page} 页（区域批注）`
      : `“${item.quote.trim()}”（${current.title}，PDF 第 ${item.page} 页）`;
    try { await navigator.clipboard.writeText(text); notify('已复制带页码引文。', 'success'); }
    catch { notify('无法写入剪贴板，请检查系统权限。'); }
  };

  const sendAnnotationToKnowledge = async annotation => {
    if (!vaultMode || !current || !annotation) return;
    const documentId = current.id, sequence = ++regionExportSequence.current;
    try {
      let preview;
      if (annotation.kind === 'region') {
        const render = regionPreviewRef.current;
        if (!render) throw new Error('PDF 尚未加载，稍后可重试发送。');
        preview = await render(documentId, annotation.page, annotation.rects);
        if (currentIdRef.current !== documentId || regionPreviewRef.current !== render || regionExportSequence.current !== sequence) return;
      }
      setKnowledgeDraft({ documentId, page: annotation.page, rects: annotation.rects, quote: annotation.quote || '', initialComment: annotation.comment || '', preview });
    } catch (error) {
      notify(error.message);
    }
  };

  const sendCodexToKnowledge = ({ sessionId, turn, item }) => {
    if (!vaultMode || !current || !sessionId || !turn || !item?.id) return;
    setKnowledgeDraft({ answer: { documentId: current.id, sessionId, turnRequestId: turn.requestId, itemId: item.id } });
  };

  const exportMarkdown = async () => {
    if (!current) return;
    setExporting(true);
    try {
      await notesRef.current?.flush();
      const response = await fetch(`/api/documents/${current.id}/export`);
      if (!response.ok) { const e = await response.json(); throw new Error(e.error || '导出失败'); }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob), a = window.document.createElement('a');
      a.href = url;
      a.download = `${current.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100) || 'paper-notes'}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      notify('Markdown 已导出，包含笔记与全部批注。', 'success');
    } catch (err) {
      notify(`导出未完成：${err.message}`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div
      className={`app-shell reading-first-workspace ${current && !codex.dismissed ? 'has-codex-status' : ''}`}
      onFocusCapture={routeSelectionActions}
      onPointerDownCapture={routeSelectionActions}
      inert={desktopSwitching || vaultPreparing || (vaultMode && (importing || vaultOpening)) || undefined}
      aria-busy={desktopSwitching || vaultPreparing || vaultOpening}
      onDragOver={e => {
        if (e.dataTransfer.types.includes(DOCUMENT_DRAG_TYPE)) { e.preventDefault(); return; }
        if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); }
      }}
      onDrop={e => {
        e.preventDefault();
        setDragging(false);
        if (!e.dataTransfer.types.includes(DOCUMENT_DRAG_TYPE) && e.dataTransfer.files.length) importFiles(e.dataTransfer.files);
      }}
    >
      <input ref={input} className="hidden-input" type="file" accept=".pdf,application/pdf" multiple aria-label="选择 PDF 文件" onChange={e => importFiles(e.target.files)} />

      <aside
        id="library-panel"
        style={shelf.style}
        className={`sidebar library-sidebar ${visiblePanels.library ? '' : 'collapsed'}`}
        aria-label="文献栏"
        inert={modal || !visiblePanels.library || undefined}
        onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); toggleLibrary(); } }}
      >
        <button className="pane-close library-pane-close icon-button" aria-label="关闭文献栏" onClick={toggleLibrary}><X size={17} /></button>
        <LibraryPanel
          documents={documents}
          currentId={current?.id}
          hasCurrent={Boolean(current)}
          loading={loading}
          importing={importing}
          query={query}
          onQuery={setQuery}
          onClearSearch={() => { setQuery(''); setFind(''); }}
          onImport={() => input.current?.click()}
          onDemo={demo}
          storageMode={storage?.mode}
          onChooseVaultPdf={openVaultPicker}
          vaultBusy={documentBusy}
          vaultInventory={vaultInventory}
          onVaultPdfOpen={openVaultPdfFromLibrary}
          onAcceptReplacement={acceptReplacement}
          onVaultRetry={() => void refreshVaultPdfs().catch(() => {})}
          onOpen={openFromLibrary}
          onRefresh={refreshLibrary}
          onFolderChange={folderChanged}
          onOpenCommandPalette={() => setCommandOpen(true)}
          onThemeState={setThemeState}
          themeToggleRef={themeToggleRef}
          sideNavTab={activeSideNavTab}
          sideNavDisabled={opening || Boolean(knowledgeDraft) || modal || translationSettingsOpen || storageOpen || vaultPickerOpen || vaultPreparing || desktopSwitching || bookmarkState.busy}
          onSelectSideNav={selectSideNav}
          onSidebarNavSlot={setSidebarNavSlot}
          searchCount={searching ? '…' : results.length + matchingVaultPdfs.length + matchingLinkedVaultPdfs.length}
          searchDocumentIds={results.map(result => result.documentId)}
          searchResults={<>
            {searching ? <p className="library-empty">正在检索…</p> : results.length ? results.map((r, i) => (
              <button className={`search-result ${current?.id === r.documentId ? 'active' : ''}`} key={`${r.documentId}-${r.source}-${r.page}-${i}`} disabled={documentBusy} onClick={() => searchJump(r)}>
                <span className="result-source">{sourceNames[r.source] || '正文'} · 第 {r.page || 1} 页</span>
                <b>{r.title}</b>
                <span className="result-snippet"><MarkedText text={r.snippet} query={query.trim()} /></span>
                <ArrowUpRight className="result-arrow" size={14} />
              </button>
            )) : matchingVaultPdfs.length || matchingLinkedVaultPdfs.length ? null : (
              <p className="library-empty">没有找到“{query}”<small>试试更短的关键词。扫描件暂不支持全文搜索。</small></p>
            )}
            {results.length >= 100 && <p className="library-empty">仅显示前 100 条，请缩小搜索范围。</p>}
          </>}
        />
        {shelf.separator}
      </aside>

      <main className="main-workspace" inert={modal || undefined}>
        <header className="workspace-header v2-unified-topbar">
          <div className="v2-topbar-left">
            <button className="icon-button library-toggle" aria-label={visiblePanels.library ? '收起文献栏' : '展开文献栏'} title={visiblePanels.library ? '收起文献栏' : '展开文献栏'} aria-expanded={visiblePanels.library} aria-controls="library-panel" onClick={toggleLibrary}>
              {visiblePanels.library ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
            </button>
            <div className="header-title">
              <span className="eyebrow">XiReader / READING SPACE</span>
              <h1 title={current?.title}>{current ? current.title : '把论文读成自己的理解。'}</h1>
            </div>
          </div>
          <div className="v2-topbar-center" ref={setToolbarSlot} />
          <div className="header-actions">
            {current && !codex.dismissed && (
              <div className="workspace-status-row v2-inline-status">
                <div className="codex-status" data-shared={codex.shared} role="status" title={codex.status === 'shared' ? '选区已共享给外部 Codex' : codex.status === 'error' ? '阅读上下文暂不可用' : '阅读上下文已就绪'}>
                  <span className="v2-status-dot" aria-hidden="true" />
                  <span className="v2-status-text">{codex.status === 'shared' ? '已共享' : '就绪'}</span>
                  <button className="icon-button small" aria-label={codex.shared ? '停止共享选区' : '关闭 Codex 状态'} onClick={codex.shared ? codex.clear : codex.dismiss}><X size={11} /></button>
                </div>
              </div>
            )}
            {current && (
              <button className="secondary-button focus-reading-button v2-compact-btn" aria-pressed={readingFocus} disabled={bookmarkState.busy || bookmarkState.dirty} onClick={() => setReadingFocus(value => !value)}>
                {readingFocus ? '退出专注' : '专注阅读'}
              </button>
            )}
            <button className="icon-button vault-settings-button" aria-label="资料位置" title="资料位置与仓库状态" onClick={openStorage}><Library size={15} /></button>
            {current && (
              <button className="icon-button translation-history-topbar-btn" aria-label="翻译历史" aria-pressed={translationHistoryState.open} title={translationHistoryState.open ? '收起翻译历史' : '打开翻译历史'} onClick={() => translationRef.current?.toggleHistory()}>
                <History size={15} />
                {translationHistoryState.count > 0 && <span className="translation-topbar-badge">{translationHistoryState.count > 99 ? '99+' : translationHistoryState.count}</span>}
              </button>
            )}
            <button className="icon-button translation-settings-button" aria-label="翻译设置" title="划词翻译设置" onClick={() => translationRef.current?.openSettings()}><Languages size={15} /></button>
            {current && <>
              <button className="icon-button export-button" aria-label="导出 Markdown" title="导出 Markdown（含全部批注）" disabled={exporting} onClick={exportMarkdown}>
                {exporting ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />}
              </button>
              <button className="icon-button panel-toggle" aria-controls="notes-panel" aria-expanded={visiblePanels.notes} aria-label={visiblePanels.notes ? '收起笔记面板' : '展开笔记面板'} title={visiblePanels.notes ? '收起右侧工作区' : '展开右侧工作区'} onClick={toggleNotes}>
                {visiblePanels.notes ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
              </button>
            </>}
          </div>
        </header>

        {current ? (
          <div className={`reading-layout ${visiblePanels.notes ? '' : 'notes-hidden'}`}>
            <Reader
              readingSnapshotRef={readingSnapshotRef}
              regionPreviewRef={regionPreviewRef}
              document={current}
              page={page}
              onPage={changePage}
              annotations={annotations}
              selection={selection}
              onSelection={setSelection}
              selectionLocked={opening || Boolean(knowledgeDraft) || modal || translationSettingsOpen || storageOpen || vaultPickerOpen || vaultPreparing || desktopSwitching}
              find={find}
              focusedAnnotation={focused}
              activeHighlightId={activeHighlight?.id || null}
              hoveredAnnotationId={hoveredAnnotationId}
              onSelectHighlight={ann.selectPdfHighlight}
              onHoverAnnotation={setHoveredAnnotationId}
              onReadingSync={ann.handleReadingSync}
              sourceFocus={sourceFocus}
              translationAnchor={translationAnchor}
              onDismissSource={dismissSourceFocus}
              historyState={historyState}
              onHistory={travelHistory}
              focusTick={focusTick}
              tocOpen={visiblePanels.navigation}
              navigationTab={navigationTab}
              onNavigationTabChange={setNavigationTab}
              onToggleToc={toggleToc}
              onBookmarkStateChange={bookmarksChanged}
              toolbarSlot={toolbarSlot}
              sidebarNavSlot={sidebarNavSlot}
              onOverlaySlot={setReaderOverlaySlot}
              sidebarVisible={visiblePanels.library}
            />

            <aside
              id="notes-panel"
              style={notebook.style}
              className={`notes-panel ${visiblePanels.notes ? '' : 'collapsed'}`}
              aria-label="笔记与批注"
              inert={opening || !visiblePanels.notes || undefined}
              onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); toggleNotes(); } }}
            >
              {notebook.separator}
              <div className="v2-rail-header">
                <div className="panel-tabs" role="tablist" aria-label="阅读工作区内容" onKeyDown={tabKeyboard}>
                  {[['codex', 'AI', MessageSquare], ['annotations', '批注', Highlighter], ['notes', '笔记', Pencil]].map(([value, label, Icon]) => (
                    <button key={value} id={`tab-${value}`} role="tab" aria-selected={tab === value} aria-controls={`content-${value}`} tabIndex={tab === value ? 0 : -1} className={tab === value ? 'selected' : ''} onClick={() => setTab(value)}>
                      <Icon size={13} /> {label}{value === 'annotations' && <span>{annotatedItems.length}</span>}
                    </button>
                  ))}
                </div>
                <button className="icon-button small" aria-label="关闭阅读工作区" onClick={toggleNotes}><X size={15} /></button>
              </div>

              <div id="content-notes" role="tabpanel" aria-labelledby="tab-notes" hidden={tab !== 'notes'} className={tab === 'notes' ? 'panel-content' : 'panel-content invisible'}>
                {libraryId ? (
                  <Notes
                    key={`${libraryId}:${current.id}`}
                    libraryId={libraryId}
                    ref={notesRef}
                    document={current}
                    page={page}
                    onJump={number => { changePage(number); if (window.matchMedia('(max-width:780px)').matches) setShowNotes(false); }}
                    onSaved={savedDoc}
                    onError={notify}
                    onDirtyChange={notesDirtyChanged}
                    storageMode={storage?.mode}
                    onOpenCodexSource={openCodexSource}
                  />
                ) : (
                  <p className="panel-loading" role="status">正在核对资料库身份；确认前笔记只读。</p>
                )}
              </div>

              <div id="content-codex" role="tabpanel" aria-labelledby="tab-codex" hidden={tab !== 'codex'} className={tab === 'codex' ? 'panel-content thread-panel-content' : 'panel-content invisible'}>
                {libraryId && (
                  <CodexChat
                    active={tab === 'codex' && visiblePanels.notes && !opening}
                    key={`${libraryId}:${current.id}`}
                    libraryId={libraryId}
                    document={current}
                    page={page}
                    selection={selection}
                    annotation={chatAnnotation ? { ...annotations.find(a => a.id === chatAnnotation.id), focusRequest: chatAnnotation.focusRequest } : null}
                    target={chatTarget}
                    onSaveAnswer={saveCodexAnswer}
                    onSendAnswerToKnowledge={sendCodexToKnowledge}
                    vaultMode={vaultMode}
                    readingSnapshotRef={readingSnapshotRef}
                    onStateChange={chatStateChanged}
                  />
                )}
              </div>

              {tab === 'annotations' && (
                <AnnotationsTabPanel
                  current={current}
                  annotations={annotations}
                  annotatedItems={annotatedItems}
                  pureHighlightItems={pureHighlightItems}
                  page={page}
                  annFilter={annFilter}
                  onAnnFilter={setAnnFilter}
                  annColor={annColor}
                  onAnnColor={setAnnColor}
                  followReading={followReading}
                  onToggleFollowReading={() => setFollowReading(v => !v)}
                  readingSync={readingSync}
                  drafts={drafts}
                  currentDrafts={currentDrafts}
                  historicalDrafts={historicalDrafts}
                  editAnnotationRequest={editAnnotationRequest}
                  onEditClosed={id => setEditAnnotationRequest(prev => (prev?.id === id ? null : prev))}
                  activeHighlight={activeHighlight}
                  hoveredAnnotationId={hoveredAnnotationId}
                  onHoverChange={setHoveredAnnotationId}
                  onEditingChange={ann.handleAnnotationEditingChange}
                  vaultMode={vaultMode}
                  libraryId={libraryId}
                  onJump={jumpToAnnotation}
                  onUpdate={ann.updateAnnotation}
                  onDelete={ann.deleteAnnotation}
                  onReload={ann.reloadAnnotation}
                  onDiscuss={discussAnnotation}
                  onCopyCitation={copyCitation}
                  onSendToKnowledge={sendAnnotationToKnowledge}
                  onOpenCodexSource={openCodexSource}
                  onRestoreNewDraft={ann.restoreNewDraft}
                  containerRef={annotationsContainerRef}
                  listHoverRef={annotationsListHoverRef}
                />
              )}

              {drafts.storageError && <p className="inline-error" role="alert">浏览器批注草稿无法写入，请保留当前窗口并确认保存成功后再关闭。</p>}
            </aside>

            {opening && <div className="opening-mask" role="status"><LoaderCircle className="spin" /> 正在打开文献… <button className="secondary-button" onClick={cancelOpen}>取消跳转</button></div>}
          </div>
        ) : (
          <section className="welcome">
            <div className="welcome-kicker"><span /> A QUIET PLACE FOR BIG IDEAS</div>
            <h2>读过的每一页，<br />都可以<span>有所留下。</span></h2>
            <p>{vaultMode ? <>从侧栏打开仓库中的 PDF，或导入新的文献。<br />已有 PDF 保留原位置，新导入的 PDF 保存到仓库。</> : <>把文献、原文批注和阅读笔记放在一起。<br />从一篇论文开始，慢慢建立自己的理解。</>}</p>
            <div className="welcome-actions">
              <button className="primary-button" disabled={documentBusy} onClick={() => input.current?.click()}><Upload size={17} /> 导入第一篇 PDF <ArrowRight size={17} /></button>
              {vaultMode
                ? <button className="text-button" disabled={documentBusy} onClick={openVaultPicker}>选择仓库中的 PDF <ArrowUpRight size={15} /></button>
                : <button className="text-button" disabled={importing} onClick={demo}>先用示例体验 <ArrowUpRight size={15} /></button>}
            </div>
            <div className="desk-illustration" aria-hidden="true">
              <div className="book-back" />
              <div className="paper-card">
                <span>PAPER / 001</span>
                <h3>The art of<br />paying attention.</h3>
                <div className="fake-line long" /><div className="fake-line" /><div className="fake-line highlighted" /><div className="fake-line short" />
                <div className="paper-stamp">read.<br />think.<br />keep.</div>
              </div>
              <div className="margin-note">有些句子，<br />值得多停留一会儿。<span>↖</span></div>
            </div>
            <div className="welcome-features">
              <span><Search size={15} /> 全文检索</span>
              <span><Highlighter size={15} /> 原文高亮</span>
              <span><Pencil size={15} /> 笔记</span>
              <span><LockKeyhole size={15} /> 完全本地</span>
            </div>
          </section>
        )}
      </main>

      <SelectionBar
        selection={selection}
        visible={Boolean(selection) && !selectionActionsHidden && !translationResultOpen && !knowledgeDraft && !modal && !opening}
        annotationBusy={annotationBusy}
        vaultMode={vaultMode}
        onQuickHighlight={ann.quickHighlight}
        onTranslate={sel => translationRef.current?.translate(sel)}
        onCopyCitation={copyCitation}
        onSendToKnowledge={() => setKnowledgeDraft({ ...selection, documentId: current.id })}
        onBeginAnnotation={ann.beginAnnotation}
        onCancel={() => { translationRef.current?.closeResult(); setSelection(null); window.getSelection()?.removeAllRanges(); }}
      />

      <HighlightPopover
        annotation={!selection && !translationResultOpen && !modal && !knowledgeDraft && !opening ? activeHighlight : null}
        busy={highlightActionBusy || annotationBusy}
        onChangeColor={ann.recolorHighlight}
        onAnnotate={ann.openAnnotationEditorFromPopover}
        onRevealInSidebar={ann.revealAnnotationInSidebar}
        onCopyCitation={copyCitation}
        onDelete={ann.removeHighlightFromPopover}
        onClose={() => setActiveHighlightId(null)}
      />

      {knowledgeDraft && <KnowledgeExport draft={knowledgeDraft} onClose={() => setKnowledgeDraft(null)} notify={notify} />}

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        documents={documents}
        unlinkedPdfs={unlinkedVaultPdfs}
        current={current}
        annotations={annotations}
        tocItems={paletteMeta.documentId === current?.id ? paletteMeta.toc : []}
        bookmarks={paletteMeta.documentId === current?.id ? paletteMeta.bookmarks : []}
        theme={themeState}
        readingFocus={readingFocus}
        vaultMode={vaultMode}
        hasSelection={Boolean(selection)}
        onOpenDocument={id => void openFromLibrary(id)}
        onOpenVaultPdf={p => void openVaultPdfFromLibrary(p)}
        onJumpPage={p => changePage(p)}
        onJumpAnnotation={jumpToAnnotation}
        onToggleTheme={() => themeToggleRef.current?.()}
        onToggleFocus={() => setReadingFocus(v => !v)}
        onOpenStorage={openStorage}
        onOpenTranslation={() => translationRef.current?.openSettings()}
        onExportMarkdown={() => void exportMarkdown()}
        onSendToKnowledge={() => selection && current && setKnowledgeDraft({ ...selection, documentId: current.id })}
        onFocusSearch={focusLibrarySearch}
      />

      <AnnotationModal
        open={modal}
        selection={selection}
        comment={comment}
        color={color}
        annotationBusy={annotationBusy}
        hasAttempt={Boolean(newDraftRef.current?.attempt)}
        storageError={drafts.storageError}
        onClose={() => setModal(false)}
        onChangeComment={ann.changeComment}
        onChangeColor={ann.changeColor}
        onDiscard={ann.discardNewDraft}
        onCreate={ann.createAnnotation}
      />

      <VaultPdfPicker open={vaultPickerOpen} onClose={() => setVaultPickerOpen(false)} onChoose={chooseVaultPdf} busy={vaultOpening || desktopSwitching} />
      <VaultSettings open={storageOpen} onClose={() => setStorageOpen(false)} storage={storage} documentTitle={current?.title} onRefresh={refreshVault} onOpenNote={openVaultNote} busy={storageBusy} error={storageError} />
      <Translation
        ref={translationRef}
        libraryId={libraryId}
        documentId={current?.id}
        documentTitle={current?.title}
        page={page}
        selection={selection}
        overlaySlot={readerOverlaySlot}
        onJumpPage={number => changePage(number)}
        onModalChange={setTranslationSettingsOpen}
        onResultChange={setTranslationResultOpen}
        onAnchorChange={setTranslationAnchor}
        onHistoryStateChange={setTranslationHistoryState}
      />

      {toast && (
        <div className={`toast ${toast.type}`} role={toast.type === 'error' ? 'alert' : 'status'}>
          {toast.type === 'success' && <Check size={16} />}
          <span>{toast.message}</span>
          <button aria-label="关闭提示" onClick={() => setToast(null)}><X size={16} /></button>
        </div>
      )}

      {dragging && (
        <div className="drop-overlay" onDragLeave={() => setDragging(false)} onDrop={e => { e.preventDefault(); e.stopPropagation(); setDragging(false); importFiles(e.dataTransfer.files); }}>
          <Upload size={42} />
          <h2>把 PDF 放到书桌上</h2>
          <p>{vaultMode ? '支持多文件，新导入的 PDF 保存到 Obsidian 仓库' : '支持多文件，全部保存在本机'}</p>
        </div>
      )}
    </div>
  );
}
