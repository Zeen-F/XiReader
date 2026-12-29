import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, mkdirSync } from 'node:fs';
import { chmod, copyFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pdfAssetPaths } from '../shared/pdf-assets.mjs';
import { HttpError } from './http-helpers.mjs';

export const MAX_PAGES = 2000;
export const MAX_TEXT = 20_000_000;

export function extractText(items) {
  let text = '';
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    // PDF.js includes explicit and geometry-derived spaces in its text items.
    // A new item can merely indicate a font/style change within the same word.
    text += item.str;
    if (item.hasEOL) text += '\n';
  }
  return text;
}

export async function hashUpload(filePath) {
  const hash = createHash('sha256');
  const header = Buffer.alloc(1024);
  let headerLength = 0;
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
    if (headerLength < header.length) {
      headerLength += chunk.copy(header, headerLength, 0, Math.min(chunk.length, header.length - headerLength));
    }
  }
  if (!header.subarray(0, headerLength).includes(Buffer.from('%PDF-'))) throw new HttpError(400, '请选择有效的 PDF 文件。');
  return hash.digest('hex');
}

export async function parsePdf(filePath, { expectedSha256, snapshotDir } = {}) {
  let task, snapshot;
  try {
    if (expectedSha256) {
      mkdirSync(snapshotDir, { recursive: true, mode: 0o700 });
      snapshot = path.join(snapshotDir, `${randomUUID()}.pdf`);
      await copyFile(filePath, snapshot);
      await chmod(snapshot, 0o600);
      if (await hashUpload(snapshot) !== expectedSha256) throw new HttpError(409, 'PDF 在读取期间发生修改，请重新刷新仓库。');
      filePath = snapshot;
    }
    task = getDocument({
      url: pathToFileURL(filePath).href, disableStream: true, disableAutoFetch: true, isEvalSupported: false,
      disableFontFace: true, useSystemFonts: false, useWorkerFetch: false,
      ...pdfAssetPaths, cMapPacked: true,
      stopAtErrors: true, verbosity: 0,
    });
    const pdf = await task.promise;
    if (pdf.numPages > MAX_PAGES) throw new HttpError(413, `单篇文献最多支持 ${MAX_PAGES} 页。`);
    if (await pdf.getPermissions() !== null) {
      throw new HttpError(400, '暂不支持加密 PDF，请先在本机解除密码或限制，再重新导入。');
    }
    const metadata = await pdf.getMetadata();
    const candidateTitle = metadata.info?.Title;
    const title = typeof candidateTitle === 'string' ? candidateTitle.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 500) : '';
    const pages = [];
    let totalLength = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      try {
        const content = await page.getTextContent();
        const text = extractText(content.items);
        totalLength += text.length;
        if (totalLength > MAX_TEXT) throw new HttpError(413, 'PDF 文本超过 2,000 万字符，请拆分后导入。');
        pages.push(text);
      } finally { page.cleanup(); }
    }
    return { title, pages, textAvailable: pages.some((text) => text.trim().length > 0) };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error.name === 'PasswordException') {
      throw new HttpError(400, '暂不支持加密 PDF，请先在本机解除密码或限制，再重新导入。');
    }
    throw new HttpError(400, '无法读取这个 PDF，文件可能已损坏或不是有效的 PDF。');
  } finally {
    if (task) await task.destroy().catch(() => {});
    if (snapshot) await unlink(snapshot).catch(() => {});
  }
}
