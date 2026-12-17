import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Languages, X, LoaderCircle, Copy, ExternalLink, History, Check, Trash2, ChevronDown, ChevronUp, RotateCcw, Settings2 } from 'lucide-react';
import { api } from './api.js';
import './translation.css';
import { hasConfirmedTranslationProfile } from './translation-profile.mjs';
import { computeTranslationPopoverPosition, selectionAnchorBox } from './translation-popover-position.mjs';
import {
  clearTranslationHistoryForDocument,
  readTranslationHistory,
  recordTranslationHistory,
  removeTranslationHistoryItem,
  saveTranslationHistory,
} from './translation-history.mjs';

const ALLOWANCE = { standard: 50000, advanced: 1000000 };
const keyOf = selection => selection?.kind !== 'region' && selection?.quote ? JSON.stringify([selection.documentId, selection.page, selection.quote]) : selection?.kind === 'region' ? 'region' : '';
const PROVIDERS = { baidu: '百度翻译', azure: 'Azure Translator', deepl: 'DeepL', 'openai-compatible': '自定义（OpenAI 兼容）' };
const PROVIDER_SHORT = { baidu: '百度', azure: 'Azure', deepl: 'DeepL', 'openai-compatible': '自定义' };
const DEEPL_FREE = 'https://api-free.deepl.com/v2/translate';
const DEEPL_PRO = 'https://api.deepl.com/v2/translate';
const defaults = (provider = 'baidu') => ({ provider, appId: '', apiKey: '', tier: 'standard', monthlyLimit: provider === 'azure' ? '2000000' : '50000', endpoint: provider === 'azure' ? 'https://api.cognitive.microsofttranslator.com/translate' : '', deeplEndpoint: '', region: '', model: '' });
function formFrom(settings) {
  const form = defaults(settings.provider);
  const endpoint = settings.endpoint || form.endpoint;
  let deeplEndpoint = '';
  if (settings.provider === 'deepl' && endpoint && !settings.automaticEndpoint) {
    deeplEndpoint = [DEEPL_FREE, DEEPL_PRO].includes(endpoint) ? endpoint : 'custom';
  }
  return { ...form, tier: settings.tier, monthlyLimit: String(settings.monthlyLimit),
    endpoint: settings.provider === 'deepl' && deeplEndpoint !== 'custom' ? '' : endpoint,
    deeplEndpoint, region: settings.region || '', model: settings.model || '' };
}
const limitFor = form => form.provider === 'baidu' ? ALLOWANCE[form.tier] : 10000000;
const blankForm = defaults();

