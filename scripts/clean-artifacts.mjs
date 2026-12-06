import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const targets = [
  'release',
  'output',
  'test-results',
  'playwright-report',
  path.join('.local', 'verification'),
  path.join('.local', 'codex-sidebar'),
];

let removed = 0;

for (const relative of targets) {
  const full = path.join(root, relative);
  if (!fs.existsSync(full)) continue;
  fs.rmSync(full, { recursive: true, force: true });
  removed++;
}

const localDir = path.join(root, '.local');
if (fs.existsSync(localDir)) {
  for (const entry of fs.readdirSync(localDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.log')) continue;
    fs.rmSync(path.join(localDir, entry.name), { force: true });
    removed++;
  }
}

console.log(`Cleaned ${removed} artifact path(s).`);
