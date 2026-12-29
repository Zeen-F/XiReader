import { isPureHighlight } from '../shared/highlight-colors.mjs';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Bookmark, Command, Download, FileText, Highlighter, Languages, Library, ListTree, Maximize2, Moon, ScanLine, Search, Send, Sun, X } from 'lucide-react';

function flattenToc(items, out = []) {
  for (const item of items || []) {
    if (item?.title) out.push({ title: item.title, page: item.page });
    if (Array.isArray(item?.children) && item.children.length) flattenToc(item.children, out);
  }
  return out;
}

export default function CommandPalette({
  open,
  onClose,
  documents = [],
  unlinkedPdfs = [],
  current,
  annotations = [],
  tocItems = [],
  bookmarks = [],
  theme = 'paper',
  readingFocus = false,
  vaultMode = false,
  hasSelection = false,
  onOpenDocument,
  onOpenVaultPdf,
  onJumpPage,
  onJumpAnnotation,
  onToggleTheme,
  onToggleFocus,
  onOpenStorage,
  onOpenTranslation,
  onExportMarkdown,
  onSendToKnowledge,
  onFocusSearch,
}) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef(null);
  const openerRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onGlobalKey = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onGlobalKey, true);
    return () => window.removeEventListener('keydown', onGlobalKey, true);
  }, [open, onClose]);

  useLayoutEffect(() => {
    if (open) {
      openerRef.current = window.document.activeElement;
      setQuery('');
      setSelectedIndex(0);
      inputRef.current?.focus();
    } else if (openerRef.current && typeof openerRef.current.focus === 'function') {
      const target = openerRef.current;
      openerRef.current = null;
      if (window.document.contains(target)) target.focus();
    }
  }, [open]);

  const flatToc = useMemo(() => flattenToc(tocItems), [tocItems]);

  const entries = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const match = (...fields) => !q || fields.some(f => String(f || '').toLocaleLowerCase().includes(q));
    const list = [];

    // 1. Documents in library
    for (const doc of documents) {
      if (!match(doc.title, doc.filename)) continue;
      list.push({
        id: `doc:${doc.id}`,
        group: '文献库',
        label: doc.title,
        meta: `P.${doc.lastPage || 1} / ${doc.pageCount}`,
        icon: FileText,
        run: () => onOpenDocument(doc.id),
      });
    }

    // 2. Unlinked Obsidian PDFs (cap to keep list snappy)
    let unlinkedShown = 0;
    for (const file of unlinkedPdfs) {
      if (unlinkedShown >= 15) break;
      if (!match(file.name, file.path)) continue;
      unlinkedShown++;
      list.push({
        id: `vault:${file.path}`,
        group: 'Obsidian 仓库 PDF',
        label: file.name,
        meta: file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '仓库根目录',
        icon: BookOpen,
        run: () => onOpenVaultPdf(file.path),
      });
    }

    // 3. Current PDF TOC
    if (current) {
      for (const item of flatToc) {
        if (!item.page || !match(item.title, `第 ${item.page} 页`)) continue;
        list.push({
          id: `toc:${item.page}:${item.title}`,
          group: '当前目录',
          label: item.title,
          meta: `P.${item.page}`,
          icon: ListTree,
          run: () => onJumpPage(item.page),
        });
      }
      // 4. Current Bookmarks
      for (const bm of bookmarks) {
        if (!match(bm.title, `第 ${bm.page} 页`)) continue;
        list.push({
          id: `bm:${bm.id}`,
          group: '当前书签',
          label: bm.title,
          meta: `P.${bm.page}`,
          icon: Bookmark,
          run: () => onJumpPage(bm.page),
        });
      }
      // 5. Current Annotations & Highlights
      for (const ann of annotations) {
        if (!match(ann.quote, ann.comment, `第 ${ann.page} 页`)) continue;
        list.push({
          id: `ann:${ann.id}`,
          group: isPureHighlight(ann) ? '当前高亮' : '当前批注',
          label: ann.comment || ann.quote || `区域批注 · 第 ${ann.page} 页`,
          meta: `P.${ann.page}`,
          icon: ann.kind === 'region' ? ScanLine : Highlighter,
          run: () => onJumpAnnotation(ann),
        });
      }
    }

    // 6. Quick Commands
    const commands = [
      {
        id: 'cmd:theme',
        group: '常用命令',
        label: theme === 'ink' ? '切换至日间「素纸」主题' : '切换至夜间「墨夜」主题',
        meta: '外观',
        icon: theme === 'ink' ? Sun : Moon,
        keywords: 'theme 主题 素纸 墨夜 暗色 日间 夜间',
        run: () => onToggleTheme(),
      },
      {
        id: 'cmd:search',
        group: '常用命令',
        label: '聚焦侧栏全文、笔记与批注搜索',
        meta: '检索',
        icon: Search,
        keywords: 'search 全文 搜索 检索',
        run: () => onFocusSearch(),
      },
      ...(current ? [
        {
          id: 'cmd:focus',
          group: '常用命令',
          label: readingFocus ? '退出专注阅读' : '进入专注阅读',
          meta: '布局',
          icon: Maximize2,
          keywords: 'focus 专注 阅读 隐藏 侧栏',
          run: () => onToggleFocus(),
        },
        {
          id: 'cmd:export',
          group: '常用命令',
          label: '导出当前文献 Markdown（含全部批注）',
          meta: '导出',
          icon: Download,
          keywords: 'export markdown 导出 笔记',
          run: () => onExportMarkdown(),
        },
      ] : []),
      ...(current && vaultMode && hasSelection ? [{
        id: 'cmd:kwb',
        group: '常用命令',
        label: '将当前选区发送到「知识工作台」',
        meta: '联动',
        icon: Send,
        keywords: 'knowledge workbench 知识库 工作台 发送',
        run: () => onSendToKnowledge(),
      }] : []),
      {
        id: 'cmd:storage',
        group: '常用命令',
        label: '打开资料位置与 Obsidian 仓库状态',
        meta: '设置',
        icon: Library,
        keywords: 'storage vault obsidian 资料 位置 仓库',
        run: () => onOpenStorage(),
      },
      {
        id: 'cmd:translation',
        group: '常用命令',
        label: '打开划词翻译服务设置',
        meta: '设置',
        icon: Languages,
        keywords: 'translation 翻译 设置 api',
        run: () => onOpenTranslation(),
      },
    ];
    for (const cmd of commands) {
      if (match(cmd.label, cmd.meta, cmd.keywords)) list.push(cmd);
    }

    return list.slice(0, 40);
  }, [
    query, documents, unlinkedPdfs, current, flatToc, bookmarks, annotations,
    theme, readingFocus, vaultMode, hasSelection,
    onOpenDocument, onOpenVaultPdf, onJumpPage, onJumpAnnotation,
    onToggleTheme, onToggleFocus, onOpenStorage, onOpenTranslation,
    onExportMarkdown, onSendToKnowledge, onFocusSearch,
  ]);

  useEffect(() => {
    setSelectedIndex(i => (entries.length ? Math.min(i, entries.length - 1) : 0));
  }, [entries.length]);

  if (!open) return null;

  const execute = item => {
    if (!item) return;
    onClose();
    item.run();
  };

  const onKeyDown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (entries.length) setSelectedIndex(i => (i + 1) % entries.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (entries.length) setSelectedIndex(i => (i - 1 + entries.length) % entries.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      execute(entries[selectedIndex]);
    }
  };

  let lastGroup = null;
  return (
    <div
      className="modal-backdrop cmd-palette-backdrop"
      onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}
      onKeyDown={onKeyDown}
    >
      <section className="cmd-palette-box" role="dialog" aria-modal="true" aria-label="快速定位与命令面板">
        <div className="cmd-palette-input-row">
          <Command size={15} className="cmd-palette-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="搜索文献、目录、书签、批注或命令"
            aria-expanded="true"
            aria-controls="cmd-palette-list"
            placeholder="跳转文献、目录章节、书签、批注，或输入命令…"
            value={query}
            onChange={event => { setQuery(event.target.value); setSelectedIndex(0); }}
          />
          <button type="button" className="icon-button small" aria-label="关闭快速定位" onClick={onClose}>
            <X size={15} />
          </button>
        </div>
        <div id="cmd-palette-list" role="listbox" className="cmd-palette-list">
          {entries.length === 0 ? (
            <p className="cmd-palette-empty">没有匹配项。试试其他关键词，或在侧栏使用全文搜索。</p>
          ) : entries.map((item, index) => {
            const Icon = item.icon;
            const showGroup = item.group !== lastGroup;
            lastGroup = item.group;
            return (
              <React.Fragment key={item.id}>
                {showGroup && <div className="cmd-palette-group">{item.group}</div>}
                <button
                  type="button"
                  role="option"
                  aria-selected={index === selectedIndex}
                  className={`cmd-palette-item ${index === selectedIndex ? 'selected' : ''}`}
                  onMouseEnter={() => setSelectedIndex(index)}
                  onClick={() => execute(item)}
                >
                  <span className="cmd-palette-item-main">
                    <Icon size={14} aria-hidden="true" />
                    <span className="cmd-palette-item-label">{item.label}</span>
                  </span>
                  {item.meta && <small className="cmd-palette-item-meta">{item.meta}</small>}
                </button>
              </React.Fragment>
            );
          })}
        </div>
        <footer className="cmd-palette-footer">
          <span>↑↓ 选择 · Enter 执行 · Esc 关闭</span>
          <span>⌘K 随时呼出</span>
        </footer>
      </section>
    </div>
  );
}
