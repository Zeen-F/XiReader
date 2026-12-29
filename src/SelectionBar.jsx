import React from 'react';
import { Copy, Highlighter, ScanLine, X } from 'lucide-react';
import { HIGHLIGHT_COLORS } from '../shared/highlight-colors.mjs';

export default function SelectionBar({
  selection,
  visible,
  annotationBusy,
  vaultMode,
  onQuickHighlight,
  onTranslate,
  onCopyCitation,
  onSendToKnowledge,
  onBeginAnnotation,
  onCancel,
}) {
  if (!visible || !selection) return null;

  return (
    <div className="selection-bar" aria-label="选区操作" onPointerDown={e => e.preventDefault()}>
      {selection.kind === 'region' ? <ScanLine size={16} /> : <Highlighter size={16} />}
      <div className="selection-summary">
        {selection.kind === 'region' ? (
          <>
            <span>区域 · 第 {selection.page} 页</span>
            <p>已框选页面区域</p>
          </>
        ) : (
          <>
            <span>已选 {selection.quote.length} 字 · 第 {selection.page} 页</span>
            <p title={selection.quote}>{selection.quote}</p>
          </>
        )}
      </div>
      <div className="v2-quick-highlights" aria-label="一键高亮">
        {HIGHLIGHT_COLORS.map(({ id: c, label }) => (
          <button
            key={c}
            type="button"
            className={`v2-hl-dot ${c}`}
            aria-label={`快速${label}高亮`}
            title={`快速${label}高亮`}
            disabled={annotationBusy}
            onClick={() => void onQuickHighlight(selection, c)}
          />
        ))}
      </div>
      {selection.kind === 'region' ? (
        <span className="translation-region-hint">图片选区需先识别文字</span>
      ) : (
        <button className="text-button translation-action" onClick={() => onTranslate(selection)}>
          翻译
        </button>
      )}
      <button className="text-button" onClick={() => void onCopyCitation(selection)}>
        <Copy size={13} /> 复制引文
      </button>
      <button
        className="text-button"
        title={vaultMode ? '保存原图、引文、想法及实际页码' : '请先连接 Obsidian 知识库'}
        disabled={!vaultMode}
        onClick={onSendToKnowledge}
      >
        发送到知识库
      </button>
      <button className="mini-primary" onClick={() => onBeginAnnotation(selection)}>
        {selection.kind === 'region' ? '添加区域批注' : '高亮并批注'}
      </button>
      <button className="icon-button small" aria-label="取消选择" onClick={onCancel}>
        <X size={15} />
      </button>
    </div>
  );
}