const Translation = forwardRef(function Translation({
  libraryId,
  documentId,
  documentTitle,
  page,
  selection,
  overlaySlot,
  onJumpPage,
  onModalChange,
  onResultChange,
  onAnchorChange,
  onHistoryStateChange,
}, ref) {
  const [activeProvider, setActiveProvider] = useState('baidu');
  const [settings, setSettings] = useState(null), [settingsOpen, setSettingsOpen] = useState(false);
  const [form, setForm] = useState(blankForm), [settingsBusy, setSettingsBusy] = useState(false), [settingsError, setSettingsError] = useState(''), [settingsStatus, setSettingsStatus] = useState(''), [confirmClear, setConfirmClear] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const testVersion = useRef(0), testController = useRef(null);
  const testing = testResult?.state === 'loading';

  const [result, setResult] = useState(null);
  const [target, setTarget] = useState('zh');
  const [sourceExpanded, setSourceExpanded] = useState(false);
  const [copyStatus, setCopyStatus] = useState(''), [copyBusy, setCopyBusy] = useState(false);
  const [popoverPos, setPopoverPos] = useState(null);

  const [history, setHistory] = useState([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);
  const [expandedHistoryId, setExpandedHistoryId] = useState(null);
  const [copiedHistoryId, setCopiedHistoryId] = useState(null);
  const loadedHistoryScope = useRef(null);
  const copyTimer = useRef(null), historyCopyTimer = useRef(null);

  const opener = useRef(null), sending = useRef(false), resultCard = useRef(null), historyCard = useRef(null);
  const dialog = useRef(null), resultField = useRef(null), settingsVersion = useRef(0), requestVersion = useRef(0), controller = useRef(null), active = useRef(null), mounted = useRef(true), copying = useRef(false);
  const selectionKey = keyOf(selection), context = useRef({ documentId, documentTitle, page, selectionKey });
  context.current = { documentId, documentTitle, page, selectionKey };

  const docHistory = useMemo(
    () => (documentId ? history.filter(item => item.documentId === documentId) : []),
    [history, documentId],
  );

  useEffect(() => {
    if (!libraryId || loadedHistoryScope.current === libraryId) return;
    loadedHistoryScope.current = libraryId;
    const stored = readTranslationHistory(window.localStorage, libraryId);
    setHistory(previous => {
      let merged = stored;
      for (let index = previous.length - 1; index >= 0; index--) {
        merged = recordTranslationHistory(merged, previous[index]);
      }
      return merged;
    });
  }, [libraryId]);

  useEffect(() => {
    if (!libraryId || loadedHistoryScope.current !== libraryId) return;
    saveTranslationHistory(window.localStorage, libraryId, history);
  }, [libraryId, history]);

  useEffect(() => {
    setConfirmClearHistory(false);
    setExpandedHistoryId(null);
  }, [documentId]);

  useEffect(() => {
    onHistoryStateChange?.({ open: historyOpen, count: docHistory.length });
  }, [historyOpen, docHistory.length, onHistoryStateChange]);

  const closeResult = useCallback((restoreFocus = false) => {
    if (restoreFocus) {
      requestAnimationFrame(() => (window.document.querySelector('.translation-action') || window.document.querySelector('.reader'))?.focus({ preventScroll: true }));
    }
    sending.current = false;
    ++requestVersion.current;
    controller.current?.abort();
    active.current = null;
    setResult(null);
    setSourceExpanded(false);
    setCopyStatus('');
    setPopoverPos(null);
  }, []);

  const clearTest = () => { ++testVersion.current; testController.current?.abort(); testController.current = null; setTestResult(null); };
  const updateForm = update => { clearTest(); setForm(update); };
  const closeSettings = () => { clearTest(); ++settingsVersion.current; setSettingsOpen(false); setForm(value => ({ ...value, appId: '', apiKey: '' })); setConfirmClear(false); setSettingsBusy(false); onModalChange(false); };
  const loadProfile = async provider => {
    clearTest();
    const version = ++settingsVersion.current;
    setForm(defaults(provider)); setSettings(null); setSettingsError(''); setSettingsStatus(''); setConfirmClear(false); setSettingsBusy(true);
    try {
      const data = await api(`/translation/settings${provider ? `?provider=${encodeURIComponent(provider)}` : ''}`);
      if (!mounted.current || version !== settingsVersion.current) return;
      setSettings(data.settings); setActiveProvider(data.settings.activeProvider); setForm(formFrom(data.settings));
    } catch (error) { if (mounted.current && version === settingsVersion.current) setSettingsError(error.message); }
    finally { if (mounted.current && version === settingsVersion.current) setSettingsBusy(false); }
  };
  const openSettings = () => {
    opener.current = window.document.activeElement;
    setSettingsOpen(true); onModalChange(true); void loadProfile();
  };
  const toggleHistory = () => setHistoryOpen(value => !value);

  const stillCurrent = (version, snapshot) => mounted.current
    && version === requestVersion.current
    && context.current.documentId === snapshot.documentId
    && context.current.page === snapshot.page
    && (!context.current.selectionKey || context.current.selectionKey === keyOf(snapshot));

  const translate = async (snapshot, requestedTo = target) => {
    if (!snapshot?.quote || snapshot.kind === 'region' || snapshot.documentId !== context.current.documentId || snapshot.page !== context.current.page) return;
    const to = requestedTo === 'en' ? 'en' : 'zh';
    const frozen = {
      documentId: snapshot.documentId,
      page: snapshot.page,
      quote: snapshot.quote,
      rects: Array.isArray(snapshot.rects) ? snapshot.rects : [],
    };
    const sameQuote = keyOf(active.current) === keyOf(frozen);
    const version = ++requestVersion.current;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    active.current = frozen;
    sending.current = true;
    setCopyStatus('');
    setSourceExpanded(false);
    setResult(previous => ({
      snapshot: frozen,
      state: 'loading',
      to,
      profile: previous?.profile,
      translation: keyOf(previous?.snapshot) === keyOf(frozen) ? previous.translation : undefined,
    }));
    try {
      const settingsData = await api('/translation/settings', { signal: abort.signal });
      if (!stillCurrent(version, frozen)) return;
      const profile = settingsData.settings;
      setActiveProvider(profile.activeProvider);
      if (!hasConfirmedTranslationProfile(profile)) {
        setResult(previous => ({
          snapshot: frozen,
          state: 'unconfigured',
          to,
          profile,
          translation: previous?.translation,
        }));
        return;
      }
      setResult(previous => ({
        snapshot: frozen,
        state: 'loading',
        to,
        profile,
        translation: previous?.translation,
      }));
      const data = await api('/translation', {
        method: 'POST',
        body: JSON.stringify({ text: frozen.quote, from: 'auto', to, expectedRevision: profile.revision }),
        signal: abort.signal,
      });
      if (!stillCurrent(version, frozen)) return;
      setSettings(previous => previous?.provider === data.settings.provider ? data.settings : previous);
      setActiveProvider(data.settings.activeProvider);
      setResult({
        snapshot: frozen,
        state: 'ready',
        to,
        profile: data.settings,
        translation: data.translation,
      });
      setHistory(previous => recordTranslationHistory(previous, {
        id: `${frozen.documentId}:${frozen.page}:${to}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`,
        documentId: frozen.documentId,
        documentTitle: context.current.documentTitle || '',
        page: frozen.page,
        quote: frozen.quote,
        translatedText: data.translation.translatedText,
        from: data.translation.from || 'auto',
        to,
        provider: data.translation.provider || profile.provider,
        cached: Boolean(data.translation.cached),
        createdAt: Date.now(),
      }));
    } catch (error) {
      if (error.name !== 'AbortError' && stillCurrent(version, frozen)) {
        setSourceExpanded(true);
        setResult(previous => ({
          snapshot: frozen,
          state: 'error',
          to,
          error: error.message,
          profile: previous?.profile,
          translation: previous?.translation,
        }));
      }
    } finally {
      if (version === requestVersion.current) sending.current = false;
    }
  };

  useImperativeHandle(ref, () => ({ openSettings, translate, closeResult, toggleHistory }));

  const resultVisible = Boolean(result && result.snapshot.documentId === documentId && result.snapshot.page === page);
  useEffect(() => {
    onResultChange?.(resultVisible);
    if (resultVisible) resultCard.current?.focus({ preventScroll: true });
  }, [resultVisible, onResultChange]);

  useEffect(() => {
    if (historyOpen) historyCard.current?.focus({ preventScroll: true });
  }, [historyOpen]);

  useEffect(() => {
    if (resultVisible && result?.snapshot?.rects?.length) {
      onAnchorChange?.({ documentId: result.snapshot.documentId, page: result.snapshot.page, rects: result.snapshot.rects });
    } else {
      onAnchorChange?.(null);
    }
    return () => onAnchorChange?.(null);
  }, [resultVisible, result?.snapshot, onAnchorChange]);

  useEffect(() => {
    const snapshot = active.current;
    // Controls in this popover may clear the browser's DOM selection. A new PDF
    // selection, page, or book invalidates the snapshot; reading the result does not.
    if (snapshot && (documentId !== snapshot.documentId || page !== snapshot.page || (selectionKey && selectionKey !== keyOf(snapshot)))) closeResult();
  }, [documentId, page, selectionKey, closeResult]);

  // Dismiss inline popover when clicking directly on the PDF surface outside the popover.
  useEffect(() => {
    if (!resultVisible || settingsOpen) return;
    const dismiss = event => {
      if (event.target.closest?.('.translation-card, .translation-history-window, .translation-history-pill, .translation-dialog, .selection-bar')) return;
      if (event.target.closest?.('.pdf-scroll')) closeResult(false);
    };
    window.document.addEventListener('pointerdown', dismiss);
    return () => window.document.removeEventListener('pointerdown', dismiss);
  }, [resultVisible, settingsOpen, closeResult]);

  const computePopover = useCallback(() => {
    const snapshot = active.current;
    if (!snapshot) return;
    const paper = window.document.querySelector(`.reader .pdf-paper[data-page="${snapshot.page}"]`);
    const scroller = window.document.querySelector('.reader .pdf-scroll');
    const anchorRect = selectionAnchorBox(paper?.getBoundingClientRect(), snapshot.rects);
    const containerRect = scroller?.getBoundingClientRect() || null;
    const cardHeight = resultCard.current?.offsetHeight || 136;
    const next = computeTranslationPopoverPosition({
      anchorRect,
      containerRect,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      cardHeight,
      quoteLength: snapshot.quote.length,
    });
    setPopoverPos(previous => (
      previous && previous.left === next.left && previous.top === next.top
      && previous.width === next.width && previous.maxHeight === next.maxHeight
      && previous.placement === next.placement && previous.arrowLeft === next.arrowLeft
        ? previous
        : next
    ));
  }, []);

  useLayoutEffect(() => {
    if (!resultVisible) return;
    computePopover();
  }, [resultVisible, result?.state, result?.translation?.translatedText, result?.error, sourceExpanded, computePopover]);

  useEffect(() => {
    if (!resultVisible) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => { frame = 0; computePopover(); });
    };
    const scroller = window.document.querySelector('.reader .pdf-scroll');
    scroller?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', computePopover);
    const cardObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    if (cardObserver && resultCard.current) cardObserver.observe(resultCard.current);
    if (cardObserver && scroller) cardObserver.observe(scroller);
    return () => {
      cancelAnimationFrame(frame);
      scroller?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', computePopover);
      cardObserver?.disconnect();
    };
  }, [resultVisible, computePopover]);

  useEffect(() => {
    if (!settingsOpen) return;
    dialog.current?.showModal();
    return () => { if (opener.current?.isConnected) opener.current.focus({ preventScroll: true }); };
  }, [settingsOpen]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++requestVersion.current; ++settingsVersion.current;
      controller.current?.abort();
      ++testVersion.current; testController.current?.abort();
      clearTimeout(copyTimer.current); clearTimeout(historyCopyTimer.current);
    };
  }, []);

  const candidateBody = () => {
    const monthlyLimit = Number(form.monthlyLimit);
    if (!form.monthlyLimit.trim() || !Number.isSafeInteger(monthlyLimit) || monthlyLimit < 0 || monthlyLimit > limitFor(form)) throw new Error('请输入允许范围内的整数上限，0 表示暂停发送。');
    const body = { provider: form.provider, monthlyLimit };
    if (form.provider === 'baidu') { body.tier = form.tier; if (form.appId.trim()) body.appId = form.appId.trim(); }
    else {
      body.endpoint = form.provider === 'deepl' && form.deeplEndpoint !== 'custom' ? form.deeplEndpoint : form.endpoint.trim();
      if (form.provider === 'azure') body.region = form.region.trim();
      if (form.provider === 'openai-compatible') body.model = form.model.trim();
    }
    if (form.apiKey.trim()) body.apiKey = form.apiKey.trim();
    return body;
  };
  const testTranslation = async () => {
    if (settingsBusy || testController.current || !dialog.current?.querySelector('form').reportValidity()) return;
    let body;
    try { body = candidateBody(); }
    catch (error) { setTestResult({ state: 'error', error: error.message }); return; }
    const version = ++testVersion.current, abort = new AbortController();
    testController.current = abort;
    setTestResult({ state: 'loading' }); setSettingsError(''); setSettingsStatus('');
    try {
      const data = await api('/translation/test', { method: 'POST', body: JSON.stringify(body), signal: abort.signal });
      if (mounted.current && version === testVersion.current) setTestResult({ state: 'ready', ...data.test });
    } catch (error) {
      if (error.name !== 'AbortError' && mounted.current && version === testVersion.current) setTestResult({ state: 'error', error: error.message });
    } finally { if (version === testVersion.current) testController.current = null; }
  };
  const saveSettings = async event => {
    event.preventDefault(); if (settingsBusy || testController.current) return;
    let body;
    try { body = candidateBody(); }
    catch (error) { setSettingsError(error.message); return; }
    clearTest();
    const version = ++settingsVersion.current;
    setSettingsBusy(true); setSettingsError(''); setSettingsStatus('');
    try {
      const data = await api('/translation/settings', { method: 'PUT', body: JSON.stringify(body) });
      if (!mounted.current || version !== settingsVersion.current) return;
      setSettings(data.settings); setActiveProvider(data.settings.activeProvider); setForm(formFrom(data.settings)); setSettingsStatus('翻译设置已保存。'); setConfirmClear(false);
    } catch (error) { if (mounted.current && version === settingsVersion.current) setSettingsError(error.message); }
    finally { if (mounted.current && version === settingsVersion.current) setSettingsBusy(false); }
  };
  const clearSettings = async () => {
    if (settingsBusy || testController.current) return;
    clearTest();
    const version = ++settingsVersion.current; setSettingsBusy(true); setSettingsError(''); setSettingsStatus('');
    try {
      const data = await api(`/translation/settings?provider=${encodeURIComponent(form.provider)}`, { method: 'DELETE' });
      if (!mounted.current || version !== settingsVersion.current) return;
      setSettings(data.settings); setActiveProvider(data.settings.activeProvider); setForm(formFrom(data.settings)); setConfirmClear(false); setSettingsStatus('已清除保存的翻译密钥。');
    } catch (error) { if (mounted.current && version === settingsVersion.current) setSettingsError(error.message); }
    finally { if (mounted.current && version === settingsVersion.current) setSettingsBusy(false); }
  };
  const copyResult = async () => {
    if (copying.current || result?.state !== 'ready') return;
    const version = requestVersion.current, text = result.translation.translatedText;
    copying.current = true; setCopyBusy(true); setCopyStatus('');
    try {
      await navigator.clipboard.writeText(text);
      if (version === requestVersion.current && mounted.current) {
        setCopyStatus('已复制');
        clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => { if (mounted.current) setCopyStatus(''); }, 2200);
      }
    } catch {
      if (version === requestVersion.current && mounted.current) {
        const node = resultField.current;
        if (node) {
          node.focus();
          const range = window.document.createRange();
          range.selectNodeContents(node);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
        setCopyStatus('已选中译文，请手动复制');
      }
    } finally { copying.current = false; if (mounted.current) setCopyBusy(false); }
  };

  const copyHistoryItem = async item => {
    try {
      await navigator.clipboard.writeText(item.translatedText);
      if (!mounted.current) return;
      setCopiedHistoryId(item.id);
      clearTimeout(historyCopyTimer.current);
      historyCopyTimer.current = setTimeout(() => { if (mounted.current) setCopiedHistoryId(null); }, 1800);
    } catch {
      // Ignore clipboard failures silently in background list.
    }
  };

  const changeTarget = nextTarget => {
    setTarget(nextTarget);
    if (result && result.state !== 'loading' && result.state !== 'unconfigured' && result.to !== nextTarget) {
      void translate(result.snapshot, nextTarget);
    }
  };

  const providerId = result?.profile?.provider || result?.translation?.provider || activeProvider;
  const providerLabel = PROVIDERS[providerId] || '翻译服务';
  const showSource = sourceExpanded;

  const inlineStyle = popoverPos ? {
    '--popover-left': `${popoverPos.left}px`,
    '--popover-width': `${popoverPos.width}px`,
    top: `${popoverPos.top}px`,
    maxHeight: `${popoverPos.maxHeight}px`,
    '--arrow-left': popoverPos.arrowLeft !== null ? `${popoverPos.arrowLeft}px` : undefined,
  } : undefined;

  const historyDock = documentId ? (
    <div className={`translation-history-dock ${historyOpen ? 'is-open' : ''}`}>
      {!historyOpen ? (
        docHistory.length > 0 && (
          <button
            type="button"
            className="translation-history-pill"
            aria-label={`展开翻译历史（${docHistory.length} 条）`}
            aria-expanded="false"
            onClick={() => setHistoryOpen(true)}
          >
            <History size={13} />
            <span>译文历史</span>
            <span className="translation-history-count">{docHistory.length}</span>
          </button>
        )
      ) : (
        <aside
          ref={historyCard}
          tabIndex={-1}
          className="translation-history-window"
          role="region"
          aria-label="翻译历史"
          onKeyDown={event => {
            if (event.key === 'Escape' && !settingsOpen) {
              event.preventDefault();
              event.stopPropagation();
              setHistoryOpen(false);
            }
          }}
        >
          <div className="translation-history-header">
            <div className="translation-history-title">
              <History size={13} />
              <span>翻译历史</span>
              <span className="translation-history-count">{docHistory.length}</span>
            </div>
            <div className="translation-history-header-actions">
              {docHistory.length > 0 && (
                confirmClearHistory ? (
                  <span className="translation-history-clear-confirm">
                    <button
                      type="button"
                      className="translation-mini-btn danger"
                      onClick={() => {
                        setHistory(previous => clearTranslationHistoryForDocument(previous, documentId));
                        setConfirmClearHistory(false);
                      }}
                    >确认清空</button>
                    <button type="button" className="translation-mini-btn" onClick={() => setConfirmClearHistory(false)}>取消</button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="translation-mini-btn"
                    aria-label="清空翻译历史"
                    title="清空本篇翻译历史"
                    onClick={() => setConfirmClearHistory(true)}
                  >清空</button>
                )
              )}
              <button
                type="button"
                className="icon-button small"
                aria-label="收起翻译历史"
                title="收起翻译历史（Esc）"
                onClick={() => setHistoryOpen(false)}
              ><X size={14} /></button>
            </div>
          </div>
          <div className="translation-history-list">
            {docHistory.length === 0 ? (
              <p className="translation-history-empty">划词后点「翻译」，译文会自动记录在这里。</p>
            ) : docHistory.map(item => {
              const expanded = expandedHistoryId === item.id;
              return (
                <article key={item.id} className={`translation-history-item ${expanded ? 'is-expanded' : ''}`}>
                  <div className="translation-history-meta">
                    <button
                      type="button"
                      className="translation-history-page"
                      title={`跳转到第 ${item.page} 页`}
                      onClick={() => onJumpPage?.(item.page)}
                    >P.{item.page}</button>
                    <span className="translation-history-tag">{item.to === 'en' ? '→EN' : '→中'}</span>
                    {item.provider && <span className="translation-history-provider">{PROVIDER_SHORT[item.provider] || item.provider}</span>}
                    <div className="translation-history-item-actions">
                      <button
                        type="button"
                        className="icon-button small"
                        aria-label="复制历史译文"
                        title="复制译文"
                        onClick={() => void copyHistoryItem(item)}
                      >{copiedHistoryId === item.id ? <Check size={12} /> : <Copy size={12} />}</button>
                      <button
                        type="button"
                        className="icon-button small"
                        aria-label="删除历史记录"
                        title="删除该条记录"
                        onClick={() => setHistory(previous => removeTranslationHistoryItem(previous, item.id))}
                      ><Trash2 size={12} /></button>
                    </div>
                  </div>
                  <div
                    className="translation-history-content"
                    onClick={() => setExpandedHistoryId(value => value === item.id ? null : item.id)}
                    title={expanded ? '点击收起' : '点击展开全文'}
                  >
                    <p className="translation-history-quote">{item.quote}</p>
                    <p className="translation-history-translated">{item.translatedText}</p>
                  </div>
                </article>
              );
            })}
          </div>
        </aside>
      )}
    </div>
  ) : null;

  return <>
    {settingsOpen && <dialog ref={dialog} className="translation-dialog" aria-label="翻译设置" aria-modal="true" onKeyDown={event => { if (event.key !== 'Tab') return; const controls = [...event.currentTarget.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled)')]; const first = controls[0], last = controls.at(-1); if (event.shiftKey && window.document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && window.document.activeElement === last) { event.preventDefault(); first?.focus(); } }} onCancel={event => { event.preventDefault(); closeSettings(); }}>
      <form onSubmit={saveSettings}>
        <div className="translation-heading"><h2><Languages size={19}/> 翻译设置</h2><button type="button" className="icon-button" aria-label="关闭翻译设置" onClick={closeSettings}><X size={19}/></button></div>
        <p className="translation-intro">使用你自己的翻译 API。只有你点击「翻译」时，选中的文字才发送给当前启用的服务，无需 Codex，也不会自动写入笔记。</p>
        <label>翻译服务<select autoFocus aria-label="翻译服务" value={form.provider} disabled={settingsBusy} onChange={event => void loadProfile(event.target.value)}>{Object.entries(PROVIDERS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <p className="translation-help">当前启用：{PROVIDERS[activeProvider] || '尚未配置'}。保存设置后启用所选服务；查看其他服务不会切换正在使用的配置。</p>
        {form.provider === 'baidu' && <a className="translation-provider-link" href="https://fanyi-api.baidu.com/access/0/1" target="_blank" rel="noopener noreferrer">百度翻译开放平台 <ExternalLink size={13}/></a>}
        <p className="translation-account" role="status">{settingsBusy && !settings ? '正在读取设置…' : settings?.configured ? `${PROVIDERS[form.provider]} · 已配置${form.provider === 'baidu' ? ` · APP ID ${settings.appIdHint}` : ' · 已保存密钥'}` : '尚未配置翻译账号'}</p>
        <div className={form.provider === 'baidu' ? 'translation-form-grid' : ''}>{form.provider === 'baidu' && <label>APP ID<input aria-label="百度 APP ID" autoComplete="off" spellCheck="false" value={form.appId} onChange={event => updateForm(value => ({ ...value, appId: event.target.value }))} placeholder={settings?.configured ? '留空保留当前账号' : '填写百度 APP ID'} disabled={settingsBusy}/></label>}<label>API Key<input type="password" aria-label="翻译 API Key" autoComplete="new-password" value={form.apiKey} onChange={event => updateForm(value => ({ ...value, apiKey: event.target.value }))} placeholder={settings?.configured ? '留空保留该服务的已存密钥' : '填写该服务的 API Key'} disabled={settingsBusy}/></label></div>
        {form.provider === 'baidu' ? <><label>百度账号版本<select aria-label="百度账号版本" value={form.tier} disabled={settingsBusy} onChange={event => { const tier = event.target.value; updateForm(value => ({ ...value, tier, monthlyLimit: String(value.monthlyLimit.trim() && Number.isSafeInteger(Number(value.monthlyLimit)) && Number(value.monthlyLimit) >= 0 ? Math.min(Number(value.monthlyLimit), ALLOWANCE[tier]) : ALLOWANCE[tier]) })); }}><option value="standard">标准版 · 每月 5 万字符</option><option value="advanced">高级版 · 每月 100 万字符</option></select></label><p className="translation-help">按百度已开通的版本选择；此处不会为账号升级。</p></> : <>
          {form.provider === 'deepl' && <label>DeepL 接口<select aria-label="DeepL 接口" value={form.deeplEndpoint} disabled={settingsBusy} onChange={event => updateForm(value => ({ ...value, deeplEndpoint: event.target.value }))}><option value="">按密钥类型自动选择</option><option value={DEEPL_FREE}>API Free · api-free.deepl.com</option><option value={DEEPL_PRO}>API · api.deepl.com</option><option value="custom">自定义请求地址</option></select></label>}
          {(form.provider !== 'deepl' || form.deeplEndpoint === 'custom') && <label>{form.provider === 'deepl' ? '自定义请求地址' : '完整 API 地址'}<input type="url" autoComplete="off" spellCheck="false" value={form.endpoint} placeholder={form.provider === 'deepl' ? 'https://your-service.example/v2/translate' : form.provider === 'azure' ? 'https://api.cognitive.microsofttranslator.com/translate' : 'https://api.openai.com/v1/chat/completions'} required={form.provider !== 'azure'} disabled={settingsBusy} onChange={event => updateForm(value => ({ ...value, endpoint: event.target.value }))}/></label>}
          {form.provider === 'azure' && <label>Azure 区域（可选）<input aria-label="Azure 区域" value={form.region} disabled={settingsBusy} placeholder="与 Azure 资源一致，例如 eastasia" onChange={event => updateForm(value => ({ ...value, region: event.target.value }))}/></label>}
          {form.provider === 'openai-compatible' && <label>模型名称<input aria-label="模型名称" value={form.model} disabled={settingsBusy} required placeholder="填写该服务实际提供的模型名称" onChange={event => updateForm(value => ({ ...value, model: event.target.value }))}/></label>}
          {form.provider === 'openai-compatible' && <p className="translation-help">使用 OpenAI 官方密钥时，填写 https://api.openai.com/v1/chat/completions 和项目已开通的模型名称。</p>}
          {(form.provider !== 'deepl' || form.deeplEndpoint === 'custom') && <p className="translation-help">{form.provider === 'deepl' ? '该地址须兼容 DeepL 翻译 API。' : ''}远程接口须使用 HTTPS。{form.provider !== 'azure' ? '本机地址可用 HTTP。' : ''}更换主机、端口或协议时，请填写对应密钥。</p>}
        </>}
        <label>本机月度上限（字符）<input type="number" aria-label="本机月度上限" inputMode="numeric" min="0" max={limitFor(form)} step="1" value={form.monthlyLimit} disabled={settingsBusy} onChange={event => updateForm(value => ({ ...value, monthlyLimit: event.target.value }))}/></label>
        {settings && <div className="translation-usage"><strong>本机用量估算 · {settings.month}</strong><span>已用 {settings.usedCharacters.toLocaleString()} 字符 · 本机剩余 {settings.remainingCharacters.toLocaleString()} 字符</span><span>单次最多 {settings.maxCharacters.toLocaleString()} 字符 / {settings.maxBytes.toLocaleString()} 字节，不会截断选文。</span></div>}
        <p className="translation-help">{form.provider === 'baidu' ? '额度可能被 XiReader 之外的调用共用，实际用量与费用以百度控制台为准。' : form.provider === 'azure' ? '每月 200 万免费字符仅适用于实际开通的 Azure F0 资源，其他资源按服务价格计费。' : form.provider === 'deepl' ? 'DeepL Developer 的 100 万字符是总试用额度，不是每月额度；请以账号控制台为准。' : '此入口只支持 OpenAI 兼容的 chat/completions 协议。费用取决于服务与模型，字符数不能换算为 token 或费用。'} 本机上限只约束这里的请求，不代表免费额度，设为 0 可暂停发送。</p>
        {settingsError && <p className="translation-error" role="alert">{settingsError}</p>}{settingsStatus && <p className="translation-status" role="status">{settingsStatus}</p>}
        {confirmClear && <div className="translation-clear-confirm"><p>清除本机保存的 {PROVIDERS[form.provider]} 账号和密钥？其他服务、文献与笔记不受影响。</p><button type="button" className="text-button" disabled={settingsBusy} onClick={() => setConfirmClear(false)}>取消</button><button type="button" className="text-button danger" disabled={settingsBusy || testing} onClick={clearSettings}>确认清除密钥</button></div>}
        <p className="translation-help translation-test-help">测试仅发送固定示例，会使用少量接口额度；测试不会保存或切换配置。</p>
        {testResult && <section className="translation-test-result" aria-label="翻译测试结果">
          {testing ? <p className="translation-status" role="status"><LoaderCircle size={15} className="spin"/> 正在测试翻译…</p> : testResult.state === 'error' ? <p className="translation-error" role="alert">测试失败：{testResult.error}</p> : <><p className="translation-status" role="status">测试成功 · {PROVIDERS[testResult.provider]} · {testResult.elapsedMs} ms</p><label>测试原文<textarea aria-label="测试原文" readOnly value={testResult.sourceText}/></label><label>测试译文<textarea aria-label="测试译文" readOnly value={testResult.translatedText}/></label></>}
        </section>}
        <div className="translation-actions translation-settings-actions"><button type="button" className="text-button danger" disabled={!settings?.configured || settingsBusy || testing} onClick={() => setConfirmClear(true)}>清除已存密钥</button><div className="translation-settings-submit"><button type="button" className="secondary-button" disabled={settingsBusy || testing} onClick={testTranslation}>{testing ? <LoaderCircle size={15} className="spin"/> : null} 测试翻译</button><button className="primary-button" disabled={settingsBusy || testing}>{settingsBusy ? <LoaderCircle size={15} className="spin"/> : null} 保存翻译设置</button></div></div>
      </form>
    </dialog>}

    {resultVisible && (
      <section
        ref={resultCard}
        tabIndex={-1}
        className={`translation-card translation-inline-popover ${popoverPos?.arrowLeft !== null && popoverPos?.arrowLeft !== undefined ? 'has-arrow' : ''}`}
        data-placement={popoverPos?.placement || 'fallback'}
        style={inlineStyle}
        role="region"
        aria-label="选文翻译"
        onKeyDown={event => {
          if (event.key === 'Escape' && !settingsOpen) {
            event.preventDefault();
            event.stopPropagation();
            closeResult(true);
          }
        }}
      >
        <div className="translation-popover-bar">
          <div className="translation-popover-left">
            <select
              className="translation-inline-select"
              aria-label="翻译目标语言"
              disabled={result.state === 'loading'}
              value={target}
              onChange={event => changeTarget(event.target.value)}
            >
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
            <span className="translation-popover-meta" title={result.profile?.endpoint ? `${providerLabel}（${result.profile.endpoint}）` : providerLabel}>
              {providerLabel}
              {result.state === 'ready' && (result.translation.cached ? ' · 缓存' : ` · ${result.translation.characters}字`)}
            </span>
          </div>
          <div className="translation-popover-controls">
            <button
              type="button"
              className={`translation-mini-btn ${showSource ? 'active' : ''}`}
              aria-expanded={showSource}
              aria-label={showSource ? '收起原文' : '查看原文'}
              title={showSource ? '收起原文' : '查看原文'}
              onClick={() => setSourceExpanded(value => !value)}
            >原文 {showSource ? <ChevronUp size={11} /> : <ChevronDown size={11} />}</button>
            {result.state === 'ready' && (
              <button
                type="button"
                className="icon-button small"
                aria-label="复制译文"
                title={copyStatus || '复制译文'}
                disabled={copyBusy}
                onClick={() => void copyResult()}
              >{copyStatus === '已复制' ? <Check size={13} /> : <Copy size={13} />}</button>
            )}
            <button
              type="button"
              className={`icon-button small translation-popover-history-btn ${historyOpen ? 'active' : ''}`}
              aria-label={historyOpen ? '收起历史窗口' : '查看翻译历史'}
              aria-pressed={historyOpen}
              title={historyOpen ? '收起翻译历史' : '查看翻译历史'}
              onClick={() => setHistoryOpen(value => !value)}
            >
              <History size={13} />
              {docHistory.length > 0 && <span className="translation-tiny-badge">{docHistory.length}</span>}
            </button>
            <button
              type="button"
              className="icon-button small"
              aria-label="关闭翻译结果"
              title="关闭翻译结果（Esc）"
              onClick={() => closeResult(true)}
            ><X size={14} /></button>
          </div>
        </div>

        <div className="translation-popover-body">
          {result.state === 'loading' && (
            <p className="translation-inline-status" role="status"><LoaderCircle size={14} className="spin" /> 正在翻译…</p>
          )}

          {result.state === 'unconfigured' && (
            <div className="translation-inline-alert-wrap">
              <p role="alert" className="translation-error">请先配置翻译服务，再使用划词翻译。</p>
              <div className="translation-inline-actions">
                <button type="button" className="primary-button translation-compact-btn" onClick={openSettings}><Settings2 size={13} /> 打开翻译设置</button>
                <button type="button" className="text-button" onClick={() => void translate(result.snapshot, target)}><RotateCcw size={12} /> 重试翻译</button>
              </div>
            </div>
          )}

          {result.state === 'error' && (
            <div className="translation-inline-alert-wrap">
              <p className="translation-error" role="alert">{result.error}</p>
              <div className="translation-inline-actions">
                <button type="button" className="primary-button translation-compact-btn" onClick={() => void translate(result.snapshot, target)}><RotateCcw size={12} /> 重试翻译</button>
                <button type="button" className="text-button" onClick={openSettings}>检查翻译设置</button>
              </div>
            </div>
          )}

          {result.state === 'ready' && (
            <div
              ref={resultField}
              className="translation-inline-output"
              aria-label="译文"
              tabIndex={0}
            >{result.translation.translatedText}</div>
          )}

          {result.state !== 'ready' && result.translation && (
            <div className="translation-previous-wrap">
              <span className="translation-sublabel">上一版译文（新译文完成前保留）</span>
              <div className="translation-inline-output is-previous" aria-label="上一版译文">{result.translation.translatedText}</div>
            </div>
          )}

          {showSource && (
            <div className="translation-source-wrap">
              <span className="translation-sublabel">原文 · 第 {result.snapshot.page} 页</span>
              <div className="translation-inline-source" aria-label="翻译原文">{result.snapshot.quote}</div>
            </div>
          )}

          {copyStatus && <p className="translation-inline-copy-status" role="status">{copyStatus}</p>}
          {result.state === 'ready' && result.profile?.endpoint && (
            <p className="translation-inline-foot" title={result.profile.endpoint}>{result.profile.endpoint}</p>
          )}
        </div>
      </section>
    )}

    {historyDock && (overlaySlot ? createPortal(historyDock, overlaySlot) : historyDock)}
  </>;
});
export default Translation;
