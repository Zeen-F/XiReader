import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight, Bold, BookOpen, ChevronDown, ChevronUp, Heading2, List, MessageSquareText,
  NotebookPen, PencilLine, Plus, Quote, Sigma,
} from 'lucide-react';
import { MAX_NOTE_LENGTH } from '../shared/notes.mjs';
import { codexMessageSources } from '../shared/codex-message-source.mjs';
import { answerParagraphs, insertThought, notebookEntries, prefersReading } from './note-sections.mjs';
import CodexMarkdown from './codex-markdown.jsx';

function PageLink({ page, pageCount, onJump }) {
  if (!page) return <span>未附原文</span>;
  if (page > pageCount) return <span>第 {page} 页 · 待核对</span>;
  return <button type="button" className="note-page-link" onClick={() => onJump(page)}
    aria-label={`回到 PDF 第 ${page} 页`}>第 {page} 页 <ArrowUpRight size={13} /></button>;
}

function AnswerEntry({ entry, pageCount, onJump, onOpen, onWrite, readReference }) {
  const [reference, setReference] = useState(null);
  const toggleReference = async () => {
    if (reference) { setReference(null); return; }
    setReference({ pending: true });
    try { setReference(await readReference(entry.source)); }
    catch { setReference({ hint: '暂时无法核对这条来源，请检查原对话。' }); }
  };
  const [open, setOpen] = useState(false);
  const parts = useMemo(() => answerParagraphs(entry.text), [entry.text]);
  const long = parts.length > 1 || entry.text.length > 135;
  const first = parts.length > 1 && /^#{1,6}\s/.test(parts[0]) ? parts.slice(0, 2).join('\n\n') : parts[0];
  return <article className="note-answer">
    <header>
      <PageLink page={entry.page} pageCount={pageCount} onJump={onJump} />
      <span className="note-byline">{entry.label} {entry.type} · 待核对</span>
    </header>
    <div className={long && !open ? 'note-lead' : undefined}>
      <CodexMarkdown text={long && !open ? first : entry.text} />
    </div>
    {long && <button type="button" className="note-expand" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? <ChevronUp size={14}/> : <ChevronDown size={14}/>}
      {open ? '收起' : '展开全文'}
    </button>}
    {reference && <div className="note-evidence" role="status">
      {reference.quote ? <>
        <span>提问时的选文 · 第 {reference.page} 页</span>
        <blockquote>{reference.quote}</blockquote>
      </> : reference.pending ? '正在读取本轮参考…' : reference.hint}
    </div>}
    <footer>
      {entry.page && <button type="button" disabled={reference?.pending} aria-expanded={Boolean(reference)}
        onClick={toggleReference}><BookOpen size={13}/>{reference ? '收起参考' : '看原文'}</button>}
      <button type="button" className="note-origin" aria-label={`查看 ${entry.label} 原消息`}
        onClick={() => onOpen(entry.source)}><MessageSquareText size={13}/> 原对话</button>
      {onWrite && entry.page && entry.page <= pageCount && <button type="button" onClick={onWrite}>
        <PencilLine size={13}/> 写想法
      </button>}
    </footer>
  </article>;
}

function ThoughtEditor({ value, limit, page, disabled, onChange, onFinish }) {
  const node = useRef(null);
  useEffect(() => {
    node.current.focus({ preventScroll: true });
    node.current.scrollIntoView({ block: 'nearest' });
  }, []);
  return <section className="note-composer">
    <header>我的想法 <span>第 {page} 页</span></header>
    <textarea ref={node} aria-label="我的想法" placeholder="写下自己的理解或疑问…" rows={4}
      value={value} maxLength={limit} disabled={disabled} onChange={event => onChange(event.target.value)}
      onKeyDown={event => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) onFinish();
      }} />
    <footer>
      <span>{value.length >= limit ? '已达笔记长度上限' : '支持 Markdown'}</span>
      <button type="button" className="mini-primary" onClick={onFinish}>完成</button>
    </footer>
  </section>;
}

const formats = [
  [Heading2, '标题', '## ', ''], [Bold, '加粗', '**', '**'], [List, '列表', '- ', ''],
  [Quote, '引用', '> ', ''], [Sigma, '公式', '$', '$'],
];

