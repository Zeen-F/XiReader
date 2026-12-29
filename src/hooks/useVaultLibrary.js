import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { backgroundPolling } from '../use-panel-poll.js';

export function useVaultState({ libraryVisible, desktopBusy }) {
  const [storage, setStorage] = useState(null);
  const [storageOpen, setStorageOpen] = useState(false);
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [vaultPickerOpen, setVaultPickerOpen] = useState(false);
  const [vaultPreparing, setVaultPreparing] = useState(false);
  const [vaultOpening, setVaultOpening] = useState(false);
  const vaultActionRef = useRef(false);
  const vaultMode = storage?.mode === 'vault';
  const [vaultInventory, setVaultInventory] = useState({ files: [], loading: false, loaded: false, error: '', truncated: false });
  const vaultInventorySequence = useRef(0);
  const vaultInventoryController = useRef(null);
  const vaultMounted = useRef(true);

  const refreshVaultPdfs = useCallback(async () => {
    if (!vaultMode) return [];
    const sequence = ++vaultInventorySequence.current;
    vaultInventoryController.current?.abort();
    const controller = new AbortController();
    vaultInventoryController.current = controller;
    setVaultInventory(value => ({ ...value, loading: true, error: '' }));
    try {
      const data = await api('/vault/pdfs', { signal: controller.signal });
      if (!vaultMounted.current || sequence !== vaultInventorySequence.current) return;
      setVaultInventory({
        files: data.files,
        issues: data.issues || [],
        loading: false,
        loaded: true,
        error: '',
        truncated: data.truncated === true,
      });
      return data.files;
    } catch (error) {
      if (error.name === 'AbortError' || !vaultMounted.current || sequence !== vaultInventorySequence.current) return;
      setVaultInventory(value => ({ ...value, loading: false, error: error.message }));
      throw error;
    } finally {
      if (sequence === vaultInventorySequence.current) vaultInventoryController.current = null;
    }
  }, [vaultMode]);

  useEffect(() => {
    vaultMounted.current = true;
    if (!vaultMode) return;
    void refreshVaultPdfs().catch(() => {});
    return () => {
      vaultMounted.current = false;
      ++vaultInventorySequence.current;
      vaultInventoryController.current?.abort();
      vaultInventoryController.current = null;
    };
  }, [vaultMode, refreshVaultPdfs]);

  const refreshStorage = async () => {
    const data = await api('/storage');
    setStorage(data);
    return data;
  };

  useEffect(() => {
    void refreshStorage().catch(error => setStorageError(error.message));
  }, []);

  // Listing PDFs walks every vault directory, including folders unrelated to
  // reading. Discover new files on opening the library or returning to it.
  useEffect(() => {
    if (!vaultMode || (!libraryVisible && !backgroundPolling)) return;
    const discover = () => {
      if (window.document.visibilityState !== 'hidden' && !desktopBusy.current && !vaultActionRef.current && !vaultInventoryController.current) {
        void refreshVaultPdfs().catch(() => {});
      }
    };
    if (!backgroundPolling) discover();
    const timer = backgroundPolling ? setInterval(discover, 30000) : undefined;
    window.addEventListener('focus', discover);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', discover);
    };
  }, [vaultMode, libraryVisible, refreshVaultPdfs, desktopBusy]);

  return {
    storage,
    storageOpen, setStorageOpen,
    storageBusy, setStorageBusy,
    storageError, setStorageError,
    vaultPickerOpen, setVaultPickerOpen,
    vaultPreparing, setVaultPreparing,
    vaultOpening, setVaultOpening,
    vaultActionRef,
    vaultMode,
    vaultInventory, setVaultInventory,
    vaultInventorySequence,
    vaultInventoryController,
    refreshVaultPdfs,
    refreshStorage,
  };
}

