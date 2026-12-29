import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { linkSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.mjs';
import { createVaultStore } from '../server/vault-store.mjs';
import { createVaultIndex } from '../server/vault-index.mjs';
import { pruneRecoveries, recoveryOriginalGroupKey } from '../server/vault-recoveries.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;

async function writeAged(filePath, content, mtimeMs) {
  await writeFile(filePath, content);
  const seconds = mtimeMs / 1000;
  await utimes(filePath, seconds, seconds);
}

test('recoveryOriginalGroupKey groups document notes, sidecars, library and imports separately', () => {
  const docId = '8e9c16f4-57ee-48c0-a197-8a507bba3a94';
  const suffix = `1797867776380-${randomUUID()}.md`;
  assert.equal(recoveryOriginalGroupKey(`${docId}-${suffix}`), docId);
  assert.equal(recoveryOriginalGroupKey(`${docId}.json-${suffix}`), `${docId}.json`);
  assert.equal(recoveryOriginalGroupKey(`Library-${suffix}`), 'Library');
  assert.equal(recoveryOriginalGroupKey(`import-${randomUUID()}-paper.pdf`), 'import');
});

test('pruneRecoveries expires old snapshots beyond per-group floors while preserving migrations, hardlinks, symlinks and partials', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'paperdesk-recoveries-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const recDir = path.join(root, 'recoveries');
  const origDir = path.join(recDir, 'originals');
  const migDir = path.join(recDir, 'migrations');
  const outside = path.join(root, 'outside.md');
  await mkdir(origDir, { recursive: true });
  await mkdir(migDir, { recursive: true });
  await writeFile(outside, 'active obsidian note');

  const nowMs = Date.UTC(2026, 11, 22, 0, 0, 0);
  const oldBase = nowMs - 10 * DAY_MS;

  // 6 old top-level tx JSONs (minKeepTransactions=2 -> remove 4 oldest, keep 2 newest)
  const txNames = [];
  for (let i = 0; i < 6; i++) {
    const name = `${randomUUID()}.json`;
    txNames.push(name);
    await writeAged(path.join(recDir, name), JSON.stringify({ i }), oldBase + i * 1000);
  }
  // 1 fresh tx JSON (<7d -> kept, counts toward rank 0)
  const freshTx = `${randomUUID()}.json`;
  await writeAged(path.join(recDir, freshTx), '{"fresh":true}', nowMs - 1000);

  // Originals for doc A (5 old files, minKeepPerGroup=2 -> keep 2 newest, remove 3 oldest)
  const docA = randomUUID();
  const docAFiles = [];
  for (let i = 0; i < 5; i++) {
    const name = `${docA}-${1700000000000 + i}-${randomUUID()}.md`;
    docAFiles.push(name);
    await writeAged(path.join(origDir, name), `A-${i}`, oldBase + i * 1000);
  }
  // Originals for doc B (2 old files -> both kept by per-group floor)
  const docB = randomUUID();
  const docBFiles = [];
  for (let i = 0; i < 2; i++) {
    const name = `${docB}-${1700000000000 + i}-${randomUUID()}.md`;
    docBFiles.push(name);
    await writeAged(path.join(origDir, name), `B-${i}`, oldBase + i * 1000);
  }

  // Protected artifacts that must NEVER be removed:
  const migrationFile = path.join(migDir, 'schema-4-to-5.sqlite');
  await writeAged(migrationFile, 'migration-backup', oldBase - 30 * DAY_MS);

  const partialFile = path.join(origDir, `${docA}-1700000000000-${randomUUID()}.md.partial`);
  await writeAged(partialFile, 'in-flight', oldBase - 30 * DAY_MS);

  const linkedBackup = path.join(origDir, `${docA}-1699999999000-${randomUUID()}.md`);
  linkSync(outside, linkedBackup);
  await utimes(linkedBackup, (oldBase - 30 * DAY_MS) / 1000, (oldBase - 30 * DAY_MS) / 1000);

  const symTarget = path.join(root, 'sym-target.json');
  await writeFile(symTarget, 'do-not-follow');
  const symName = `${randomUUID()}.json`;
  await symlink(symTarget, path.join(recDir, symName));

  const summary = pruneRecoveries(recDir, {
    nowMs,
    maxAgeMs: 7 * DAY_MS,
    maxTotalBytes: 10 * 1024 * 1024,
    minKeepTransactions: 2,
    minKeepPerGroup: 2,
  });

  // Top-level: 7 valid JSONs (1 fresh + 6 old); floor=2 -> newest 2 kept (freshTx + txNames[5]), 5 old removed
  // Originals: docA has 5 old + 1 hardlinked (rank 5, nlink=2 skipped); newest 2 kept, 3 removed; docB keeps 2
  assert.equal(summary.removed, 8);

  const remainingTop = await readdir(recDir);
  assert.ok(remainingTop.includes(freshTx));
  assert.ok(remainingTop.includes(txNames[5]));
  assert.ok(!remainingTop.includes(txNames[0]));
  assert.ok(remainingTop.includes(symName), 'symlinks are never removed');
  assert.equal(await readFile(migrationFile, 'utf8'), 'migration-backup');
  assert.equal(await readFile(symTarget, 'utf8'), 'do-not-follow');

  const remainingOrig = await readdir(origDir);
  assert.ok(remainingOrig.includes(docAFiles[4]));
  assert.ok(remainingOrig.includes(docAFiles[3]));
  assert.ok(!remainingOrig.includes(docAFiles[0]));
  for (const name of docBFiles) assert.ok(remainingOrig.includes(name));
  assert.ok(remainingOrig.includes(path.basename(partialFile)));
  assert.ok(remainingOrig.includes(path.basename(linkedBackup)));
});

