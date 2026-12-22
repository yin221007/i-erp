// 只用常规快照判断调度状态，升级前临时快照不能掩盖漏备。
export function backupHealth(backups, now = Date.now()) {
  const daily = backups.filter(b => b.kind === 'daily' && b.selectable && b.createdAt &&
    Date.parse(b.createdAt) <= now).sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const latest = daily[0]?.createdAt || null;
  const overdue = !latest || now - Date.parse(latest) > 4 * 3600000;
  const invalid = backups.filter(b => b.kind === 'daily' && !b.selectable).length;
  const drilled = backups.some(b => b.selectable && b.restoreDrillVerified);
  return { latest, overdue, invalid, drilled };
}