export function useVaultActions({
  vault,
  documents,
  results,
  query,
  setQuery,
  current,
  currentIdRef,
  libraryId,
  desktopSwitching,
  importing,
  opening,
  exporting,
  modal,
  annotationBusy,
  knowledgeDraft,
  translationSettingsOpen,
  documentBusy,
  ensureLibraryIdentity,
  flushStorage,
  assertBookmarksSaved,
  assertDiscussionSafe,
  refresh,
  openDocument,
  savedDoc,
  setCurrent,
  setAnnotations,
  setSelection,
  setSourceFocus,
  setFocused,
  notify,
}) {
  const {
    vaultMode, vaultActionRef, storageOpen, storageBusy,
    setStorageOpen, setStorageBusy, setStorageError,
    setVaultPickerOpen, setVaultPreparing, setVaultOpening,
    vaultInventory, setVaultInventory, vaultInventorySequence, vaultInventoryController,
    refreshVaultPdfs, refreshStorage,
  } = vault;

  const openStorage = () => {
    setStorageError('');
    setStorageOpen(true);
    void refreshStorage().catch(error => setStorageError(error.message));
  };

  const openVaultPicker = async () => {
    if (!vaultMode || vaultActionRef.current || desktopSwitching) return;
    if (storageOpen || translationSettingsOpen || modal) {
      notify('请先保存或关闭当前窗口，再选择 PDF。');
      return;
    }
    vaultActionRef.current = true;
    setVaultPreparing(true);
    try {
      await ensureLibraryIdentity();
      await flushStorage();
      setSelection(null);
      setVaultPickerOpen(true);
    } catch (error) {
      notify(`未打开 PDF 选择器，当前文献与草稿已保留：${error.message}`);
    } finally {
      vaultActionRef.current = false;
      setVaultPreparing(false);
    }
  };

  const chooseVaultPdf = async pdfPath => {
    if (vaultActionRef.current || desktopSwitching || importing || opening || exporting || storageBusy) {
      throw new Error('文献正在处理，请稍后重试。');
    }
    if (storageOpen || translationSettingsOpen || modal || annotationBusy) {
      throw new Error('请先保存或关闭当前窗口，再打开 PDF。');
    }
    vaultActionRef.current = true;
    setVaultOpening(true);
    try {
      await flushStorage();
      const result = await api('/vault/pdfs/open', { method: 'POST', body: JSON.stringify({ path: pdfPath }) });
      ++vaultInventorySequence.current;
      vaultInventoryController.current?.abort();
      vaultInventoryController.current = null;
      setVaultInventory(value => ({
        ...value,
        loading: false,
        files: value.files.map(file => (file.path === pdfPath ? { ...file, documentId: result.document.id } : file)),
      }));
      await refresh();
      await refreshStorage();
      await refreshVaultPdfs().catch(() => {});
      setQuery('');
      const opened = await openDocument(result.document.id, undefined, { allowPicker: true });
      if (!opened) throw new Error('PDF 已关联，当前文献尚未切换。请确认笔记与草稿保存后重试。');
      setVaultPickerOpen(false);
      notify(result.duplicate ? '已打开关联的 Obsidian PDF。' : '已关联并打开 PDF，原文件保留在 Obsidian 原目录。', 'success');
    } finally {
      vaultActionRef.current = false;
      setVaultOpening(false);
    }
  };

  const acceptReplacement = async issue => {
    if (vaultActionRef.current || documentBusy || modal || knowledgeDraft || storageOpen || translationSettingsOpen) {
      throw new Error('请先完成当前操作，再确认 PDF 版本。');
    }
    assertBookmarksSaved();
    assertDiscussionSafe();
    vaultActionRef.current = true;
    try {
      const expectedLibraryId = await ensureLibraryIdentity();
      await api(`/vault/pdfs/${encodeURIComponent(issue.id)}/accept-replacement`, {
        method: 'POST',
        body: JSON.stringify({ expectedLibraryId, oldHash: issue.oldHash, newHash: issue.newHash, noteToken: issue.noteToken }),
      });
      if (currentIdRef.current === issue.id) {
        const data = await api(`/documents/${issue.id}`);
        if (currentIdRef.current === issue.id) {
          setCurrent(data.document);
          setAnnotations(data.annotations);
          setSelection(null);
          setSourceFocus(null);
          setFocused(null);
        }
      }
      await refresh();
      notify('已使用新版 PDF，原阅读记录已保留。', 'success');
    } finally {
      vaultActionRef.current = false;
      await refreshVaultPdfs().catch(() => {});
    }
  };

  const openVaultPdfFromLibrary = async pdfPath => {
    try {
      await chooseVaultPdf(pdfPath);
    } catch (error) {
      notify(`未打开 PDF，当前文献与草稿已保留：${error.message}`);
    }
  };

  const refreshVault = async () => {
    if (storageBusy) return;
    setStorageBusy(true);
    setStorageError('');
    try {
      await flushStorage();
      await api('/storage/refresh', { method: 'POST' });
      await refresh();
      await refreshStorage();
      await refreshVaultPdfs().catch(() => {});
      const id = currentIdRef.current;
      if (id) {
        const result = await api(`/documents/${encodeURIComponent(id)}?expectedLibraryId=${encodeURIComponent(libraryId)}`);
        if (currentIdRef.current === id) {
          savedDoc(result.document);
          setAnnotations(result.annotations);
        }
      }
      notify('已重新读取 Obsidian 仓库。', 'success');
    } catch (error) {
      setStorageError(error.message);
    } finally {
      setStorageBusy(false);
    }
  };

  const openVaultNote = async () => {
    if (storageBusy || !current) return;
    setStorageBusy(true);
    setStorageError('');
    try {
      await flushStorage();
      if (window.paperdeskDesktop?.openVaultNote) {
        await window.paperdeskDesktop.openVaultNote(current.id);
      } else {
        const result = await api(`/documents/${encodeURIComponent(current.id)}/vault-note`);
        const uri = new URL(result.uri);
        if (uri.protocol !== 'obsidian:' || uri.hostname !== 'open') throw new Error('Obsidian 笔记链接无效。');
        const link = window.document.createElement('a');
        link.href = uri.href;
        link.click();
      }
    } catch (error) {
      setStorageError(error.message);
    } finally {
      setStorageBusy(false);
    }
  };

  const unlinkedVaultPdfs = vaultMode ? vaultInventory.files.filter(file => file.documentId === null) : [];
  const lowerQuery = query.trim().toLocaleLowerCase();
  const matchingVaultPdfs = unlinkedVaultPdfs.filter(file => `${file.name}\n${file.path}`.toLocaleLowerCase().includes(lowerQuery));
  const matchingLinkedVaultPdfs = vaultMode
    ? vaultInventory.files.filter(
      file => file.documentId
        && documents.some(doc => doc.id === file.documentId && `${doc.filename}\n${file.name}\n${file.path}`.toLocaleLowerCase().includes(lowerQuery))
        && !results.some(result => result.documentId === file.documentId),
    )
    : [];

  return {
    openStorage,
    openVaultPicker,
    chooseVaultPdf,
    acceptReplacement,
    openVaultPdfFromLibrary,
    refreshVault,
    openVaultNote,
    unlinkedVaultPdfs,
    matchingVaultPdfs,
    matchingLinkedVaultPdfs,
  };
}
