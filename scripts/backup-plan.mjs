import { atomicJson, readPolicy, schedule } from '../server/services/backup-policy.js';
import path from 'node:path';

const root = process.env.BACKUP_ROOT;
const {policy,revision,updatedAt} = await readPolicy(process.env.BACKUP_POLICY_DIR);
const {due} = schedule(policy);
await atomicJson(path.join(root,'.scheduler-state.json'),{
  revision, at:new Date().toISOString(),pollSeconds:Number(process.env.BACKUP_POLL_SECONDS || 300)
});
// 使用计划时刻作为幂等标识。执行备份只能经固定脚本，策略文件不能提供命令。
if (due && (!updatedAt || due >= updatedAt)) {
  const key = new Date(Date.parse(due)+8*3600000).toISOString().slice(0,16);
  console.log(key.slice(0,10)+'|at-'+key.slice(11).replace(':',''));
}
