import { HIGHLIGHT_COLOR_IDS, HIGHLIGHT_COLOR_SET } from '../shared/highlight-colors.mjs';
import { notesRevision } from './plugin-api.mjs';

const COLORS = HIGHLIGHT_COLOR_SET;
const ANNOTATION_KINDS = new Set(['text', 'region']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function objectBody(body, allowedKeys) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, '请求内容必须是 JSON 对象。');
  }
  for (const key of Object.keys(body)) {
    if (!allowedKeys.includes(key)) throw new HttpError(400, `不支持的字段：${key}`);
  }
  return body;
}

export function stringValue(value, label, max, { nonempty = false, trim = false } = {}) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) {
    throw new HttpError(400, `${label}必须是最多 ${max.toLocaleString('en-US')} 个字符的文本。`);
  }
  const result = trim ? value.trim() : value;
  if (nonempty && !result.trim()) throw new HttpError(400, `${label}不能为空。`);
  return result;
}

export function pageValue(value, count) {
  if (!Number.isInteger(value) || value < 1 || value > count) {
    throw new HttpError(400, `页码必须是 1 至 ${count} 的整数。`);
  }
  return value;
}

export function colorValue(value) {
  if (!COLORS.has(value)) throw new HttpError(400, `高亮颜色必须是 ${HIGHLIGHT_COLOR_IDS.join('、')} 之一。`);
  return value;
}

export function uuidValue(value, label) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new HttpError(400, `请提供有效的${label} UUID。`);
  return value.toLowerCase();
}

export function positionSequenceValue(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new HttpError(400, '阅读位置序号必须是正安全整数。');
  return value;
}

export function annotationKind(value) {
  if (!ANNOTATION_KINDS.has(value)) throw new HttpError(400, '批注类型必须是 text 或 region。');
  return value;
}

export function rectanglesValue(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 200) {
    throw new HttpError(400, '批注需要 1 至 200 个高亮区域。');
  }
  return value.map((rect) => {
    objectBody(rect, ['x', 'y', 'width', 'height']);
    const { x, y, width, height } = rect;
    if (![x, y, width, height].every(Number.isFinite)
      || x < 0 || y < 0 || width <= 0 || height <= 0
      || x > 1 || y > 1 || width > 1 || height > 1
      || x + width > 1 || y + height > 1) {
      throw new HttpError(400, '高亮区域必须位于页面内，并使用 0 至 1 的有限数值。');
    }
    return { x, y, width, height };
  });
}

export function originalFilename(input) {
  let name = input;
  // Multipart filenames from browsers commonly arrive as UTF-8 bytes decoded as Latin-1.
  if ([...name].every((char) => char.codePointAt(0) <= 255)) {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    if (!decoded.includes('\ufffd')) name = decoded;
  }
  return name.split(/[\\/]/).at(-1).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 512) || 'paper.pdf';
}

export function serializeDocument(row) {
  if (!row) return null;
  return {
    id: row.id, title: row.title, filename: row.filename, pdfSha256: row.sha256,
    pageCount: row.page_count, byteSize: row.byte_size,
    createdAt: row.created_at, updatedAt: row.updated_at,
    textAvailable: Boolean(row.text_available), notesZh: row.notes_zh,
    notesEn: row.notes_en, lastPage: row.last_page, notesRevision: notesRevision(row), folderId: row.folder_id,
  };
}

export function serializeAnnotation(row) {
  return {
    id: row.id, documentId: row.document_id, page: row.page, kind: row.kind,
    quote: row.quote, comment: row.comment, color: row.color,
    rects: JSON.parse(row.rects), createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export function localRequestOnly(req, res, next) {
  const host = req.headers.host;
  if (typeof host !== 'string' || !/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(host)) {
    return res.status(403).json({ error: '此工具只接受本机访问。' });
  }
  if (req.headers.origin) {
    try {
      const origin = new URL(req.headers.origin);
      const port = origin.port || '80';
      if (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(origin.hostname)
        || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash
        || ![String(req.socket.localPort), '5173'].includes(port)) throw new Error('foreign origin');
    } catch {
      return res.status(403).json({ error: '已阻止来自其他网站的本地数据请求。' });
    }
  }
  next();
}

export function markdownText(text) {
  return text.replace(/[\\`*_{}\[\]<>#!|~]/g, '\\$&');
}

export function blockquote(text) {
  return text.split(/\r?\n/).map((line) => `> ${markdownText(line)}`).join('\n');
}
