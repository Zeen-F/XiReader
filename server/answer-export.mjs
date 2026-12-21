import { createHash } from 'node:crypto';
import { completedAnswer } from '../shared/answer-export.mjs';

export function exchangeDigest(payload) {
  const json = JSON.stringify(payload, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
      : value);
  return createHash('sha256').update(json, 'utf8').digest('hex');
}

// UUIDv8 derived from the local binding, independent of the text or the current
// reading position. None of the conversation identifiers leave XiReader.
function collectionId(doc, session, turn) {
  const hex = exchangeDigest(['xireader-answer/v1', doc.id, session.id, turn.requestId]);
  const variant = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  return [hex.slice(0,8), hex.slice(8,12), '8'+hex.slice(13,16),
    variant+hex.slice(17,20), hex.slice(20,32)].join('-');
}

const pageText = ({ page, text, textAvailable, truncated }) =>
  ({ page, text, textAvailable, truncated });

function frozenEvidence(turn) {
  const snapshot = turn.snapshot;
  if (!snapshot.included) return null;
  const { documentId, title, pdfSha256, page, pages, limitations, selection, annotation } = snapshot;
  const supplements = (turn.toolReads || []).filter(read => read.status === 'completed')
    .map(({ output }) => {
      if (output?.documentId !== documentId || output.pdfSha256 !== pdfSha256) {
        throw new Error('补读来源身份不一致');
      }
      return { pages:output.pages.map(pageText), limitations:output.limitations };
    });
  return {
    documentId, title, pdfSha256, page, pages: pages.map(pageText), limitations,
    selection: !selection ? null : selection.kind === 'region'
      ? { kind:'region', page:selection.page, imageSent:false }
      : { kind:'text', page:selection.page, quote:selection.quote, truncated:!!selection.truncated },
    annotation: annotation ? {
      kind:annotation.kind, page:annotation.page, quote:annotation.quote,
      comment:annotation.comment, truncated:!!annotation.truncated,
    } : null,
    supplements,
  };
}

export function originalAnswer(doc, session, requestId, itemId, HttpError) {
  const turn = session.turns.find(value => value.requestId === requestId);
  const item = completedAnswer(turn);
  if (session.runtimeError || !item || item.id !== itemId) {
    throw new HttpError(409, '仅能收藏已完成且完整的最终回答，请回到原对话核对。');
  }
  const snapshot = turn.snapshot;
  if (session.binding.documentId !== doc.id || snapshot?.documentId !== doc.id ||
      snapshot.libraryId !== session.binding.libraryId || snapshot.pdfSha256 !== doc.sha256 ||
      typeof snapshot.included !== 'boolean') {
    throw new HttpError(409, '回答和原轮次的文献身份不符，未发送。');
  }
  // Do not bless a changed saved snapshot by hashing it into a new exchange.
  // An omitted context contributed no PDF metadata to the original request.
  if (snapshot.included) {
    const {digest, ...original} = snapshot;
    const checksum = createHash('sha256').update(JSON.stringify(original)).digest('hex');
    if (digest !== checksum) throw new HttpError(409, '原轮次的阅读快照校验失败，未发送。');
  }
  if (typeof turn.createdAt !== 'string' || !Number.isFinite(Date.parse(turn.createdAt))) {
    throw new HttpError(409, '原轮次缺少有效时间记录，未发送。');
  }
  try {
    return {
      schema:'xireader-answer/v1', id:collectionId(doc, session, turn),
      createdAt:turn.createdAt, engine:turn.engine || 'codex-cli',
      model:turn.modelSelection?.model ?? null, answer:item.text,
      evidence:frozenEvidence(turn), digestScope:'manifest-except-sha256/sorted-json-utf8/v1',
    };
  } catch {
    throw new HttpError(409, '原轮次的参考资料不完整，未发送。');
  }
}
