import express from 'express';
import multer from 'multer';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CURRENT_SCHEMA } from '../shared/library.mjs';
import { libraryIdentity } from '../shared/service-identity.mjs';
import { backupBeforeMigration, migrateBookmarks, registerBookmarksApi, validateEstablishedSchema } from './bookmarks.mjs';
import { registerCodexApi } from './codex-api.mjs';
import { registerDocumentsRoutes } from './documents-routes.mjs';
import {
  HttpError, localRequestOnly, objectBody, pageValue, rectanglesValue,
  serializeDocument, stringValue, uuidValue,
} from './http-helpers.mjs';
import { registerKnowledgeExport } from './knowledge-export.mjs';
import { migrateLibrary, registerLibraryApi } from './library.mjs';
import { hashUpload, parsePdf } from './pdf-ingest.mjs';
import { registerPluginApi } from './plugin-api.mjs';
import { createReaderRenderer } from './reader-render.mjs';
import { createSearchIndex } from './search-index.mjs';
import { registerThreadsApi, verifyDiscussionPdf } from './threads.mjs';
import { extractToc, readTocCalibration } from './toc.mjs';
import { registerTranslationApi } from './translation.mjs';
import { getVaultConfig } from './vault-config.mjs';
import { createVaultIndex } from './vault-index.mjs';
import { registerVaultRoutes } from './vault-routes.mjs';
import { createVaultStore } from './vault-store.mjs';

const rootDir = fileURLToPath(new URL('../', import.meta.url));

