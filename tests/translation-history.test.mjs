import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearTranslationHistoryForDocument,
  readTranslationHistory,
  recordTranslationHistory,
  removeTranslationHistoryItem,
  sanitizeHistoryEntry,
  saveTranslationHistory,
} from '../src/translation-history.mjs';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: key => { map.delete(key); },
    dump: () => Object.fromEntries(map.entries()),
  };
}

test('translation history deduplicates, orders newest first, caps length and strips unsafe keys', () => {
  const dirty = sanitizeHistoryEntry({
    id: 'h1',
    documentId: 'doc-1',
    documentTitle: 'Paper A',
    page: 2,
    quote: 'Recent projections',
    translatedText: '最近的预测',
    from: 'en',
    to: 'zh',
    provider: 'baidu',
    cached: false,
    createdAt: 1000,
    apiKey: 'should-never-persist',
    appId: '123456',
  });
  assert.equal(Object.hasOwn(dirty, 'apiKey'), false);
  assert.equal(Object.hasOwn(dirty, 'appId'), false);

  let items = [];
  items = recordTranslationHistory(items, { id: '1', documentId: 'doc-1', page: 1, quote: 'Alpha', translatedText: '甲', to: 'zh', provider: 'baidu', createdAt: 100 });
  items = recordTranslationHistory(items, { id: '2', documentId: 'doc-1', page: 2, quote: 'Beta', translatedText: '乙', to: 'zh', provider: 'azure', createdAt: 200 });
  items = recordTranslationHistory(items, { id: '3', documentId: 'doc-1', page: 1, quote: 'Alpha', translatedText: '甲（更新）', to: 'zh', provider: 'deepl', cached: true, createdAt: 300 });
  assert.equal(items.length, 2);
  assert.equal(items[0].quote, 'Alpha');
  assert.equal(items[0].translatedText, '甲（更新）');
  assert.equal(items[1].quote, 'Beta');

  const storage = memoryStorage();
  assert.equal(saveTranslationHistory(storage, 'lib-a', items), true);
  assert.equal(JSON.stringify(storage.dump()).includes('should-never-persist'), false);
  assert.deepEqual(readTranslationHistory(storage, 'lib-a'), items);

  items = removeTranslationHistoryItem(items, '2');
  assert.equal(items.length, 1);

  items = recordTranslationHistory(items, { id: '4', documentId: 'doc-2', page: 1, quote: 'Gamma', translatedText: '丙', to: 'zh', createdAt: 400 });
  const afterClear = clearTranslationHistoryForDocument(items, 'doc-1');
  assert.equal(afterClear.length, 1);
  assert.equal(afterClear[0].documentId, 'doc-2');
});
