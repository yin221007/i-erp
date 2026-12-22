import type { BackupSnapshot } from '../types';
export function backupHealth(records: BackupSnapshot[], now?: number): {
  latest: string | null; overdue: boolean; invalid: number; drilled: boolean;
};
