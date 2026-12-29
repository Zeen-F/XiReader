import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { codexMessageSource } from '../shared/codex-message-source.mjs';
import { answerForNote, answerParagraphs, insertThought, notebookEntries, prefersReading } from '../src/note-sections.mjs';

const source = codexMessageSource({
  libraryId: 'a'.repeat(64), documentId: randomUUID(), sessionId: randomUUID(), requestId: randomUUID(),
});
const old = `Codex AI 解读 · PDF 第 3 页（用户选择保存，请核对原文）\n\n**结论**\n\n## 推导\n\n$g_m R$\n\n[查看原对话](${source})`;
const item = { id: 'answer', text: '  第一段\r\n\r\n第二段\r\n\r\n**第三段**  ' };
const turn = { status: 'completed', items: [item], snapshot: { included: true, page: 1, selection: { page: 3 } } };
const selection = { original: item.text, indices: [0, 2] };

test('legacy answers, free prose and page thoughts retain order and the exact original Markdown', () => {
  const raw = `## 标题\r\n\r\n${old.replaceAll('\n', '\r\n')}\r\n\r\n其他内容`;
  const entries = notebookEntries(raw);
  assert.deepEqual(entries.map(e => e.kind), ['markdown', 'answer', 'markdown']);
  assert.equal(entries[1].page, 3);
  assert.equal(entries[1].source.url, source);
  assert.match(entries[1].text, /## 推导/);
  const at = entries[1].end;
  const withThought = insertThought(raw, at, 3, '比较两种拓扑。');
  assert.ok(withThought.startsWith(raw.slice(0, at)) && withThought.endsWith(raw.slice(at)));
  assert.equal(insertThought(raw, at, 3, ''), raw);
  const amended = notebookEntries(withThought + '\n\n' + old);
  assert.deepEqual(amended.map(e => e.kind), ['markdown', 'answer', 'thought', 'markdown', 'answer']);
  assert.equal(amended.at(-1).text, '**结论**\n\n## 推导\n\n$g_m R$');
  const thought = amended[2];
  assert.equal(thought.text, '比较两种拓扑。');
  const updated = insertThought(withThought, thought.start, thought.page, '修改\n\n## 标题\n\n下一行', thought.end);
  assert.equal(notebookEntries(updated)[2].text, '修改\n\n## 标题\n\n下一行');
  assert.equal(notebookEntries(updated)[3].text, '其他内容');
  assert.equal(prefersReading(old), true);
  assert.equal(prefersReading(''), false);
  assert.equal(prefersReading('*强调*'), true);
  assert.equal(prefersReading('$$\nx^2\n$$'), true);
});

test('fenced examples and display equations are not split by blank lines or turned into live references', () => {
  const blocks = ['```js\n' + old + '\n\nx\n```', '$$\na\n\nb\n$$', '\\[\nx\n\ny\n\\]', '~~~\na\n\nb\n~~~'];
  const raw = blocks.join('\n\n');
  assert.deepEqual(answerParagraphs(raw), blocks);
  assert.deepEqual(notebookEntries(raw).map(e => e.kind), ['markdown']);
  assert.equal(notebookEntries(old.replace(source, source + 'invalid'))[0].kind, 'markdown');
  assert.equal(notebookEntries(old.replace('Codex AI 解读', '改过的标题')).at(-1).source.url, source);
});

test('only the chosen paragraphs of a verified final answer can appear in a note', () => {
  const subset = answerForNote(turn, item.id, selection, source);
  assert.ok(!subset.includes('第二段'));
  assert.ok(subset.includes('第一段\n\n**第三段**'));
  const [entry] = notebookEntries(subset);
  assert.equal(entry.type, '摘录');
  assert.equal(entry.page, 3);
  assert.equal(entry.source.url, source);
  for (const indices of [[], [-1], [0, 0], [2, 1], [3], ['0']])
    assert.throws(() => answerForNote(turn, item.id, { ...selection, indices }, source));
  for (const change of [{ status: 'interrupted' }, { answerTruncated: true }, { retrying: true },
    { items: [{ ...item, text: '已变化' }] }, { items: [item, { ...item, id: 'different' }] }])
    assert.throws(() => answerForNote({ ...turn, ...change }, item.id, selection, source));
});

test('full answer preserves whitespace and unattached reading pages are never claimed as evidence', () => {
  const full = answerForNote({ ...turn, engine: 'antigravity-cli', snapshot: { page: 7, included: false } },
    item.id, { ...selection, indices: [0, 1, 2] }, source);
  assert.ok(full.includes(item.text));
  assert.ok(full.includes('未附原文') && !full.includes('第 7 页'));
  const [entry] = notebookEntries(full);
  assert.equal(entry.page, null);
  assert.equal(entry.label, 'Antigravity');
  assert.equal(entry.type, '解读');
});