test('pruneRecoveries enforces maxTotalBytes on older-than-grace files while keeping emergency floor and fresh writes', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'paperdesk-recoveries-cap-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const recDir = path.join(root, 'recoveries');
  const origDir = path.join(recDir, 'originals');
  await mkdir(origDir, { recursive: true });

  const nowMs = Date.UTC(2026, 11, 22, 0, 0, 0);
  const docId = randomUUID();
  const payload = 'x'.repeat(1024);

  // 8 files within 7 days (2 hours old), each 1 KiB -> 8 KiB total
  const names = [];
  for (let i = 0; i < 8; i++) {
    const name = `${docId}-${1700000000000 + i}-${randomUUID()}.md`;
    names.push(name);
    await writeAged(path.join(origDir, name), payload, nowMs - 2 * 60 * 60 * 1000 + i * 1000);
  }
  // 1 brand-new file (10 seconds old, inside minAgeForSizeEvictionMs)
  const brandNew = `${docId}-1700000000999-${randomUUID()}.md`;
  await writeAged(path.join(origDir, brandNew), payload, nowMs - 10 * 1000);

  const summary = pruneRecoveries(recDir, {
    nowMs,
    maxAgeMs: 7 * DAY_MS,
    maxTotalBytes: 4096,
    minKeepPerGroup: 10,
    minKeepEmergencyPerGroup: 2,
    minAgeForSizeEvictionMs: 60 * 1000,
  });

  // 9 KiB -> must drop 5 oldest to reach 4 KiB (keeps brandNew + 3 newest)
  assert.equal(summary.removed, 5);
  assert.ok(summary.keptBytes <= 4096);
  const remaining = await readdir(origDir);
  assert.ok(remaining.includes(brandNew));
  assert.ok(remaining.includes(names[7]));
  assert.ok(!remaining.includes(names[0]));
});

