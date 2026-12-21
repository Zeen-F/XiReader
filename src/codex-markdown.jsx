import React, { useMemo } from 'react';
import katex from 'katex';

function decodeSafeWhitespaceEntities(text) {
  return String(text || '').replace(/&#x0*20;|&#0*32;|&nbsp;|&#0*160;|&#x0*a0;/gi, ' ');
}

function normalizeMathTex(tex, fromDoubleEscaped = false) {
  let out = String(tex || '').trim();
  // Markdown exporters (Notion/TipTap/Yuque) often escape subscript underscores as \_{...}.
  out = out.replace(/\\text\{[^}]*\}|\\_(?=\{)/g, match => (match === '\\_' ? '_' : match));
  if (fromDoubleEscaped) {
    out = out.replace(/\\text\{[^}]*\}|\\_/g, match => (match === '\\_' ? '_' : match));
    out = out.replace(/\\text\{[^}]*\}|\\\*/g, match => (match === '\\*' ? '*' : match));
  }
  return out;
}

function renderKatex(tex, displayMode, fromDoubleEscaped = false) {
  try {
    return katex.renderToString(normalizeMathTex(tex, fromDoubleEscaped), {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false,
      maxSize: 50,
      maxExpand: 1000,
    });
  } catch {
    return null;
  }
}

/**
 * Parse inline formatting (code spans, KaTeX math, bold, italic) into React nodes.
 * Never injects arbitrary raw HTML; dangerouslySetInnerHTML is strictly limited
 * to katex.renderToString(..., { trust: false }).
 */
