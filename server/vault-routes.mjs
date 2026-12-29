import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { MAX_NOTE_LENGTH } from '../shared/notes.mjs';
import { HttpError, objectBody, originalFilename, serializeDocument, stringValue } from './http-helpers.mjs';
import { revisionValue } from './plugin-api.mjs';
import { listVaultPdfs } from './vault-pdfs.mjs';

export function registerVaultRoutes({
  app, scoped, db, dataDir, vaultConfig, vaultStore, vaultIndex,
  expectedLibrary, queueImport, ensureAvailableHash,
  findDocument, findHash, documentOr404, parsePdf,
}) {
  app.get('/api/storage', (_req, res) => res.json({
    mode: vaultStore ? 'vault' : 'library',
    vaultName: vaultConfig ? path.basename(vaultConfig.vaultDir) : null,
    subdir: vaultConfig?.vaultSubdir || null,
    documentCount: db.prepare('SELECT COUNT(*) AS count FROM documents').get().count + (vaultIndex?.unavailableDocuments().length ?? 0),
  }));

  scoped.post('/api/storage/refresh', async (_req, res) => {
    if (vaultIndex) await vaultIndex.refresh();
    res.json({ ok: true });
  });

  // Inventory must not parse or automatically index PDF bodies.
  scoped.get('/api/vault/pdfs', (_req, res) => {
    if (!vaultStore) throw new HttpError(400, '当前使用独立文献库，请先连接 Obsidian 仓库。');
    const inventory = listVaultPdfs({ vaultDir: vaultStore.vaultDir, documents: vaultIndex.pdfReferences() });
    const issues = vaultIndex.pdfIssues();
    res.json(issues.length ? { ...inventory, issues } : inventory);
  });

  app.post('/api/vault/pdfs/:id/accept-replacement', async (req, res) => {
    if (!vaultIndex) throw new HttpError(400, '当前未连接 Obsidian 仓库。');
    const body = objectBody(req.body, ['expectedLibraryId', 'oldHash', 'newHash', 'noteToken']);
    for (const value of [body.expectedLibraryId, body.oldHash, body.newHash, body.noteToken]) revisionValue(value, HttpError);
    expectedLibrary(body.expectedLibraryId);
    const id = req.params.id;
    await queueImport(async () => {
      await vaultIndex.refresh();
      const record = vaultIndex.unavailableDocument(id);
      if (!record && findDocument.get(id)?.sha256 === body.newHash) return;
      const candidate = record?.pdfIssue.candidate;
      if (!candidate || record.token !== body.noteToken || record.document.sha256 !== body.oldHash || candidate.sha256 !== body.newHash)
        throw new HttpError(409, 'PDF 或文献笔记已经变化，请刷新后重新核对。');
      const parsed = await parsePdf(candidate.pdfPath, { expectedSha256: body.newHash, snapshotDir: path.join(dataDir, '.parse-snapshots') });
      if (parsed.pages.length !== record.document.page_count)
        throw new HttpError(409, `新文件共 ${parsed.pages.length} 页，原文件共 ${record.document.page_count} 页。请恢复原文件，并将不同页码的版本以另一个文件名打开。`);
      // Parsing yields. Check all formal records again, including associations
      // created by another window or sync client before committing the new hash.
      const records = vaultStore.readAll({ allowUnavailablePdf: true });
      if (records.some(other => other.document.id !== id && other.document.sha256 === body.newHash))
        throw new HttpError(409, '新 PDF 已关联另一篇文献，请核对两份来源。');
      const latest = records.find(other => other.document.id === id);
      if (latest?.token !== body.noteToken || latest?.pdfIssue?.candidate?.sha256 !== body.newHash)
        throw new HttpError(409, '核对期间 PDF 或笔记已变化，请刷新后重试。');
      vaultStore.writeDocument({ ...record, document: { ...record.document, sha256: body.newHash,
        byte_size: candidate.byteSize, text_available: Number(parsed.textAvailable) } }, body.noteToken);
      await vaultIndex.refresh({ id, sha256: body.newHash, pdf: parsed });
    });
    res.json({ ok: true });
  });

  app.post('/api/vault/pdfs/open', async (req, res) => {
    if (!vaultStore) throw new HttpError(400, '当前使用独立文献库，请先连接 Obsidian 仓库。');
    const body = objectBody(req.body, ['path']);
    const requestedSource = { kind: 'vault', path: body.path };
    const result = await queueImport(async () => {
      if (vaultIndex.unavailablePath(requestedSource.path)) throw new HttpError(409, '此路径已有文献记录，请先在文献栏核对 PDF 变化。');
      const source = vaultStore.inspectPdfSource(requestedSource);
      ensureAvailableHash(source.sha256);
      const existing = findHash.get(source.sha256);
      if (existing) return { document: serializeDocument(existing), duplicate: true };
      const parsed = await parsePdf(source.pdfPath, { expectedSha256: source.sha256, snapshotDir: path.join(dataDir, '.parse-snapshots') });
      const current = vaultStore.inspectPdfSource(requestedSource);
      if (current.sha256 !== source.sha256 || current.byteSize !== source.byteSize) throw new HttpError(409,
        '原 PDF 在打开期间发生修改，请先核对原文件再重新选择；原文件未被移动或改写。');
      await vaultIndex.refresh();
      if (vaultIndex.unavailablePath(requestedSource.path)) throw new HttpError(409, '此路径已有待核对的文献记录。');
      ensureAvailableHash(source.sha256);
      const duplicate = findHash.get(source.sha256);
      if (duplicate) return { document: serializeDocument(duplicate), duplicate: true };
      const id = randomUUID(), filename = originalFilename(path.posix.basename(requestedSource.path));
      const title = parsed.title || filename.replace(/\.pdf$/i, '').slice(0, 500) || '未命名文献';
      const now = new Date().toISOString();
      vaultIndex.commitImported(id, requestedSource, () => {
        db.prepare(`INSERT INTO documents(id,sha256,title,filename,page_count,byte_size,created_at,updated_at,text_available)
          VALUES (?,?,?,?,?,?,?,?,?)`).run(id, source.sha256, title, filename, parsed.pages.length, source.byteSize, now, now, Number(parsed.textAvailable));
        const insertPage = db.prepare('INSERT INTO pages(document_id,page,text) VALUES (?,?,?)');
        parsed.pages.forEach((text, index) => insertPage.run(id, index + 1, text));
      });
      return { document: serializeDocument(findDocument.get(id)), duplicate: false };
    });
    res.status(result.duplicate ? 200 : 201).json(result);
  });

  app.get('/api/documents/:id/vault-note', (req, res) => {
    documentOr404(req.params.id);
    if (!vaultStore) throw new HttpError(400, '当前使用独立文献库，请先连接 Obsidian 仓库。');
    res.json({ uri: `obsidian://open?path=${encodeURIComponent(vaultStore.notePath(req.params.id))}` });
  });

  app.post('/api/documents/:id/vault-conflict', (req, res) => {
    const { text, expectedLibraryId } = objectBody(req.body, ['text', 'expectedLibraryId']);
    expectedLibrary(expectedLibraryId);
    documentOr404(req.params.id);
    if (!vaultIndex) throw new HttpError(400, '当前未连接 Obsidian 仓库。');
    vaultIndex.preserveConflict(req.params.id, stringValue(text, '冲突笔记', MAX_NOTE_LENGTH));
    res.json({ preserved: true });
  });
}