export default function Notebook({ text, mode, onMode, onChange, disabled, page, pageCount, onJump, onOpen, onError, readReference, pdfHash }) {
  const editor = useRef(null);
  const [writing, setWriting] = useState(null);
  // A quick entry is a range within the same versioned Markdown draft. A
  // refresh or remote conflict must never let a stale range overwrite it.
  const quick = writing?.value === text && mode === 'read' ? writing : null;
  const reading = mode ? mode === 'read' : prefersReading(text);
  const original = quick?.original ?? text;
  const entries = useMemo(() => reading ? notebookEntries(original) : [], [reading, original]);
  const counts = [
    [entries.filter(e => e.kind === 'answer').length, '条 AI 解读'],
    [entries.filter(e => e.kind === 'thought').length, '条想法'],
  ].filter(([count]) => count).map(([count, label]) => `${count} ${label}`).join(' · ');
  useEffect(() => { if (writing && !quick) setWriting(null); }, [writing, quick]);
  const edit = () => {
    onMode('edit');
    requestAnimationFrame(() => editor.current?.focus());
  };
  const begin = (at, number, existing) => {
    const end = existing?.end ?? at;
    const limit = MAX_NOTE_LENGTH - insertThought(text, at, number, 'x', end).length + 1;
    if (disabled || limit < 1) { onError('笔记暂时无法追加内容，请检查保存状态和长度。'); return; }
    onMode('read');
    setWriting({ original: text, at, end, page: number, limit, body: existing?.text ?? '', value: text });
  };
  const composer = quick && <ThoughtEditor value={quick.body} page={quick.page} limit={quick.limit} disabled={disabled}
    onChange={body => {
      const value = insertThought(quick.original, quick.at, quick.page, body, quick.end);
      if (value.length > MAX_NOTE_LENGTH) return onError('笔记达到容量上限，请精简后再试。');
      onChange(value);
      setWriting({ ...quick, value, body });
    }} onFinish={() => {
      setWriting(null);
      if (!text.trim()) edit();
    }} />;
  const format = (prefix, suffix) => {
    const field = editor.current;
    const { selectionStart: start, selectionEnd: end } = field;
    const block = !suffix;
    const left = block && start > 0 && text[start - 1] !== '\n' ? '\n' + prefix : prefix;
    const selected = text.slice(start, end);
    const next = text.slice(0, start) + left + selected + suffix + text.slice(end);
    if (next.length > MAX_NOTE_LENGTH) return onError('笔记达到容量上限。');
    onMode('edit');
    onChange(next);
    field.focus();
    requestAnimationFrame(() => field.setSelectionRange(start + left.length, end + left.length));
  };
  return <>
    <div className="notebook-heading">
      <h2>笔记</h2>
      <div className="note-modes" role="group" aria-label="笔记视图">
        <button type="button" aria-pressed={reading} onClick={() => onMode('read')}>阅读</button>
        <button type="button" aria-pressed={!reading} onClick={edit}>编辑</button>
      </div>
    </div>
    {!quick && <div className="note-tools">
      {!reading && <div className="note-format" role="group" aria-label="Markdown 排版">
        {formats.map(([Icon, label, prefix, suffix]) =>
          <button type="button" key={label} aria-label={label} title={label} disabled={disabled}
            onMouseDown={event => event.preventDefault()} onClick={() => format(prefix, suffix)}><Icon size={15}/></button>)}
      </div>}
      {reading && <span>{counts || `当前第 ${page} 页`}</span>}
      <button type="button" className="note-new" disabled={disabled || !page || page > pageCount}
        onClick={() => begin(text.length, page)}><Plus size={14}/> 记本页</button>
    </div>}
    {reading && <div className="note-reading" aria-label="笔记阅读区">
      {!entries.length && !quick && <div className="note-empty"><NotebookPen size={22}/>点击「记本页」，写下第一条想法。</div>}
      {entries.map(entry => quick && quick.at !== quick.end && quick.at === entry.start
        ? <React.Fragment key={entry.start}>{composer}</React.Fragment>
        : <React.Fragment key={entry.start}>
        {entry.kind === 'answer' ? <AnswerEntry key={entry.source.url + pdfHash} entry={entry} pageCount={pageCount} readReference={readReference}
          onJump={onJump} onOpen={onOpen} onWrite={!quick && !disabled ? () => begin(entry.end, entry.page) : null}/> :
          entry.kind === 'source' ? <button type="button" className="text-button" onClick={() => onOpen(entry.source)}>
            <MessageSquareText size={13}/> 查看原对话</button> :
          <section className={entry.kind === 'thought' ? 'note-thought' : 'note-prose'}>
            {entry.kind === 'thought' && <header><span><PencilLine size={13}/> 我的想法</span>
              <div><PageLink page={entry.page} pageCount={pageCount} onJump={onJump}/>
                {!quick && <button type="button" className="icon-button small" disabled={disabled}
                  aria-label="编辑这条想法" title="编辑这条想法" onClick={() => begin(entry.start, entry.page, entry)}>
                  <PencilLine size={13}/>
                </button>}
              </div></header>}
            <CodexMarkdown text={entry.text}/>
          </section>}
        {quick?.at === entry.end && quick.at === quick.end && composer}
      </React.Fragment>)}
      {quick && quick.at === quick.end && !entries.some(entry => entry.end === quick.at) && composer}
    </div>}
    <label className="notes-field" hidden={reading}>
      <textarea ref={editor} aria-label="笔记" maxLength={MAX_NOTE_LENGTH} spellCheck="false" value={text}
        disabled={disabled} onChange={event => { onMode('edit'); onChange(event.target.value); }} placeholder="写下你的理解，支持 Markdown 和公式…"/>
      <span className="word-count">{text.length} 字符</span>
    </label>
    {!reading && codexMessageSources(text).map(source =>
      <button className="text-button" key={source.url} type="button" onClick={() => onOpen(source)}>查看原对话</button>)}
  </>;
}
