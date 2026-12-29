import { useCallback, useEffect, useRef, useState } from 'react';
import { isPureHighlight } from '../../shared/highlight-colors.mjs';
import { canRetryAnnotationAttempt, createAnnotationDraftStore } from '../annotation-drafts.mjs';
import { api } from '../api.js';

export function useAnnotationsController({
  current,
  currentIdRef,
  page,
  libraryId,
  selection,
  setSelection,
  tab,
  setTab,
  showNotes,
  readingFocus,
  revealNotes,
  popoverBlocked,
  bookmarkNavigationAllowed,
  rememberNavigation,
  restoreNavigationUrl,
  readingHistory,
  setHistoryState,
  commitPage,
  setSourceFocus,
  setFind,
  notify,
  translationRef,
}) {
  const [annotations, setAnnotations] = useState([]);
  const [modal, setModal] = useState(false);
  const [comment, setComment] = useState('');
  const [color, setColor] = useState('yellow');
  const [annotationBusy, setAnnotationBusy] = useState(false);
  const [focused, setFocused] = useState(null);
  const [focusTick, setFocusTick] = useState(0);
  const [annFilter, setAnnFilter] = useState('all');
  const [annColor, setAnnColor] = useState('all');
  const [activeHighlightId, setActiveHighlightId] = useState(null);
  const [highlightActionBusy, setHighlightActionBusy] = useState(false);
  const [editAnnotationRequest, setEditAnnotationRequest] = useState(null);
  const [hoveredAnnotationId, setHoveredAnnotationId] = useState(null);
  const [readingSync, setReadingSync] = useState({ visibleIds: [], primaryId: null });
  const [followReading, setFollowReading] = useState(() => {
    try { return localStorage.getItem('paperdesk-ann-follow') !== 'false'; } catch { return true; }
  });

  const editingAnnotationIdsRef = useRef(new Set());
  const annotationsListHoverRef = useRef(false);
  const annotationsContainerRef = useRef(null);
  const [, setDraftTick] = useState(0);
  const draftStoreRef = useRef(null);
  if (!draftStoreRef.current) {
    draftStoreRef.current = createAnnotationDraftStore({ onChange: () => setDraftTick(tick => tick + 1) });
  }
  const drafts = draftStoreRef.current;
  const newDraftRef = useRef(null);
  const annotationRequests = useRef(new Set());

  const trackAnnotation = work => {
    annotationRequests.current.add(work);
    work.then(
      () => annotationRequests.current.delete(work),
      () => annotationRequests.current.delete(work),
    );
    return work;
  };

  const flushAnnotations = async () => {
    await Promise.all([...annotationRequests.current]);
    if (drafts.hasDrafts()) {
      throw new Error('仍有未保存的批注评论，草稿已保留。请保存或明确放弃草稿后重试。');
    }
  };
  const flushAnnotationsRef = useRef(flushAnnotations);
  flushAnnotationsRef.current = flushAnnotations;

  useEffect(() => {
    const update = () => setDraftTick(tick => tick + 1);
    window.addEventListener('storage', update);
    return () => window.removeEventListener('storage', update);
  }, []);

  useEffect(() => {
    if (selection || modal || popoverBlocked) setActiveHighlightId(null);
  }, [selection, modal, popoverBlocked]);

  useEffect(() => {
    try { localStorage.setItem('paperdesk-ann-follow', String(followReading)); } catch { /* ignore */ }
  }, [followReading]);

  useEffect(() => {
    if (!followReading || tab !== 'annotations' || !showNotes || readingFocus || !readingSync.primaryId) return;
    if (editingAnnotationIdsRef.current.size > 0 || annotationsListHoverRef.current || activeHighlightId) return;
    const card = annotationsContainerRef.current?.querySelector(`.annotation-card[data-annotation-id="${CSS.escape(readingSync.primaryId)}"]`);
    card?.scrollIntoView({
      block: 'nearest',
      behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    });
  }, [followReading, tab, showNotes, readingFocus, readingSync.primaryId, activeHighlightId]);

  const resetForDocument = () => {
    setAnnFilter('all');
    setAnnColor('all');
    setActiveHighlightId(null);
    setEditAnnotationRequest(null);
    setHoveredAnnotationId(null);
    setReadingSync({ visibleIds: [], primaryId: null });
  };

  const beginAnnotation = value => {
    if (!bookmarkNavigationAllowed()) return;
    try {
      const draft = drafts.newDraft(value);
      newDraftRef.current = draft;
      setComment(draft.comment);
      setColor(draft.color);
      setModal(true);
    } catch (error) {
      notify(error.message);
    }
  };

  const changeComment = value => {
    const draft = newDraftRef.current;
    if (!draft || draft.attempt) return;
    newDraftRef.current = drafts.write({ ...draft, comment: value });
    setComment(value);
  };

  const changeColor = value => {
    const draft = newDraftRef.current;
    if (!draft || draft.attempt) return;
    newDraftRef.current = drafts.write({ ...draft, color: value });
    setColor(value);
  };

  const discardNewDraft = () => {
    const draft = newDraftRef.current;
    if (draft?.generation) drafts.clear(draft);
    newDraftRef.current = null;
    setModal(false);
    setSelection(null);
    setComment('');
  };

  const restoreNewDraft = draft => {
    if (!bookmarkNavigationAllowed()) return;
    if (!current || draft.documentId !== current.id || draft.selection.page > current.pageCount) {
      notify('草稿的文献或页码不再有效，请在历史草稿中核对评论。');
      return;
    }
    rememberNavigation({ documentId: current.id, page: draft.selection.page, pdfSha256: current.pdfSha256, find: '' });
    setSourceFocus(null);
    setFocused(null);
    setFind('');
    commitPage(draft.selection.page);
    setSelection({ ...draft.selection, restored: true });
    newDraftRef.current = draft;
    setComment(draft.comment);
    setColor(draft.color);
    setModal(true);
  };

  const saveNewAnnotation = async (draft, bodyComment, bodyColor, quick) => {
    if (draft.attempt && !canRetryAnnotationAttempt(draft.attempt)) {
      notify('这份草稿已超出安全重试时限。请先核对文献中的已保存批注；草稿仍保留，确认未保存后再放弃草稿并重新批注。');
      return;
    }
    const snapshot = draft.attempt ? draft : drafts.write({
      ...draft,
      comment: bodyComment,
      color: bodyColor,
      attempt: {
        firstAttemptAt: new Date().toISOString(),
        body: {
          ...draft.selection,
          documentId: undefined,
          comment: bodyComment,
          color: bodyColor,
          requestId: draft.requestId,
        },
      },
    });
    newDraftRef.current = snapshot;
    const { documentId } = snapshot;
    setAnnotationBusy(true);
    try {
      const data = await trackAnnotation(api(`/documents/${documentId}/annotations`, {
        method: 'POST',
        body: JSON.stringify(snapshot.attempt.body),
      }));
      drafts.clear(snapshot);
      if (currentIdRef.current !== documentId) {
        notify('批注已保存到原文献。', 'success');
        return;
      }
      setAnnotations(as => [...as.filter(a => a.id !== data.annotation.id), data.annotation]);
      setModal(false);
      setSelection(null);
      setComment('');
      newDraftRef.current = null;
      if (!quick) setFocused(data.annotation.id);
      window.getSelection()?.removeAllRanges();
      if (!quick) {
        setTab('annotations');
        revealNotes();
      }
      notify(
        snapshot.selection.kind === 'region'
          ? '区域批注已保存。'
          : quick
            ? '已添加高亮，点击高亮可改色或取消。'
            : '高亮与批注已保存。',
        'success',
      );
    } catch (err) {
      // Uncertain writes retain the same request ID and body for a safe retry.
      const retained = [400, 404, 413].includes(err.status) ? drafts.write({ ...snapshot, attempt: undefined }) : snapshot;
      if (currentIdRef.current === documentId) {
        newDraftRef.current = retained;
        if (quick) {
          setSelection({ ...retained.selection, restored: true });
          setComment(retained.comment);
          setColor(retained.color);
          setModal(true);
        }
      }
      notify(`批注未确认保存，草稿已保留：${err.message}`);
    } finally {
      setAnnotationBusy(false);
    }
  };

  const quickHighlight = async (targetSelection, chosenColor) => {
    if (annotationBusy || !targetSelection || !current || targetSelection.documentId !== current.id || !bookmarkNavigationAllowed()) return;
    if (targetSelection.rects.length > 200) {
      notify('选中的内容过长，请分段添加高亮。');
      return;
    }
    try {
      const draft = drafts.newDraft(targetSelection);
      if (draft.attempt || draft.comment) {
        beginAnnotation(targetSelection);
        return;
      }
      await saveNewAnnotation(draft, '', chosenColor, true);
    } catch (error) {
      notify(error.message);
    }
  };

  const createAnnotation = async () => {
    if (annotationBusy || !selection || !current || selection.documentId !== current.id) return;
    if (selection.rects.length > 200) {
      notify('选中的内容过长，请分段添加高亮。');
      return;
    }
    try {
      await saveNewAnnotation(newDraftRef.current || drafts.newDraft(selection), comment, color, false);
    } catch (error) {
      notify(error.message);
    }
  };

  const updateAnnotation = async (documentId, id, body) => {
    try {
      const data = await trackAnnotation(api(`/documents/${documentId}/annotations/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }));
      if (currentIdRef.current === documentId) {
        setAnnotations(as => as.map(a => (a.id === id ? data.annotation : a)));
      }
      return data.annotation;
    } catch (err) {
      notify(err.message);
      throw err;
    }
  };

  const deleteAnnotation = async (documentId, id) => {
    const target = annotations.find(a => a.id === id);
    try {
      await trackAnnotation(api(`/documents/${documentId}/annotations/${id}`, { method: 'DELETE' }));
      setHistoryState(readingHistory.current.forgetAnnotation(documentId, id));
      restoreNavigationUrl();
      if (currentIdRef.current === documentId) {
        setAnnotations(as => as.filter(a => a.id !== id));
        setFocused(value => (value === id ? null : value));
        setActiveHighlightId(value => (value === id ? null : value));
        setEditAnnotationRequest(value => (value?.id === id ? null : value));
      }
      notify(isPureHighlight(target) ? '已取消高亮。' : '批注已删除。', 'success');
    } catch (err) {
      notify(err.message);
      throw err;
    }
  };

  const reloadAnnotation = async (documentId, id) => {
    const data = await api(`/documents/${documentId}?expectedLibraryId=${encodeURIComponent(libraryId)}`);
    const annotation = data.annotations.find(a => a.id === id);
    if (!annotation) throw new Error('这条批注已被删除，草稿仍保留。');
    if (currentIdRef.current === documentId) {
      setAnnotations(as => as.map(a => (a.id === id ? annotation : a)));
    }
    return annotation;
  };

  const activeHighlight = activeHighlightId ? annotations.find(a => a.id === activeHighlightId) || null : null;

  const selectPdfHighlight = useCallback(annotation => {
    if (!annotation) { setActiveHighlightId(null); return; }
    translationRef.current?.closeResult();
    setActiveHighlightId(prev => (prev === annotation.id ? null : annotation.id));
    if (!isPureHighlight(annotation) && editingAnnotationIdsRef.current.size === 0) {
      requestAnimationFrame(() => {
        const card = annotationsContainerRef.current?.querySelector(`.annotation-card[data-annotation-id="${CSS.escape(annotation.id)}"]`);
        card?.scrollIntoView({
          block: 'nearest',
          behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        });
      });
    }
  }, [translationRef]);

  const handleReadingSync = useCallback(next => { setReadingSync(next); }, []);

  const handleAnnotationEditingChange = useCallback((id, isEditing) => {
    if (isEditing) editingAnnotationIdsRef.current.add(id);
    else editingAnnotationIdsRef.current.delete(id);
  }, []);

  const revealAnnotationInSidebar = annotation => {
    if (!annotation) return;
    setActiveHighlightId(null);
    setAnnColor('all');
    if (annFilter === 'highlights' || (annFilter === 'region' && annotation.kind !== 'region') || (annFilter === 'page' && annotation.page !== page)) {
      setAnnFilter('all');
    }
    setTab('annotations');
    revealNotes();
    setFocused(annotation.id);
    requestAnimationFrame(() => {
      const card = annotationsContainerRef.current?.querySelector(`.annotation-card[data-annotation-id="${CSS.escape(annotation.id)}"]`);
      card?.scrollIntoView({
        block: 'center',
        behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    });
  };

  const recolorHighlight = async (annotation, nextColor) => {
    if (highlightActionBusy || !annotation || annotation.color === nextColor) return;
    setHighlightActionBusy(true);
    try {
      await updateAnnotation(annotation.documentId, annotation.id, {
        color: nextColor,
        expectedAnnotationUpdatedAt: annotation.updatedAt,
      });
    } catch { /* error notified in updateAnnotation */ }
    finally { setHighlightActionBusy(false); }
  };

  const removeHighlightFromPopover = async annotation => {
    if (highlightActionBusy || !annotation) return;
    setHighlightActionBusy(true);
    try {
      await deleteAnnotation(annotation.documentId, annotation.id);
      const draft = drafts.edit(annotation);
      if (draft) drafts.clear(draft);
    } catch { /* error notified in deleteAnnotation */ }
    finally { setHighlightActionBusy(false); }
  };

  const openAnnotationEditorFromPopover = annotation => {
    if (!annotation) return;
    setActiveHighlightId(null);
    setAnnColor('all');
    if (annFilter === 'highlights' || (annFilter === 'region' && annotation.kind !== 'region') || (annFilter === 'page' && annotation.page !== page)) {
      setAnnFilter('all');
    }
    setTab('annotations');
    revealNotes();
    setEditAnnotationRequest(prev => ({ id: annotation.id, tick: (prev?.tick || 0) + 1 }));
  };

  const currentDrafts = current ? drafts.list(current.id) : [];
  const historicalDrafts = current ? drafts.history(current.id) : [];
  const annotatedItems = annotations.filter(a => !isPureHighlight(a) || Boolean(drafts.edit(a)) || editAnnotationRequest?.id === a.id);
  const pureHighlightItems = annotations.filter(a => isPureHighlight(a) && !drafts.edit(a) && editAnnotationRequest?.id !== a.id);

  return {
    annotations, setAnnotations,
    modal, setModal,
    comment, color,
    annotationBusy,
    focused, setFocused,
    focusTick, setFocusTick,
    annFilter, setAnnFilter,
    annColor, setAnnColor,
    activeHighlightId, setActiveHighlightId,
    activeHighlight,
    highlightActionBusy,
    editAnnotationRequest, setEditAnnotationRequest,
    hoveredAnnotationId, setHoveredAnnotationId,
    readingSync,
    followReading, setFollowReading,
    drafts,
    newDraftRef,
    annotationRequests,
    flushAnnotations,
    flushAnnotationsRef,
    annotationsContainerRef,
    annotationsListHoverRef,
    currentDrafts,
    historicalDrafts,
    annotatedItems,
    pureHighlightItems,
    resetForDocument,
    beginAnnotation,
    changeComment,
    changeColor,
    discardNewDraft,
    restoreNewDraft,
    quickHighlight,
    createAnnotation,
    updateAnnotation,
    deleteAnnotation,
    reloadAnnotation,
    selectPdfHighlight,
    handleReadingSync,
    handleAnnotationEditingChange,
    revealAnnotationInSidebar,
    recolorHighlight,
    removeHighlightFromPopover,
    openAnnotationEditorFromPopover,
  };
}