/** Create a local app with its own persistent database. The caller owns its HTTP server. */
export function createApp({
  dataDir,
  vaultDir = process.env.PAPERDESK_VAULT_DIR,
  vaultSubdir = process.env.PAPERDESK_VAULT_SUBDIR || 'Paperdesk',
  translationOptions,
  codexOptions,
} = {}) {
  const vaultConfig = vaultDir ? getVaultConfig({ vaultDir, vaultSubdir, dataDir: dataDir || process.env.PAPERDESK_DATA_DIR }) : null;
  dataDir = vaultConfig?.dataDir || dataDir || process.env.PAPERDESK_DATA_DIR || path.join(rootDir, 'data');
  dataDir = path.resolve(dataDir);
  const libraryId = libraryIdentity(vaultConfig?.libraryDir || dataDir);

  function expectedLibrary(value) {
    if (value === undefined) return;
    if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) throw new HttpError(400, '请提供有效的文献库身份。');
    if (value !== libraryId) {
      const error = new HttpError(409, '当前文献库已切换，请回到原文献库核对草稿；本次内容未读写。');
      error.code = 'LIBRARY_IDENTITY_MISMATCH';
      throw error;
    }
  }

  const vaultStore = vaultConfig
    ? createVaultStore({ vaultDir: vaultConfig.vaultDir, subdir: vaultConfig.vaultSubdir, recoveryDir: path.join(dataDir, 'recoveries', 'originals') })
    : null;
  const pdfDir = vaultStore?.pdfDir || path.join(dataDir, 'pdfs');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  if (!vaultStore) mkdirSync(pdfDir, { recursive: true, mode: 0o700 });
  const incomingDir = vaultStore ? path.join(dataDir, '.incoming') : path.join(pdfDir, '.incoming');
  mkdirSync(incomingDir, { recursive: true, mode: 0o700 });

  const db = new DatabaseSync(path.join(dataDir, 'paperdesk.sqlite'));
  let migrating = false;
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    const previousSchema = db.prepare('PRAGMA user_version').get().user_version;
    if (previousSchema > CURRENT_SCHEMA) throw new Error('文献库来自更新版本的 Paperdesk，请使用相应版本打开；未降级数据库。');
    validateEstablishedSchema(db, previousSchema);
    backupBeforeMigration(db, dataDir, previousSchema, CURRENT_SCHEMA);
    db.exec('PRAGMA journal_mode = WAL; BEGIN IMMEDIATE;');
    migrating = true;
    // Recheck under the write lock in case another process migrated first.
    if (db.prepare('PRAGMA user_version').get().user_version > CURRENT_SCHEMA) throw new Error('文献库来自更新版本的 Paperdesk，请使用相应版本打开；未降级数据库。');
    db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
        filename TEXT NOT NULL, page_count INTEGER NOT NULL, byte_size INTEGER NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, text_available INTEGER NOT NULL,
        notes_zh TEXT NOT NULL DEFAULT '', notes_en TEXT NOT NULL DEFAULT '', last_page INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS pages (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        page INTEGER NOT NULL, text TEXT NOT NULL, PRIMARY KEY(document_id, page)
      );
      CREATE TABLE IF NOT EXISTS annotations (
        id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        page INTEGER NOT NULL, quote TEXT NOT NULL, comment TEXT NOT NULL, color TEXT NOT NULL,
        rects TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'region'))
      );
      CREATE INDEX IF NOT EXISTS annotations_document ON annotations(document_id, page);
    `);
    if (!db.prepare('PRAGMA table_info(annotations)').all().some(column => column.name === 'kind')) {
      db.exec("ALTER TABLE annotations ADD COLUMN kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'region'));");
    }
    migrateLibrary(db);
    // Additive retry metadata only; original library rows and PDFs stay intact.
    // Kept in this same migration transaction so a failure restores schema 3.
    db.exec(`
      CREATE TABLE IF NOT EXISTS annotation_requests (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        request_id TEXT NOT NULL, request_hash TEXT NOT NULL, annotation_id TEXT NOT NULL,
        created_at INTEGER NOT NULL, PRIMARY KEY(document_id, request_id)
      );
      CREATE INDEX IF NOT EXISTS annotation_requests_expiry ON annotation_requests(created_at);
      CREATE TABLE IF NOT EXISTS reading_position_writers (
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        writer_id TEXT NOT NULL, sequence INTEGER NOT NULL, page INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, PRIMARY KEY(document_id, writer_id)
      );
      CREATE INDEX IF NOT EXISTS reading_position_writers_expiry ON reading_position_writers(updated_at);
    `);
    migrateBookmarks(db);
    db.exec(`PRAGMA user_version = ${CURRENT_SCHEMA}; COMMIT;`);
    migrating = false;
  } catch (error) {
    if (migrating) db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  let searchIndex;
  try { searchIndex = createSearchIndex(db); }
  catch (error) { db.close(); throw error; }

  const app = express();
  const vaultIndex = vaultStore ? createVaultIndex({ db, store: vaultStore, parsePdf, dataDir, HttpError }) : null;
  const ready = (vaultIndex ? vaultIndex.initialize() : Promise.resolve()).then(() => searchIndex.sync());
  // A rejected startup remains observable to both the launcher and HTTP callers.
  void ready.catch(() => {});

  let closed = false;
  let closing;
  function acceptingRequests(_req, _res, next) {
    if (closed) return next(new HttpError(503, '阅读服务正在关闭，请重新启动纸间后重试。'));
    next();
  }

  app.disable('x-powered-by');
  app.use(localRequestOnly);
  app.use(acceptingRequests);
  app.use('/api', async (_req, _res, next) => {
    try {
      await ready;
      if (closed) throw new HttpError(503, '阅读服务正在关闭，请重新启动后重试。');
      next();
    } catch (error) { next(error); }
  });
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Only reader snapshots carry a transient PNG. Keep the existing note limit.
  app.use('/api/reader-sessions', express.json({ limit: '2.5mb' }));
  app.use('/api/integrations/knowledge/export', express.json({ limit: '30mb' }));
  app.use(express.json({ limit: '2mb' }));
  app.use(acceptingRequests);

  // Opt in endpoint by endpoint. New routes, searches and general mutations
  // still require a complete vault projection by default.
  const scoped = express.Router();
  app.use(scoped);
  app.use('/api', async (_req, _res, next) => {
    if (vaultIndex) await vaultIndex.refresh();
    acceptingRequests(_req, _res, next);
  });

  const fullRefresh = new Set((process.env.XIREADER_FULL_REFRESH || '').split(',').map(key => key.trim()));
  const useFull = key => fullRefresh.has('all') || fullRefresh.has(key);

  const upload = multer({
    storage: multer.diskStorage({ destination: incomingDir, filename: (_req, _file, callback) => callback(null, `${randomUUID()}.upload`) }),
    limits: { files: 1, fields: 0, parts: 1 },
  }).single('file');

  function receiveUpload(req, res, next) {
    upload(req, res, error => {
      if (!error || error instanceof multer.MulterError) return next(error);
      if (['ENOSPC', 'EDQUOT', 'EACCES', 'EPERM', 'EIO', 'EROFS'].includes(error.code)) {
        return next(new HttpError(500, '无法写入临时 PDF，请检查数据目录权限和剩余磁盘空间后重试。'));
      }
      next(new HttpError(400, '上传内容不完整或格式不正确，请重新选择一个 PDF 文件后重试。'));
    });
  }

  let importQueue = Promise.resolve();
  function queueImport(work) {
    if (closed) return Promise.reject(new HttpError(503, '阅读服务正在关闭，请重新启动纸间后重试。'));
    const pending = importQueue.then(work);
    importQueue = pending.catch(() => {});
    return pending;
  }

  const findDocument = db.prepare('SELECT * FROM documents WHERE id = ?');
  const findHash = db.prepare('SELECT * FROM documents WHERE sha256 = ?');
  function ensureAvailableHash(sha256) {
    if (vaultIndex?.unavailableDocuments().some(record => record.document.sha256 === sha256))
      throw new HttpError(409, '此 PDF 已有关联笔记，请将原文件恢复到文献栏提示的位置。');
  }
  const findAnnotation = db.prepare('SELECT * FROM annotations WHERE id = ? AND document_id = ?');
  const findAnnotations = db.prepare('SELECT * FROM annotations WHERE document_id = ? ORDER BY page, created_at, id');
  const touchDocument = db.prepare('UPDATE documents SET updated_at = ? WHERE id = ?');
  const readerRenderer = createReaderRenderer();
  const tocCache = new Map();
  const pendingToc = new Set();

  function documentPdfPath(doc) {
    if (!vaultStore) return path.join(pdfDir, `${doc.id}.pdf`);
    const record = vaultStore.readDocument(doc.id);
    if (!record) throw new HttpError(409, '文献笔记文件缺失，请恢复原文件后重试；原 PDF 未被移动。');
    return record.pdfPath;
  }

  function documentToc(doc) {
    if (closed) return Promise.reject(new HttpError(503, '阅读服务正在关闭，请重新启动纸间后重试。'));
    const key = `${doc.id}:${doc.sha256}`;
    if (tocCache.has(key)) {
      const cached = tocCache.get(key);
      tocCache.delete(key);
      tocCache.set(key, cached);
      return cached;
    }
    const pending = (async () => {
      const source = vaultStore ? vaultStore.readPdfSnapshot(doc.id, doc.sha256) : pathToFileURL(documentPdfPath(doc));
      try {
        const toc = await extractToc(source, { getPageTexts: () => db.prepare('SELECT page, text FROM pages WHERE document_id = ? ORDER BY page').all(doc.id) });
        return await readTocCalibration(toc, dataDir, doc);
      } catch {
        throw new HttpError(422, '暂时无法读取这份 PDF 的目录，请检查原始文件后重试。');
      }
    })();
    // Cache eviction must not make a still-running task invisible to close().
    pendingToc.add(pending);
    void pending.then(() => pendingToc.delete(pending), () => pendingToc.delete(pending));
    tocCache.set(key, pending);
    if (tocCache.size > 8) tocCache.delete(tocCache.keys().next().value);
    void pending.catch(() => { if (tocCache.get(key) === pending) tocCache.delete(key); });
    return pending;
  }

  function indexedDocument(id) {
    const unavailable = vaultIndex?.unavailableDocument(id);
    if (unavailable) throw new HttpError(409, `《${unavailable.document.title}》的 PDF 需要核对。请在文献栏查看文件状态。`);
    const row = findDocument.get(id);
    if (!row) throw new HttpError(404, '没有找到这篇文献。');
    return row;
  }

  function documentOr404(id) {
    if (vaultIndex && !vaultIndex.insideTransaction) vaultIndex.syncKnown();
    return indexedDocument(id);
  }

  async function loadScopedDocument(id) {
    if (vaultIndex) await vaultIndex.refreshDocument(id);
    if (closed) throw new HttpError(503, '阅读服务正在关闭，请重新启动后重试。');
    return indexedDocument(id);
  }

  function annotationOr404(id, documentId) {
    const row = findAnnotation.get(id, documentId);
    if (!row) throw new HttpError(404, '没有找到这条批注。');
    return row;
  }

  function transaction(work) {
    if (vaultIndex) return vaultIndex.transaction(work);
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function readScope(key) {
    return useFull(key) ? { reader: app, readingDocument: documentOr404 }
      : { reader: scoped, readingDocument: loadScopedDocument };
  }

  const { reader, readingDocument } = readScope('reader');
  const pluginApi = registerPluginApi({
    app, db, dataDir: vaultConfig?.libraryDir || dataDir, documentOr404, serializeDocument, transaction,
    ...readScope('plugin'), revoke: scoped,
    HttpError, objectBody, stringValue, pageValue, rectanglesValue,
    verifyEvidenceDocument: doc => verifyDiscussionPdf(doc, documentPdfPath(doc), HttpError),
  });
  let discussionStore;
  try {
    discussionStore = registerThreadsApi({
      app, db, dataDir, vaultStore, libraryId, documentOr404,
      verifyDocument: doc => verifyDiscussionPdf(doc, documentPdfPath(doc), HttpError),
      HttpError, objectBody, uuidValue, stringValue, pageValue,
    });
  } catch (error) { pluginApi.close(); db.close(); throw error; }

  // Older AI modules expect the full router and a synchronous lookup.
  // Only a scope-aware module opts into the asynchronous single-document path.
  const codexApi = registerCodexApi({
    app, db, dataDir, vaultStore, libraryId,
    documentOr404, ...readScope('ai'),
    verifyDocument: doc => verifyDiscussionPdf(doc, documentPdfPath(doc), HttpError),
    HttpError, objectBody, uuidValue, options: codexOptions,
  });
  registerLibraryApi({ app, db, documentOr404, serializeDocument, transaction, HttpError, objectBody });
  registerBookmarksApi({ app, reader, readingDocument, db, documentOr404, transaction, HttpError, objectBody, uuidValue, pageValue });
  registerKnowledgeExport({ app, reader, readingDocument, vaultStore, answerForExport: codexApi.answerForExport, documentOr404, HttpError, objectBody, stringValue, uuidValue, pageValue, rectanglesValue });
  const translationApi = registerTranslationApi({ app, dataDir, HttpError, options: translationOptions });

  scoped.get('/api/health', (_req, res) => res.json({ ok: true }));
  registerVaultRoutes({
    app, scoped, db, dataDir, vaultConfig, vaultStore, vaultIndex,
    expectedLibrary, queueImport, ensureAvailableHash,
    findDocument, findHash, documentOr404, parsePdf,
  });
  registerDocumentsRoutes({
    app, scoped, reader, db, pdfDir, vaultStore, vaultIndex, searchIndex, readerRenderer,
    expectedLibrary, receiveUpload, queueImport, ensureAvailableHash,
    findDocument, findHash, findAnnotation, findAnnotations, touchDocument,
    documentPdfPath, documentToc, documentOr404, readingDocument, annotationOr404,
    transaction, useFull, parsePdf, hashUpload, verifyDiscussionPdf,
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: '没有找到这个接口。' }));
  app.use('/examples', express.static(path.join(rootDir, 'public/examples'), { dotfiles: 'deny', index: false }));
  const distDir = path.join(rootDir, 'dist');
  app.use(express.static(distDir, { dotfiles: 'deny', index: false }));
  app.get('/', (_req, res, next) => {
    if (existsSync(path.join(distDir, 'index.html'))) res.sendFile('index.html', { root: distDir });
    else next(new HttpError(503, '界面尚未构建，请先运行 npm run build，或使用开发启动方式。'));
  });
  app.use((_req, res) => res.status(404).json({ error: '没有找到这个资源。' }));
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    if (error instanceof multer.MulterError) {
      return res.status(400).json({ error: '请仅上传一个 PDF，文件字段名应为 file，不要附加其他文件或字段。' });
    }
    if (error.type === 'entity.too.large') return res.status(413).json({ error: '请求内容过大，请缩短笔记或批注。' });
    if (error instanceof SyntaxError && error.status === 400) return res.status(400).json({ error: 'JSON 格式不正确。' });
    if (error instanceof HttpError || (error.name === 'VaultError' && error.status === 409)) {
      const payload = { error: error.message };
      if (['NOTES_VERSION_CONFLICT', 'VAULT_FILE_CONFLICT', 'LIBRARY_IDENTITY_MISMATCH', 'DISCUSSION_SAVE_UNCERTAIN'].includes(error.code)) {
        payload.code = error.code;
        if (error.conflictPreserved === true) payload.conflictPreserved = true;
      }
      return res.status(error.status).json(payload);
    }
    console.error('Paperdesk request failed:', error);
    res.status(500).json({ error: '本地读写失败，请检查数据目录权限和剩余磁盘空间后重试。' });
  });

  return {
    app, ready,
    close() {
      if (closing) return closing;
      closed = true;
      pluginApi.close();
      closing = (async () => {
        try {
          // Forced HTTP disconnection does not cancel asynchronous PDF work.
          // Keep SQLite open until every admitted import and TOC task settles.
          const [resources] = await Promise.all([
            Promise.allSettled([
              Promise.resolve().then(() => codexApi.close()),
              Promise.resolve().then(() => translationApi.close()),
              Promise.resolve().then(() => readerRenderer.close()),
            ]),
            Promise.allSettled([ready, vaultIndex?.settle(), importQueue, ...pendingToc]),
          ]);
          const failures = resources.filter(result => result.status === 'rejected');
          if (failures.length) throw new AggregateError(failures.map(result => result.reason), '本机阅读资源未能完整关闭。');
        } finally {
          tocCache.clear();
          try { discussionStore.close(); } finally { db.close(); }
        }
      })();
      return closing;
    },
  };
}
