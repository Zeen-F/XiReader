import { lstatSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_RECOVERY_RETENTION = Object.freeze({
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  maxTotalBytes: 100 * 1024 * 1024,
  minKeepTransactions: 20,
  minKeepPerGroup: 10,
  minKeepEmergencyTransactions: 5,
  minKeepEmergencyPerGroup: 3,
  minAgeForSizeEvictionMs: 60 * 1000,
});

export const RECOVERY_PRUNE_INTERVAL = 50;

const ORIGINAL_STAMP = /-(\d{13})-[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[^.]+$/i;
const TOP_LEVEL_RECOVERY = /^(?:import-)?[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/i;

/** @param {string} target */
function safeLstat(target) {
  try {
    return lstatSync(target);
  } catch {
    return null;
  }
}

/** @param {string} target */
function realDirectory(target) {
  const info = safeLstat(target);
  return Boolean(info && !info.isSymbolicLink() && info.isDirectory());
}

/**
 * Group pre-save backup filenames in `recoveries/originals/` by logical target
 * (document UUID, sidecar JSON, `Library`, or `import`) so each document keeps
 * its own minimum floor of recent recovery copies.
 *
 * @param {string} filename
 * @returns {string}
 */
export function recoveryOriginalGroupKey(filename) {
  if (filename.startsWith('import-')) return 'import';
  const match = filename.match(ORIGINAL_STAMP);
  return match ? filename.slice(0, match.index) : filename;
}

/**
 * @typedef {{
 *   path: string,
 *   name: string,
 *   size: number,
 *   mtimeMs: number,
 *   nlink: number,
 *   group: string,
 *   bucket: 'tx' | 'original',
 *   rank: number,
 * }} RecoveryEntry
 */

/**
 * @param {string} dir
 * @param {(name: string) => boolean} filterName
 * @param {(name: string) => string} groupKeyFor
 * @param {'tx' | 'original'} bucket
 * @returns {RecoveryEntry[]}
 */
function scanDirectory(dir, filterName, groupKeyFor, bucket) {
  if (!realDirectory(dir)) return [];
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  /** @type {RecoveryEntry[]} */
  const items = [];
  for (const name of names) {
    if (!name || name.startsWith('.') || name.endsWith('.partial')) continue;
    if (!filterName(name)) continue;
    const fullPath = path.join(dir, name);
    const info = safeLstat(fullPath);
    if (!info || info.isSymbolicLink() || !info.isFile()) continue;
    items.push({
      path: fullPath,
      name,
      size: info.size,
      mtimeMs: info.mtimeMs,
      nlink: info.nlink,
      group: groupKeyFor(name),
      bucket,
      rank: 0,
    });
  }
  return items;
}

/**
 * Best-effort bounded rotation for `<dataDir>/recoveries/`.
 *
 * Safety invariants:
 * - Never touches `recoveries/migrations/` or unknown subdirectories.
 * - Never follows symlinks or deletes symlink entries.
 * - Never deletes files with `nlink !== 1` (still hard-linked elsewhere).
 * - Never deletes `.partial` or dot-prefixed temporary files.
 * - Never evicts files newer than `minAgeForSizeEvictionMs` even under byte cap.
 *
 * @param {string} recoveryDir
 * @param {Partial<typeof DEFAULT_RECOVERY_RETENTION> & { nowMs?: number }} [options]
 * @returns {{ removed: number, freedBytes: number, kept: number, keptBytes: number }}
 */
export function pruneRecoveries(recoveryDir, options = {}) {
  const result = { removed: 0, freedBytes: 0, kept: 0, keptBytes: 0 };
  if (!realDirectory(recoveryDir)) return result;

  const policy = { ...DEFAULT_RECOVERY_RETENTION, ...options };
  const nowMs = typeof policy.nowMs === 'number' && Number.isFinite(policy.nowMs) ? policy.nowMs : Date.now();
  const ageCutoff = nowMs - Math.max(0, policy.maxAgeMs);
  const recentCutoff = nowMs - Math.max(0, policy.minAgeForSizeEvictionMs);

  const txFiles = scanDirectory(recoveryDir, name => TOP_LEVEL_RECOVERY.test(name), () => '__transactions__', 'tx');
  const originalFiles = scanDirectory(path.join(recoveryDir, 'originals'), () => true, recoveryOriginalGroupKey, 'original');

  const all = [...txFiles, ...originalFiles];
  if (!all.length) return result;

  // Assign newest-first rank within each logical group so every group preserves
  // its own safety floor independently of high-churn sibling documents.
  /** @type {Map<string, RecoveryEntry[]>} */
  const groups = new Map();
  for (const item of all) {
    const key = `${item.bucket}:${item.group}`;
    let list = groups.get(key);
    if (!list) { list = []; groups.set(key, list); }
    list.push(item);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
    list.forEach((item, index) => { item.rank = index; });
  }

  /** @param {RecoveryEntry} item */
  const removable = item => item.nlink === 1;
  /** @type {Set<RecoveryEntry>} */
  const toRemove = new Set();

  // Pass 1: Age-based expiration beyond per-group floor.
  for (const item of all) {
    if (!removable(item) || item.mtimeMs >= ageCutoff) continue;
    const minKeep = item.bucket === 'tx' ? policy.minKeepTransactions : policy.minKeepPerGroup;
    if (item.rank >= minKeep) toRemove.add(item);
  }

  // Pass 2: Total byte cap, evicting oldest eligible files first while keeping
  // emergency floor per group and never touching freshly written files.
  let remainingBytes = 0;
  for (const item of all) if (!toRemove.has(item)) remainingBytes += item.size;

  if (remainingBytes > policy.maxTotalBytes) {
    const evictable = all
      .filter(item => {
        if (toRemove.has(item) || !removable(item) || item.mtimeMs >= recentCutoff) return false;
        const emergencyFloor = item.bucket === 'tx'
          ? policy.minKeepEmergencyTransactions
          : policy.minKeepEmergencyPerGroup;
        return item.rank >= emergencyFloor;
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));

    for (const item of evictable) {
      if (remainingBytes <= policy.maxTotalBytes) break;
      toRemove.add(item);
      remainingBytes -= item.size;
    }
  }

  for (const item of toRemove) {
    try {
      const current = safeLstat(item.path);
      if (!current || current.isSymbolicLink() || !current.isFile() || current.nlink !== 1) continue;
      unlinkSync(item.path);
      result.removed++;
      result.freedBytes += item.size;
    } catch {
      // Best-effort rotation must never interfere with active reading or saves.
    }
  }

  for (const item of all) {
    if (toRemove.has(item)) continue;
    result.kept++;
    result.keptBytes += item.size;
  }

  return result;
}
