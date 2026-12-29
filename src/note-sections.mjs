import { codexMessageSources } from '../shared/codex-message-source.mjs';
import { completedAnswer } from '../shared/answer-export.mjs';
import { cliEngineMeta } from '../shared/cli-engines.mjs';

// Keep the document as Markdown. All offsets refer to the unmodified string,
// including CRLF. Delimiters inside examples and display equations are inert.
function* linesOf(text) {
  let fence = '', math = '';
  for (const match of text.matchAll(/^([^\n]*)\n|^([^\n]+)$/gm)) {
    const line = (match[1] ?? match[2]).replace(/\r$/, '');
    const trimmed = line.trim();
    if (fence) {
      if (trimmed.startsWith(fence) && [...trimmed].every(c => c === fence[0])) fence = '';
    } else if (math) {
      if (trimmed === math) math = '';
    } else {
      const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (opening) fence = opening[1];
      else if (trimmed === '$$' || trimmed === '\\[') math = trimmed === '$$' ? '$$' : '\\]';
      else yield { line, start: match.index, end: match.index + match[0].length };
    }
  }
}

export function answerParagraphs(text) {
  const parts = [];
  let start = 0;
  for (const row of linesOf(text)) {
    if (row.line.trim()) continue;
    const part = text.slice(start, row.start).trimEnd();
    if (part.trim()) parts.push(part);
    start = row.end;
  }
  if (text.slice(start).trim()) parts.push(text.slice(start).trimEnd());
  return parts;
}

// Reconstruct excerpts from the freshly fetched final item, never from an
// editable preview. A full save retains the exact original answer.
export function answerForNote(turn, itemId, selection, source) {
  const item = completedAnswer(turn);
  if (!item || item.id !== itemId || item.text !== selection?.original)
    throw new Error('回答已有变化，请重新打开并核对。');
  const parts = answerParagraphs(item.text);
  const chosen = selection.indices;
  if (!Array.isArray(chosen) || !chosen.length ||
      chosen.some((n, i) => !Number.isInteger(n) || n < 0 || n >= parts.length || (i > 0 && chosen[i - 1] >= n)))
    throw new Error('请重新选择要保存的段落。');
  const full = parts.length === chosen.length;
  const content = full ? item.text : chosen.map(i => parts[i]).join('\n\n');
  const snapshot = turn.snapshot;
  const page = snapshot.included ? snapshot.selection?.page ?? snapshot.page : null;
  const reference = page ? `PDF 第 ${page} 页` : '未附原文';
  const label = cliEngineMeta(turn.engine).label;
  return `### ${label} AI ${full ? '解读' : '摘录'} · ${reference}（用户选择保存，请核对原文）\n\n${content}\n\n[查看原对话](${source})`;
}

const answerTitle = /^(?:### )?(Codex|Antigravity) AI (解读|摘录) · (?:PDF 第 ([1-9]\d{0,6}) 页|未附原文)（用户选择保存，请核对原文）\s*$/;
const thoughtTitle = /^> \[!note\] 我的想法 · PDF 第 ([1-9]\d{0,6}) 页\s*$/;
const sourceLink = /^\[查看原对话\]\((xireader-message:\/\/[^()\s]+)\)\s*$/i;

export function prefersReading(text) {
  return text.length > 160 || /^\s*(?:\|.*\||\$\$)|\*[^*\n]+\*/m.test(text) || /^(?:#{1,6}\s|>\s?|[-*+]\s|\d+\.\s|---$|```|~~~|\\\[)|\*\*|`[^`\n]+`|\$[^$\n]+\$|\\\(|xireader-message:\/\//im.test(text);
}

export function notebookEntries(text) {
  const entries = [];
  let start = 0, answer = null, thought = null;
  function flush(end) {
    if (thought) {
      const body = text.slice(thought.end, end).replace(/\r?\n$/, '').replace(/^> ?/gm, '');
      entries.push({ kind: 'thought', page: thought.page, text: body, start, end });
    } else {
      const body = text.slice(start, end).trim();
      if (body) entries.push({ kind: 'markdown', text: body, start, end });
    }
    start = end;
    thought = null;
  }
  for (const row of linesOf(text)) {
    if (thought) {
      if (row.line.startsWith('>')) continue;
      flush(row.start);
    }
    const heading = answerTitle.exec(row.line);
    if (heading) {
      answer = { label: heading[1], type: heading[2], page: Number(heading[3]) || null, ...row };
      continue;
    }
    const link = sourceLink.exec(row.line);
    if (link) {
      const source = codexMessageSources(link[1])[0];
      if (source?.url === link[1]) {
        const body = answer && text.slice(answer.end, row.start).trim();
        if (body) {
          flush(answer.start);
          entries.push({ kind: 'answer', label: answer.label, type: answer.type, page: answer.page,
            text: body, source, start: answer.start, end: row.end });
        } else {
          // An author may have retitled an old entry from Obsidian.
          flush(row.start);
          entries.push({ kind: 'source', source, start: row.start, end: row.end });
        }
        start = row.end;
        answer = null;
      }
      continue;
    }
    if (answer) continue;
    const title = thoughtTitle.exec(row.line);
    if (title) {
      flush(row.start);
      thought = { page: Number(title[1]), end: row.end };
    }
  }
  flush(text.length);
  return entries;
}

export function insertThought(text, at, page, body, end = at) {
  if (!body && end === at) return text;
  // A standard Obsidian callout has an unambiguous end. It cannot absorb the
  // next free-form paragraph, and other editors can display the thought too.
  const block = `> [!note] 我的想法 · PDF 第 ${page} 页\n> ${body.replace(/\r?\n/g, '\n> ')}`;
  const before = text.slice(0, at), after = text.slice(end);
  if (end !== at) {
    const newline = /\r?\n$/.exec(text.slice(at, end))?.[0] || '';
    return before + block + newline + after;
  }
  const leading = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const trailing = !after || after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  return before + leading + block + trailing + after;
}
