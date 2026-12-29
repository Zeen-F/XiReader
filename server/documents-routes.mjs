import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { MAX_NOTE_LENGTH, mergeNotes } from '../shared/notes.mjs';
import {
  HttpError, annotationKind, blockquote, colorValue, markdownText, objectBody,
  originalFilename, pageValue, positionSequenceValue, rectanglesValue,
  serializeAnnotation, serializeDocument, stringValue, uuidValue,
} from './http-helpers.mjs';
import { notesRevision, revisionValue } from './plugin-api.mjs';
import { ReaderRenderError, readerPageQuery, readerPageText } from './reader-render.mjs';

const RETRY_RETENTION_MS = 30 * 86400_000;
const MAX_RETRY_RECORDS = 10_000;

export function registerDocumentsRoutes({
  app, scoped, reader, db, pdfDir, vaultStore, vaultIndex, searchIndex, readerRenderer,
  expectedLibrary, receiveUpload, queueImport, ensureAvailableHash,
  findDocument, findHash, findAnnotation, findAnnotations, touchDocument,
  documentPdfPath, documentToc, documentOr404, readingDocument, annotationOr404,
  transaction, useFull, parsePdf, hashUpload, verifyDiscussionPdf,
}) {
  app.get('/api/documents', (_req, res) => {
    res.json({ documents: db.prepare('SELECT * FROM documents ORDER BY updated_at DESC, id').all().map(serializeDocument) });
  });

  app.post('/api/documents', receiveUpload, async (req, res) => {
    if (!req.file) throw new HttpError(400, '请选择一个 PDF 文件。');
    const temporaryPath = req.file.path;
    let result;
    try {
      result = await queueImport(async () => {
        await chmod(temporaryPath, 0o600);
        const sha256 = await hashUpload(temporaryPath);
        ensureAvailableHash(sha256);
        const duplicate = findHash.get(sha256);
        if (duplicate) return { document: serializeDocument(duplicate), duplicate: true };
        // One parser per app runtime; large concurrent uploads wait on disk.
        const parsed = await parsePdf(temporaryPath);
        if (vaultIndex) {
          await vaultIndex.refresh();
          ensureAvailableHash(sha256);
          const currentDuplicate = findHash.get(sha256);
          if (currentDuplicate) return { document: serializeDocument(currentDuplicate), duplicate: true };
        }
        const id = randomUUID();
        const filename = originalFilename(req.file.originalname);
        const title = parsed.title || filename.replace(/\.pdf$/i, '').slice(0, 500) || '未命名文献';
        const now = new Date().toISOString();
        const insertImported = () => {
          db.prepare(`INSERT INTO documents(id, sha256, title, filename, page_count, byte_size,
            created_at, updated_at, text_available) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
            id, sha256, title, filename, parsed.pages.length, req.file.size, now, now, Number(parsed.textAvailable),
          );
          const insertPage = db.prepare('INSERT INTO pages(document_id, page, text) VALUES (?, ?, ?)');
          parsed.pages.forEach((text, index) => insertPage.run(id, index + 1, text));
        };
        if (vaultStore) {
          // Uploads are copied across volumes into an exclusive managed file;
          // selected version-2 originals never enter this cleanup path.
          const imported = vaultStore.importPdf(id, temporaryPath, sha256, req.file.size);
          try { vaultIndex.commitImported(id, undefined, insertImported); }
          catch (error) {
            if (!existsSync(vaultStore.notePath(id))) {
              try { vaultStore.discardImportedPdf(imported); }
              catch { throw new HttpError(409, 'PDF 导入未完成，本次副本无法自动恢复。请核对知识库文件与库外恢复资料；外部原文件未被改写。'); }
            }
            const committedDuplicate = findHash.get(sha256);
            if (committedDuplicate) return { document: serializeDocument(committedDuplicate), duplicate: true };
            throw error;
          }
          return { document: serializeDocument(findDocument.get(id)), duplicate: false };
        }
        const pdfPath = path.join(pdfDir, `${id}.pdf`);
        let transactionOpen = false;
        let moved = false;
        try {
          await rename(temporaryPath, pdfPath);
          moved = true;
          // No await between BEGIN and COMMIT: concurrent requests cannot share a transaction.
          db.exec('BEGIN IMMEDIATE');
          transactionOpen = true;
          insertImported();
          db.exec('COMMIT');
          transactionOpen = false;
        } catch (error) {
          if (transactionOpen) db.exec('ROLLBACK');
          if (moved) await unlink(pdfPath).catch(() => {});
          const committedDuplicate = findHash.get(sha256);
          if (committedDuplicate) return { document: serializeDocument(committedDuplicate), duplicate: true };
          throw error;
        }
        return { document: serializeDocument(findDocument.get(id)), duplicate: false };
      });
    } finally {
      await unlink(temporaryPath).catch(error => { if (error.code !== 'ENOENT') console.error('Cannot remove temporary PDF:', error.message); });
    }
    res.status(result.duplicate ? 200 : 201).json(result);
  });

  reader.get('/api/documents/:id', async (req, res) => {
    expectedLibrary(req.query.expectedLibraryId);
    const doc = await readingDocument(req.params.id);
    if (Object.hasOwn(req.query, 'expectedPdfSha256')) {
      if (!req.query.expectedLibraryId) throw new HttpError(400, '核对 PDF 来源时必须同时提供文献库身份。');
      revisionValue(req.query.expectedPdfSha256, HttpError);
      if (req.query.expectedPdfSha256 !== doc.sha256) throw new HttpError(409, 'PDF 来源版本已变化，请重新核对原文献。');
      verifyDiscussionPdf(doc, documentPdfPath(doc), HttpError);
    }
    res.json({ document: serializeDocument(doc), annotations: findAnnotations.all(req.params.id).map(serializeAnnotation) });
  });

  reader.get('/api/documents/:id/file', async (req, res, next) => {
    const doc = await readingDocument(req.params.id);
    res.type('application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="paper.pdf"');
    if (vaultStore) {
      const buffer = vaultStore.readPdfSnapshot(doc.id, doc.sha256);
      res.setHeader('Accept-Ranges', 'bytes');
      const ranges = req.headers.range ? req.range(buffer.length, { combine: true }) : undefined;
      if (ranges === -1) { res.setHeader('Content-Range', `bytes */${buffer.length}`); return next(new HttpError(416, '请求的 PDF 字节范围无效。')); }
      if (Array.isArray(ranges) && ranges.type === 'bytes' && ranges.length === 1) {
        const { start, end } = ranges[0];
        res.setHeader('Content-Range', `bytes ${start}-${end}/${buffer.length}`);
        return res.status(206).send(buffer.subarray(start, end + 1));
      }
      return res.send(buffer);
    }
    // The library may live under .local; only this DB-selected PDF route may
    // traverse a hidden parent directory. Global static routes remain restricted.
    res.sendFile(documentPdfPath(doc), { dotfiles: 'allow' }, (error) => {
      if (!error || res.headersSent) return;
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) {
        return next(new HttpError(vaultStore ? 409 : 404, '原始 PDF 文件已丢失，请检查本地数据目录。'));
      }
      if (error.status === 416) return next(new HttpError(416, '请求的 PDF 字节范围无效。'));
      next(new HttpError(500, '暂时无法读取原始 PDF，请检查数据目录权限和文件状态后重试。'));
    });
  });

  reader.get('/api/documents/:id/toc', async (req, res) => {
    res.json(await documentToc(await readingDocument(req.params.id)));
  });

  reader.get('/api/documents/:id/reader-page', async (req, res) => {
    const doc = await readingDocument(req.params.id);
    try {
      const { page, width } = readerPageQuery(req.query, doc.page_count);
      const text = db.prepare('SELECT text FROM pages WHERE document_id = ? AND page = ?').get(doc.id, page)?.text ?? '';
      const source = vaultStore ? vaultStore.readPdfSnapshot(doc.id, doc.sha256) : documentPdfPath(doc);
      const rendered = await readerRenderer.render(source, page, width);
      res.json({ documentId: doc.id, page, ...rendered, ...readerPageText(text) });
    } catch (error) {
      if (error instanceof ReaderRenderError) throw new HttpError(error.status, error.message);
      throw error;
    }
  });

  scoped.patch('/api/documents/:id', async (req, res) => {
    const body = objectBody(req.body, ['title', 'notesZh', 'notesEn', 'lastPage', 'expectedNotesRevision', 'positionWriterId', 'positionSequence', 'expectedLibraryId']);
    expectedLibrary(body.expectedLibraryId);
    if (Object.hasOwn(body, 'expectedNotesRevision')) revisionValue(body.expectedNotesRevision, HttpError);
    const sequencedPosition = Object.hasOwn(body, 'positionWriterId') || Object.hasOwn(body, 'positionSequence');
    let writerId, sequence, positionStale = false, positionReplayed = false;
    if (sequencedPosition) {
      if (!Object.hasOwn(body, 'lastPage') || Object.keys(body).some(key => !['lastPage', 'positionWriterId', 'positionSequence', 'expectedLibraryId'].includes(key))) {
        throw new HttpError(400, '带序号的阅读位置请求只能包含 lastPage、positionWriterId 和 positionSequence。');
      }
      writerId = uuidValue(body.positionWriterId, '阅读窗口');
      sequence = positionSequenceValue(body.positionSequence);
    }
    const localPosition = vaultIndex && sequencedPosition && !useFull('position');
    if (vaultIndex && !localPosition) await vaultIndex.refresh();
    const write = () => {
      const doc = documentOr404(req.params.id);
      if (!Object.keys(body).some(key => !['expectedNotesRevision', 'expectedLibraryId'].includes(key))) return serializeDocument(doc);
      const changesNotes = Object.hasOwn(body, 'notesZh') || Object.hasOwn(body, 'notesEn');
      if (vaultIndex && changesNotes && !Object.hasOwn(body, 'expectedNotesRevision')) throw new HttpError(400, '保存到 Obsidian 仓库需要笔记版本，请先读取当前笔记后重试。');
      if (vaultIndex && Object.hasOwn(body, 'notesEn') && body.notesEn !== '') throw new HttpError(400, 'Obsidian 仓库使用统一 Markdown 正文，请把内容保存到 notesZh，并将 notesEn 留空。');
      if (changesNotes && Object.hasOwn(body, 'expectedNotesRevision') && body.expectedNotesRevision !== notesRevision(doc)) {
        const conflict = new HttpError(409, '笔记已在其他窗口或插件中更新，请先读取最新笔记再合并保存。');
        conflict.code = 'NOTES_VERSION_CONFLICT';
        if (vaultIndex) {
          vaultIndex.preserveConflict(doc.id, mergeNotes(
            Object.hasOwn(body, 'notesZh') ? stringValue(body.notesZh, '笔记', MAX_NOTE_LENGTH) : doc.notes_zh,
            Object.hasOwn(body, 'notesEn') ? stringValue(body.notesEn, '英文笔记', 250_000) : doc.notes_en));
          conflict.conflictPreserved = true;
        }
        throw conflict;
      }
      const title = Object.hasOwn(body, 'title') ? stringValue(body.title, '文献标题', 500, { nonempty: true, trim: true }) : doc.title;
      const zh = Object.hasOwn(body, 'notesZh') ? stringValue(body.notesZh, '笔记', MAX_NOTE_LENGTH) : doc.notes_zh;
      const en = Object.hasOwn(body, 'notesEn') ? stringValue(body.notesEn, '英文笔记', 250_000) : doc.notes_en;
      if (changesNotes && mergeNotes(zh, en).length > MAX_NOTE_LENGTH) throw new HttpError(400, `笔记内容最多 ${MAX_NOTE_LENGTH.toLocaleString('en-US')} 个字符。`);
      const lastPage = Object.hasOwn(body, 'lastPage') ? pageValue(body.lastPage, doc.page_count) : doc.last_page;
      if (sequencedPosition) {
        const now = Date.now();
        const cutoff = now - RETRY_RETENTION_MS;
        if (localPosition) db.prepare('DELETE FROM reading_position_writers WHERE document_id = ? AND updated_at <= ?').run(doc.id, cutoff);
        else db.prepare('DELETE FROM reading_position_writers WHERE updated_at <= ?').run(cutoff);
        const writer = db.prepare('SELECT sequence, page FROM reading_position_writers WHERE document_id = ? AND writer_id = ?').get(doc.id, writerId);
        if (writer && sequence <= writer.sequence) {
          if (sequence === writer.sequence && lastPage !== writer.page) throw new HttpError(409, '同一阅读位置序号不能用于不同页码。');
          positionStale = sequence < writer.sequence;
          positionReplayed = !positionStale;
          return serializeDocument(doc);
        }
        if (!writer && db.prepare('SELECT COUNT(*) AS count FROM reading_position_writers WHERE updated_at > ?').get(cutoff).count >= MAX_RETRY_RECORDS) {
          throw new HttpError(429, '阅读位置保护记录已达到上限，请稍后重试；本次位置未保存。');
        }
        db.prepare(`INSERT INTO reading_position_writers(document_id, writer_id, sequence, page, updated_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(document_id, writer_id) DO UPDATE SET sequence = excluded.sequence, page = excluded.page, updated_at = excluded.updated_at`)
          .run(doc.id, writerId, sequence, lastPage, now);
      }
      db.prepare('UPDATE documents SET title = ?, notes_zh = ?, notes_en = ?, last_page = ?, updated_at = ? WHERE id = ?')
        .run(title, zh, en, lastPage, new Date().toISOString(), doc.id);
      return serializeDocument(findDocument.get(doc.id));
    };
    const document = localPosition ? await vaultIndex.positionTransaction(req.params.id, write) : transaction(write);
    res.json(sequencedPosition ? { document, positionStale, positionReplayed } : { document });
  });

  app.post('/api/documents/:id/annotations', (req, res) => {
    const body = objectBody(req.body, ['page', 'kind', 'quote', 'comment', 'color', 'rects', 'requestId']);
    const requestId = Object.hasOwn(body, 'requestId') ? uuidValue(body.requestId, '批注请求') : null;
    const kind = Object.hasOwn(body, 'kind') ? annotationKind(body.kind) : 'text';
    const quote = kind === 'region' && !Object.hasOwn(body, 'quote') ? '' : stringValue(body.quote, '选中文字', 50_000, { nonempty: kind === 'text' });
    if (kind === 'region' && quote !== '') throw new HttpError(400, '区域批注不包含选中文字，请省略 quote 或传入空字符串。');
    const comment = Object.hasOwn(body, 'comment') ? stringValue(body.comment, '批注评论', 20_000) : '';
    const color = colorValue(body.color);
    const rects = rectanglesValue(body.rects);
    if (kind === 'region' && rects.length !== 1) throw new HttpError(400, '区域批注必须包含恰好一个页面内的矩形区域。');
    const result = transaction(() => {
      const doc = documentOr404(req.params.id);
      const page = pageValue(body.page, doc.page_count);
      const requestHash = createHash('sha256').update(JSON.stringify({ page, kind, quote, comment, color, rects })).digest('hex');
      const timestamp = Date.now();
      if (requestId) {
        db.prepare('DELETE FROM annotation_requests WHERE created_at <= ?').run(timestamp - RETRY_RETENTION_MS);
        const prior = db.prepare('SELECT request_hash, annotation_id FROM annotation_requests WHERE document_id = ? AND request_id = ?').get(doc.id, requestId);
        if (prior) {
          if (prior.request_hash !== requestHash) throw new HttpError(409, '此批注请求标识已用于不同内容，请先核对原请求结果。');
          const saved = findAnnotation.get(prior.annotation_id, doc.id);
          if (!saved) throw new HttpError(409, '此请求创建的批注已被删除，请核对后重新创建批注。');
          return { annotation: serializeAnnotation(saved), replayed: true };
        }
        if (db.prepare('SELECT COUNT(*) AS count FROM annotation_requests').get().count >= MAX_RETRY_RECORDS) {
          throw new HttpError(429, '批注重试保护记录已达到上限，请稍后重试；本次批注未创建。');
        }
      }
      const id = randomUUID(), now = new Date(timestamp).toISOString();
      db.prepare(`INSERT INTO annotations(id, document_id, page, kind, quote, comment, color, rects, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, doc.id, page, kind, quote, comment, color, JSON.stringify(rects), now, now);
      touchDocument.run(now, doc.id);
      if (requestId) db.prepare('INSERT INTO annotation_requests(document_id, request_id, request_hash, annotation_id, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(doc.id, requestId, requestHash, id, timestamp);
      return { annotation: serializeAnnotation(findAnnotation.get(id, doc.id)), replayed: false };
    });
    res.status(result.replayed ? 200 : 201).json(result);
  });

  app.patch('/api/documents/:id/annotations/:annotationId', (req, res) => {
    const body = objectBody(req.body, ['comment', 'color', 'expectedAnnotationUpdatedAt']);
    const expected = Object.hasOwn(body, 'expectedAnnotationUpdatedAt') ? stringValue(body.expectedAnnotationUpdatedAt, '批注版本', 100, { nonempty: true }) : null;
    const annotation = transaction(() => {
      documentOr404(req.params.id);
      const saved = annotationOr404(req.params.annotationId, req.params.id);
      const comment = Object.hasOwn(body, 'comment') ? stringValue(body.comment, '批注评论', 20_000) : saved.comment;
      const color = Object.hasOwn(body, 'color') ? colorValue(body.color) : saved.color;
      if (comment === saved.comment && color === saved.color) return serializeAnnotation(saved);
      if (expected !== null && expected !== saved.updated_at) throw new HttpError(409, '批注已在其他窗口更新，请先读取最新评论再合并保存。');
      // updatedAt is also the edit token; even two same-millisecond writes differ.
      const prior = Date.parse(saved.updated_at);
      const now = new Date(Math.max(Date.now(), Number.isFinite(prior) ? prior + 1 : 0)).toISOString();
      db.prepare('UPDATE annotations SET comment = ?, color = ?, updated_at = ? WHERE id = ?')
        .run(comment, color, now, saved.id);
      touchDocument.run(now, req.params.id);
      return serializeAnnotation(findAnnotation.get(saved.id, req.params.id));
    });
    res.json({ annotation });
  });

  app.delete('/api/documents/:id/annotations/:annotationId', (req, res) => {
    transaction(() => {
      documentOr404(req.params.id);
      annotationOr404(req.params.annotationId, req.params.id);
      db.prepare('DELETE FROM annotations WHERE id = ? AND document_id = ?').run(req.params.annotationId, req.params.id);
      touchDocument.run(new Date().toISOString(), req.params.id);
    });
    res.json({ ok: true });
  });

  app.get('/api/search', (req, res) => {
    const query = stringValue(req.query.q ?? '', '搜索内容', 500);
    if (req.query.scoped === '1') {
      const sources = typeof req.query.sources === 'string' ? req.query.sources.split(',') : ['title'];
      const documentIds = typeof req.query.documentIds === 'string' ? req.query.documentIds.split(',') : [];
      const offset = Number(req.query.offset ?? 0), limit = Number(req.query.limit ?? 20);
      if (Object.keys(req.query).some(key => !['q', 'scoped', 'sources', 'documentIds', 'offset', 'limit'].includes(key))
          || !sources.length || sources.length > 4 || !sources.every(source => ['title', 'text', 'notes', 'annotation'].includes(source))
          || documentIds.length > 20 || !documentIds.every(id => /^[0-9a-f-]{36}$/i.test(id))
          || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000
          || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new HttpError(400, '搜索范围或分页参数无效。');
      return res.json(searchIndex.searchScoped(query, { sources, documentIds, offset, limit }));
    }
    res.json({ results: searchIndex.search(query) });
  });

  app.post('/api/search/rebuild', (req, res) => {
    objectBody(req.body, []);
    searchIndex.rebuild();
    res.json({ ok: true });
  });

  app.get('/api/documents/:id/export', (req, res) => {
    const doc = documentOr404(req.params.id);
    const annotations = findAnnotations.all(doc.id);
    const parts = [
      `# ${markdownText(doc.title.replace(/[\r\n]+/g, ' '))}`,
      `原始文件：${markdownText(doc.filename)}  \n页数：${doc.page_count}  \n导出时间：${new Date().toISOString()}`,
      '## 笔记', mergeNotes(doc.notes_zh, doc.notes_en) || '（暂无笔记）',
      '## 阅读批注',
    ];
    if (!annotations.length) parts.push('（暂无批注）');
    annotations.forEach((annotation, index) => {
      if (annotation.kind === 'region') {
        const rect = JSON.parse(annotation.rects)[0];
        parts.push(`### ${index + 1}. 第 ${annotation.page} 页 · 区域批注 · ${annotation.color}`);
        parts.push(`区域坐标（归一化 0–1）：x=${rect.x}, y=${rect.y}, width=${rect.width}, height=${rect.height}`);
      } else {
        parts.push(`### ${index + 1}. 第 ${annotation.page} 页 · ${annotation.color}`);
        parts.push(blockquote(annotation.quote));
      }
      parts.push(annotation.comment ? `评论：\n\n${markdownText(annotation.comment)}` : '（无评论）');
    });
    const bookmarks = db.prepare('SELECT page,title FROM bookmarks WHERE document_id = ? ORDER BY page,id').all(doc.id);
    if (bookmarks.length) parts.push('## 页面书签', ...bookmarks.map(bookmark => `- PDF 第 ${bookmark.page} 页 · ${markdownText(bookmark.title)}`));
    const safeTitle = doc.title.replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_').slice(0, 100) || 'paper';
    const downloadName = encodeURIComponent(`${safeTitle}.md`).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    res.setHeader('Content-Disposition', `attachment; filename="paperdesk-${doc.id}.md"; filename*=UTF-8''${downloadName}`);
    res.type('text/markdown; charset=utf-8').send(`${parts.join('\n\n')}\n`);
  });
}
