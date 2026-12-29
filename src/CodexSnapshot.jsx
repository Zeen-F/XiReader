import React from 'react';

export default function CodexSnapshot({ context }) {
  if (!context.included) return <p>不发送阅读上下文。</p>;
  return (
    <div className="codex-snapshot-body">
      {context.allowDocumentRead && <p>本轮允许 Codex 按需补读本篇 PDF；每次最多 3 页，每轮最多 4 次，过程将显示在本消息中。</p>}
      <p>{context.title} · 第 {context.page} 页</p>
      {context.visible?.length > 0 && (
        <p>可见范围：{context.visible.map(item => `第 ${item.page} 页（横向 ${Math.round(item.rect.x * 100)}–${Math.round((item.rect.x + item.rect.width) * 100)}%，纵向 ${Math.round(item.rect.y * 100)}–${Math.round((item.rect.y + item.rect.height) * 100)}%）`).join('；')}</p>
      )}
      {context.selection && (
        <section>
          <strong>选区 · 第 {context.selection.page} 页{context.selection.truncated ? ' · 已截断' : ''}</strong>
          <blockquote>{context.selection.quote || '区域选区：未发送图片或 OCR 文字'}</blockquote>
        </section>
      )}
      {context.annotation && (
        <section>
          <strong>批注 · 第 {context.annotation.page} 页{context.annotation.truncated ? ' · 已截断' : ''}</strong>
          <blockquote>{context.annotation.quote}</blockquote>
          <p>用户评论：{context.annotation.comment}</p>
        </section>
      )}
      {context.pages.map(page => (
        <section key={page.page}>
          <strong>第 {page.page} 页{page.truncated ? ' · 已截断' : ''}</strong>
          <p>{page.text || '没有可提取文字'}</p>
        </section>
      ))}
      {context.limitations.map((line, i) => <small key={i}>{line}</small>)}
    </div>
  );
}
