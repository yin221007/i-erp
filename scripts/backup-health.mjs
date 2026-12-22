import { readPolicy,schedule } from '../server/services/backup-policy.js';
import { createBackupCatalog } from '../server/services/backup-catalog.js';
import { backupHealth } from '../lib/backup-health.js';
const catalog = createBackupCatalog({ backupRoot: process.env.BACKUP_ROOT });
const state = backupHealth(await catalog.list());
if (process.env.BACKUP_POLICY_DIR) {
  const {policy,updatedAt} = await readPolicy(process.env.BACKUP_POLICY_DIR);
  const {deadline} = schedule(policy);
  state.paused = !policy.enabled;
  state.overdue = policy.enabled && (!state.latest || (!!deadline && (!updatedAt || deadline>=updatedAt) && state.latest < deadline));
}
console.log(JSON.stringify(state));
if (state.overdue) process.exitCode = 1;
