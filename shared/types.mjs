/**
 * Shared JSDoc domain type contracts for XiReader.
 * Checked statically via `npm run typecheck` (`tsc --noEmit`) with zero runtime cost.
 */

/**
 * @typedef {{ x: number, y: number, width: number, height: number }} NormalizedRect
 */

/**
 * @typedef {'yellow' | 'green' | 'blue' | 'purple' | 'orange' | 'pink'} HighlightColorId
 */

/**
 * @typedef {'text' | 'region'} AnnotationKind
 */

/**
 * @typedef {'paper' | 'ink'} ThemeId
 */

/**
 * @typedef {'forest' | 'sand' | 'slate' | 'night'} LegacyThemeId
 */

/**
 * @typedef {'codex-cli' | 'antigravity-cli'} CliEngineId
 */

/**
 * @typedef {{
 *   id: CliEngineId,
 *   label: string,
 *   badge: string,
 *   supportsDocumentRead: boolean,
 * }} CliEngineMeta
 */

/**
 * @typedef {{
 *   id: string,
 *   documentId: string,
 *   page: number,
 *   kind: AnnotationKind,
 *   quote: string,
 *   comment: string,
 *   color: HighlightColorId,
 *   rects: NormalizedRect[],
 *   createdAt: string,
 *   updatedAt: string,
 * }} AnnotationRecord
 */

/**
 * @typedef {{
 *   id: string,
 *   title: string,
 *   filename: string,
 *   pdfSha256: string,
 *   pageCount: number,
 *   byteSize: number,
 *   createdAt: string,
 *   updatedAt: string,
 *   textAvailable: boolean,
 *   notesZh: string,
 *   notesEn: string,
 *   lastPage: number,
 *   notesRevision: string,
 *   folderId: string | null,
 * }} DocumentRecord
 */

/**
 * @typedef {{
 *   mode: 'vault' | 'library',
 *   vaultName: string | null,
 *   subdir: string | null,
 *   documentCount: number,
 * }} StorageStatus
 */

/**
 * @typedef {{
 *   libraryId?: string | null,
 *   documentId: string,
 *   page: number,
 *   pdfSha256?: string | null,
 *   captureId?: string | null,
 *   annotationId?: string | null,
 *   verifySource?: boolean,
 *   find?: string,
 * }} SourceTarget
 */

/**
 * @typedef {{
 *   id: string,
 *   text: string,
 *   phase?: string,
 * }} CodexTurnItem
 */

/**
 * @typedef {{
 *   requestId: string,
 *   status: string,
 *   items?: CodexTurnItem[],
 *   error?: string | null,
 *   answerTruncated?: boolean,
 *   retrying?: boolean,
 *   engine?: CliEngineId,
 * }} CodexTurn
 */

/**
 * @typedef {{
 *   libraryId: string,
 *   documentId: string,
 *   sessionId: string,
 *   requestId: string,
 *   url?: string,
 * }} CodexMessageSourceRef
 */

export {};
