import React from 'react';
import { Highlighter, LocateFixed } from 'lucide-react';
import { HIGHLIGHT_COLORS } from '../shared/highlight-colors.mjs';
import AnnotationCard from './AnnotationCard.jsx';
import LegacyDiscussionHistory from './LegacyDiscussionHistory.jsx';

export default function AnnotationsTabPanel({
  current,
  annotations,
  annotatedItems,
  pureHighlightItems,
  page,
  annFilter,
  onAnnFilter,
  annColor,
  onAnnColor,
  followReading,
  onToggleFollowReading,
  readingSync,
  drafts,
  currentDrafts,
  historicalDrafts,
  editAnnotationRequest,
  onEditClosed,
  activeHighlight,
  hoveredAnnotationId,
  onHoverChange,
  onEditingChange,
  vaultMode,
  libraryId,
  onJump,
  onUpdate,
  onDelete,
  onReload,
  onDiscuss,
  onCopyCitation,
  onSendToKnowledge,
  onOpenCodexSource,
  onRestoreNewDraft,
  containerRef,
  listHoverRef,
}) {
  const visibleSet = new Set(readingSync.visibleIds);
  const filteredAnnotations = (annFilter === 'highlights'
    ? pureHighlightItems
    : annotatedItems.filter(a => annFilter === 'all' || (annFilter === 'page' ? a.page === page : a.kind === 'region'))
  )
    .filter(a => annColor === 'all' || a.color === annColor)
    .sort((a, b) => a.page - b.page || a.createdAt.localeCompare(b.createdAt));

  const filterTabs = [['all', '全部'], ['page', '仅本页'], ['region', '区域图']];
  if (pureHighlightItems.length > 0 || annFilter === 'highlights') {
    filterTabs.push(['highlights', `仅高亮 ${pureHighlightItems.length}`]);
  }

  return (
    <div
      id="content-annotations"
      ref={containerRef}
      role="tabpanel"
      aria-labelledby="tab-annotations"
      className="annotations-body"
      onMouseEnter={() => { listHoverRef.current = true; }}
      onMouseLeave={() => { listHoverRef.current = false; onHoverChange(null); }}
    >
      <div className="v2-ann-toolbar" aria-label="批注筛选">
        <div className="v2-ann-filters">
          {filterTabs.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="v2-filter-pill"
              aria-pressed={annFilter === key}
              onClick={() => onAnnFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="v2-ann-toolbar-sub">
          <div className="v2-ann-color-dots" aria-label="按颜色筛选批注">
            {HIGHLIGHT_COLORS.map(({ id: c, label }) => (
              <button
                key={c}
                type="button"
                className={`v2-ann-color-dot ${c}`}
                aria-label={`筛选${label}批注`}
                title={`筛选${label}`}
                aria-pressed={annColor === c}
                onClick={() => onAnnColor(value => (value === c ? 'all' : c))}
              />
            ))}
          </div>
          <button
            type="button"
            className="v2-filter-pill v2-ann-follow-btn"
            aria-pressed={followReading}
            title={followReading ? '已开启：滚动正文时自动同步右侧批注' : '点击开启随正文滚动自动同步批注'}
            onClick={onToggleFollowReading}
          >
            <LocateFixed size={11} /> 跟随正文
          </button>
        </div>
      </div>

      {currentDrafts.filter(draft => !draft.annotationId).map(draft => (
        <div className="draft-hint" key={draft.target}>
          <p>第 {draft.selection.page} 页有未保存的{draft.selection.kind === 'region' ? '区域' : '文字'}批注草稿。</p>
          <button className="text-button" onClick={() => onRestoreNewDraft(draft)}>
            恢复第 {draft.selection.page} 页批注草稿
          </button>
          <button className="text-button" onClick={() => drafts.clear(draft)}>放弃草稿</button>
        </div>
      ))}

      {currentDrafts
        .filter(draft => draft.annotationId && !annotations.some(annotation => annotation.id === draft.annotationId))
        .map(draft => (
          <div className="draft-hint" key={draft.target}>
            <p>对应批注已不在文献中，这份评论草稿仍可复制。</p>
            <textarea readOnly aria-label="已删除批注的评论草稿" value={draft.comment} />
            <button className="text-button" onClick={() => drafts.clear(draft)}>放弃草稿</button>
          </div>
        ))}

      {filteredAnnotations.length ? (
        filteredAnnotations.map(a => (
          <AnnotationCard
            key={a.id}
            annotation={a}
            drafts={drafts}
            onJump={onJump}
            onUpdate={onUpdate}
            onDelete={onDelete}
            onReload={onReload}
            onDiscuss={onDiscuss}
            onCopyCitation={onCopyCitation}
            onSendToKnowledge={onSendToKnowledge}
            vaultMode={vaultMode}
            libraryId={libraryId}
            onOpenCodexSource={onOpenCodexSource}
            editRequestTick={editAnnotationRequest?.id === a.id ? editAnnotationRequest.tick : 0}
            onEditClosed={onEditClosed}
            isInViewport={visibleSet.has(a.id)}
            isReadingActive={readingSync.primaryId === a.id}
            isLinkedHover={hoveredAnnotationId === a.id}
            isPopoverActive={activeHighlight?.id === a.id}
            onHoverChange={onHoverChange}
            onEditingChange={onEditingChange}
          />
        ))
      ) : (
        <div className="empty-annotations">
          <Highlighter size={26} strokeWidth={1.25} />
          {annFilter === 'all' && annColor === 'all' && annotatedItems.length === 0 && pureHighlightItems.length > 0 ? (
            <>
              <p>暂无带评论的批注。</p>
              <span>本篇有 {pureHighlightItems.length} 处仅高亮，在 PDF 上点击高亮即可改色、写批注或取消。</span>
              <button
                type="button"
                className="text-button empty-highlights-link"
                onClick={() => onAnnFilter('highlights')}
              >
                查看仅高亮（{pureHighlightItems.length}）
              </button>
            </>
          ) : (
            <>
              <p>{annotatedItems.length || pureHighlightItems.length ? '当前筛选条件下暂无批注。' : '给值得回看的地方，留下想法。'}</p>
              <span>{annotatedItems.length || pureHighlightItems.length ? '点击“全部”查看本篇所有批注' : '选中文字或框选区域 → 写下评论'}</span>
            </>
          )}
        </div>
      )}

      <LegacyDiscussionHistory
        libraryId={libraryId}
        documentId={current.id}
        annotationIds={annotations.map(a => a.id)}
      />

      {historicalDrafts.length > 0 && (
        <details className="historical-drafts">
          <summary>其他窗口与历史批注草稿（{historicalDrafts.length}）</summary>
          <p>请核对文献与页码后复制评论；这些草稿不会自动载入或覆盖当前窗口。</p>
          {historicalDrafts.map((draft, index) => (
            <label key={draft.storedKey}>
              {draft.annotationId
                ? '已有批注评论'
                : `第 ${draft.selection.page} 页${draft.selection.kind === 'region' ? '区域' : '文字'}批注`}
              <textarea readOnly aria-label={`其他窗口或历史批注草稿 ${index + 1}`} value={draft.comment} />
            </label>
          ))}
        </details>
      )}
    </div>
  );
}