test('pruneRecoveries refuses symlinked recovery directories and ignores missing paths', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'paperdesk-recoveries-sym-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  assert.deepEqual(pruneRecoveries(path.join(root, 'missing')), { removed: 0, freedBytes: 0, kept: 0, keptBytes: 0 });

  const realTarget = path.join(root, 'real');
  await mkdir(realTarget);
  const targetFile = path.join(realTarget, `${randomUUID()}.json`);
  await writeAged(targetFile, '{}', Date.now() - 30 * DAY_MS);

  const linkedDir = path.join(root, 'linked-recoveries');
  await symlink(realTarget, linkedDir);
  const summary = pruneRecoveries(linkedDir, { minKeepTransactions: 0 });
  assert.equal(summary.removed, 0);
  assert.equal(await readFile(targetFile, 'utf8'), '{}');
});

test('vault index prunes stale recovery snapshots on initialize and periodically across commits', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'paperdesk-vault-prune-'));
  let db;
  t.after(async () => {
    try { db?.close(); } catch { /* ignore */ }
    await rm(root, { recursive: true, force: true });
  });

  const vaultDir = path.join(root, 'vault');
  const dataDir = path.join(root, 'cache');
  await mkdir(path.join(vaultDir, '.obsidian'), { recursive: true });
  const app = createApp({ vaultDir, dataDir });
  await app.ready;
  await app.close();

  const sample = await readFile(new URL('../public/examples/reading-demo.pdf', import.meta.url));
  db = new DatabaseSync(path.join(dataDir, 'paperdesk.sqlite'));
  db.exec('PRAGMA foreign_keys=ON;');

  const store = createVaultStore({ vaultDir, recoveryDir: path.join(dataDir, 'recoveries', 'originals') });
  const id = randomUUID();
  const now = new Date().toISOString();
  await mkdir(path.dirname(store.pdfPath(id)), { recursive: true });
  await writeFile(store.pdfPath(id), sample);
  const { createHash } = await import('node:crypto');
  const sha256 = createHash('sha256').update(sample).digest('hex');
  store.writeDocument({
    document: {
      id, sha256, title: 'Prune Test', filename: 'prune.pdf', page_count: 2, byte_size: sample.length,
      created_at: now, updated_at: now, text_available: 1, notes_zh: 'initial', notes_en: '', last_page: 1, folder_id: null,
    },
    annotations: [],
  }, null);

  // Seed 5 ancient recovery JSON files before initialize()
  const recDir = path.join(dataDir, 'recoveries');
  await mkdir(recDir, { recursive: true });
  const ancientMs = Date.now() - 30 * DAY_MS;
  for (let i = 0; i < 5; i++) {
    await writeAged(path.join(recDir, `${randomUUID()}.json`), '{"stale":true}', ancientMs + i * 1000);
  }

  class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
  const index = createVaultIndex({
    db,
    store,
    dataDir,
    parsePdf: async () => ({ pages: ['p1', 'p2'] }),
    HttpError,
    pruneInterval: 3,
    recoveryRetention: { maxAgeMs: 7 * DAY_MS, minKeepTransactions: 2, minKeepPerGroup: 2 },
  });

  await index.initialize();
  const afterInit = (await readdir(recDir)).filter(name => name.endsWith('.json'));
  assert.equal(afterInit.length, 2, 'initialize() prunes stale recovery JSONs down to minKeepTransactions');

  // Perform 4 commits (triggers periodic prune at write #3), aging earlier snapshots so they expire cleanly
  for (let i = 1; i <= 4; i++) {
    index.transaction(() => {
      db.prepare('UPDATE documents SET notes_zh = ? WHERE id = ?').run(`note-${i}`, id);
    });
  }
  const afterCommits = (await readdir(recDir)).filter(name => name.endsWith('.json'));
  // The 2 ancient files + 4 fresh commits -> periodic prune removes the 2 ancient files, keeping all 4 fresh commits
  assert.equal(afterCommits.length, 4);
  assert.equal(store.readDocument(id).document.notes_zh, 'note-4');
});
