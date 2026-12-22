import { readPolicy } from '../server/services/backup-policy.js';
import {
  readFile,
  readdir,
  rm,
  stat
} from 'node:fs/promises';
import path from 'node:path';
import { selectBackupsToDelete } from '../server/services/backup.js';

const suppliedRoot = process.argv[2] || process.env.BACKUP_ROOT;
if (!suppliedRoot || !path.isAbsolute(suppliedRoot)) throw new Error('An absolute backup directory is required');
const backupRoot = path.resolve(suppliedRoot);
if (!backupRoot || backupRoot === path.parse(backupRoot).root) {
  throw new Error('A non-root backup directory is required');
}

const capacityBytes = Number(
  process.env.BACKUP_CAPACITY_BYTES || 500 * 1024 ** 3
);
const entries = await readdir(backupRoot, { withFileTypes: true });
const backups = [];

for (const entry of entries) {
  // 只管理本程序已完成且元数据一致的快照。未知目录与不完整副本留给管理员核对。
  const match = /^(?:[0-9]{8}T[0-9]{6}Z)-(daily|manual|upgrade|pre-restore)$/.exec(entry.name);
  if (!entry.isDirectory() || !match) continue;
  const directory = path.join(backupRoot, entry.name);
  try {
    const metadata = JSON.parse(
      await readFile(path.join(directory, 'metadata.json'), 'utf8')
    );
    if (metadata.id !== entry.name || metadata.kind !== match[1] || metadata.status !== 'complete' ||
        !Number.isFinite(Date.parse(metadata.createdAt)) || !Number.isSafeInteger(metadata.sizeBytes) ||
        metadata.sizeBytes < 0 || !(await stat(path.join(directory, 'complete'))).isFile()) continue;
    backups.push({
      ...metadata,
      id: entry.name,
      locked: await stat(path.join(directory, 'locked'))
        .then(() => true)
        .catch(error => error.code !== 'ENOENT')
    });
  } catch {
    console.warn('Skipped unreadable backup:', entry.name);
  }
}

// 提高频率后保持至少三天的常规保留目标，容量限制仍然有效。
const interval = Number(process.env.BACKUP_INTERVAL_HOURS || 0);
const retention = { dailyRetention: 6, upgradeRetention: 3, manualRetention: 3 };
if (process.env.BACKUP_POLICY_DIR) {
  const {policy} = await readPolicy(process.env.BACKUP_POLICY_DIR);
  for (const key of Object.keys(retention)) retention[key] = policy[key];
} else if (interval > 0) retention.dailyRetention = Math.max(6,Math.ceil(72/interval));
// 容量不足时保护上一份完整常规副本，留给管理员处理空间问题。
const fallback = backups.filter(b=>b.kind==='daily' && b.id!==process.env.BACKUP_ID)
  .sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt))[0];
const result = selectBackupsToDelete(backups, {
  ...retention,
  capacityBytes,
  requiredBytes: 0
});

// 空间不足以容纳新副本时，由调用方处理该副本，避免同时清除旧恢复点。
if (result.refused || result.deleteIds.includes(process.env.BACKUP_ID) ||
    (retention.dailyRetention>1 && fallback && result.deleteIds.includes(fallback.id))) {
  console.error(result.reason || 'Insufficient capacity for current backup');
  process.exitCode = 78;
} else {
  for (const id of result.deleteIds) {
    const target = path.resolve(backupRoot, id);
    if (path.dirname(target) !== backupRoot) {
      throw new Error(`Refusing to delete path outside backup root: ${target}`);
    }
    await rm(target, { recursive: true, force: true });
    console.log(`Deleted expired backup: ${id}`);
  }
}