function renderInline(rawText, keyPrefix) {
  const text = decodeSafeWhitespaceEntities(rawText);
  const nodes = [];
  // Order matters: inline code first (so $ inside `...` is literal), then double-escaped & standard math, then bold/italic.
  const token = /(`[^`\n]+`)|(\$\$[\s\S]+?\$\$)|(\\\\\[[\s\S]+?\\\\\])|(\\\[[\s\S]+?\\\])|(\\\\\([\s\S]+?\\\\\))|(\\\([\s\S]+?\\\))|((?<!\\)\$(?!\s)(?:\\.|[^$\\\n])+?(?<!\s)\$)|(\*\*[^*\n]+?\*\*)|(\*[^*\n]+?\*)/g;
  let last = 0;
  let idx = 0;
  let match;
  while ((match = token.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(text.slice(last, match.index).replace(/\\\$/g, '$'));
    }
    const [full, code, blockDollar, doubleBracketMath, bracketMath, doubleParenMath, parenMath, inlineDollar, bold, italic] = match;
    const key = `${keyPrefix}-${idx++}`;
    if (code) {
      nodes.push(<code key={key} className="codex-inline-code">{code.slice(1, -1)}</code>);
    } else if (blockDollar || doubleBracketMath || bracketMath) {
      const doubleEscaped = Boolean(doubleBracketMath);
      const expr = doubleBracketMath ? doubleBracketMath.slice(3, -3) : (blockDollar || bracketMath).slice(2, -2);
      const html = renderKatex(expr, true, doubleEscaped);
      nodes.push(html
        ? <span key={key} className="codex-math-block" dangerouslySetInnerHTML={{ __html: html }} />
        : <code key={key} className="codex-inline-code">{full}</code>);
    } else if (doubleParenMath || parenMath || inlineDollar) {
      const doubleEscaped = Boolean(doubleParenMath);
      const expr = doubleParenMath ? doubleParenMath.slice(3, -3) : parenMath ? parenMath.slice(2, -2) : inlineDollar.slice(1, -1);
      const html = renderKatex(expr, false, doubleEscaped);
      nodes.push(html
        ? <span key={key} className="codex-math-inline" dangerouslySetInnerHTML={{ __html: html }} />
        : <span key={key}>{full}</span>);
    } else if (bold) {
      nodes.push(<strong key={key}>{renderInline(bold.slice(2, -2), `${key}b`)}</strong>);
    } else if (italic) {
      nodes.push(<em key={key}>{renderInline(italic.slice(1, -1), `${key}i`)}</em>);
    }
    last = match.index + full.length;
  }
  if (last < text.length) {
    nodes.push(text.slice(last).replace(/\\\$/g, '$'));
  }
  return nodes;
}

function standaloneMathOpener(line) {
  const trimmed = line.trim();
  const pairs = [
    ['$$', '$$', false],
    ['\\\\[', '\\\\]', true],
    ['\\[', '\\]', false],
  ];
  for (const [open, close, doubleEscaped] of pairs) {
    if (trimmed === open) {
      return { close, single: false, rest: '', exact: true, doubleEscaped };
    }
    if (trimmed.startsWith(open)) {
      const rest = trimmed.slice(open.length);
      if (rest.endsWith(close) && rest.length > close.length && !rest.slice(0, -close.length).includes(close)) {
        return { close, single: true, text: rest.slice(0, -close.length), exact: true, doubleEscaped };
      }
      if (!rest.includes(close)) {
        return { close, single: false, rest, exact: false, doubleEscaped };
      }
    }
  }
  return null;
}

export function parseCodexBlocks(source) {
  const text = String(source || '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // Fenced code block
    const fence = line.match(/^```([a-zA-Z0-9_-]*)\s*$/);
    if (fence) {
      const lang = fence[1] || '';
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', lang, text: buf.join('\n') });
      continue;
    }

    // Standalone display math $$ ... $$ or \[ ... \]
    const trimmed = line.trim();
    const mathOpen = standaloneMathOpener(line);
    if (mathOpen) {
      if (mathOpen.single) {
        blocks.push({ type: 'math', text: mathOpen.text, doubleEscaped: mathOpen.doubleEscaped });
        i++;
        continue;
      }
      let endIdx = i + 1;
      while (endIdx < lines.length && !lines[endIdx].trim().endsWith(mathOpen.close)) endIdx++;
      if (endIdx < lines.length || mathOpen.exact) {
        const buf = mathOpen.rest.trim() ? [mathOpen.rest] : [];
        i++;
        while (i < lines.length) {
          const current = lines[i].trim();
          if (current === mathOpen.close) { i++; break; }
          if (current.endsWith(mathOpen.close)) {
            buf.push(current.slice(0, -mathOpen.close.length));
            i++;
            break;
          }
          buf.push(lines[i]);
          i++;
        }
        blocks.push({ type: 'math', text: buf.join('\n'), doubleEscaped: mathOpen.doubleEscaped });
        continue;
      }
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'rule' }); i++; continue;
    }

    // Markdown pipe tables stay horizontally scrollable in the reading pane.
    if (line.includes('|') && lines[i + 1]?.includes('|')) {
      const cells = row => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(s => s.trim().replace(/\\\|/g, '|'));
      const headers = cells(line), separators = cells(lines[i + 1]);
      if (headers.length === separators.length && separators.every(cell => /^:?-{3,}:?$/.test(cell))) {
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|')) rows.push(cells(lines[i++]));
        blocks.push({ type: 'table', headers, rows });
        continue;
      }
    }

    // Headings
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() });
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'quote', text: buf.join('\n') });
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i++;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // Paragraph (stop on blank line or next block opener)
    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim()
      && !/^```/.test(lines[i])
      && !/^(#{1,6})\s+/.test(lines[i])
      && !/^(?:-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim())
      && !/^\s*>\s?/.test(lines[i])
      && !/^\s*[-*+]\s+/.test(lines[i])
      && !/^\s*\d+\.\s+/.test(lines[i])
      && !standaloneMathOpener(lines[i])) {
      para.push(lines[i]);
      i++;
    }
    blocks.push({ type: 'p', text: para.join('\n') });
  }
  return blocks;
}

function CodexMarkdown({ text }) {
  const blocks = useMemo(() => parseCodexBlocks(text), [text]);
  return (
    <div className="codex-answer-body codex-markdown">
      {blocks.map((block, index) => {
        const key = `b-${index}`;
        if (block.type === 'code') {
          return <pre key={key} className="codex-code-block" data-lang={block.lang || undefined}><code>{block.text}</code></pre>;
        }
        if (block.type === 'math') {
          const html = renderKatex(block.text, true, block.doubleEscaped);
          return html
            ? <div key={key} className="codex-math-block" dangerouslySetInnerHTML={{ __html: html }} />
            : <pre key={key} className="codex-code-block"><code>{block.text}</code></pre>;
        }
        if (block.type === 'rule') return <hr key={key} />;
        if (block.type === 'table') {
          const row = (cells, Cell, id) => <tr key={id}>{cells.map((cell, col) =>
            <Cell key={col}>{renderInline(cell, `${key}-${id}-${col}`)}</Cell>)}</tr>;
          return <div className="codex-md-table" key={key}><table>
            <thead>{row(block.headers, 'th', 'head')}</thead>
            <tbody>{block.rows.map((cells, id) => row(cells, 'td', id))}</tbody>
          </table></div>;
        }
        if (block.type === 'heading') {
          const Tag = block.level <= 2 ? 'h4' : 'h5';
          return <Tag key={key} className="codex-md-heading" data-level={block.level}>{renderInline(block.text, key)}</Tag>;
        }
        if (block.type === 'quote') {
          return <blockquote key={key} className="codex-md-quote">{renderInline(block.text, key)}</blockquote>;
        }
        if (block.type === 'ul') {
          return <ul key={key} className="codex-md-list">{block.items.map((item, j) => <li key={`${key}-${j}`}>{renderInline(item, `${key}-${j}`)}</li>)}</ul>;
        }
        if (block.type === 'ol') {
          return <ol key={key} className="codex-md-list">{block.items.map((item, j) => <li key={`${key}-${j}`}>{renderInline(item, `${key}-${j}`)}</li>)}</ol>;
        }
        return <p key={key}>{renderInline(block.text, key)}</p>;
      })}
    </div>
  );
}

// A PDF scroll, draft keystroke or chat poll does not invalidate unchanged math.
export default React.memo(CodexMarkdown);
