import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

// 配置只含时间、数量等白名单字段。调度进程只读配置，API 不写备份目录。
export const defaults = {
  enabled:true, mode:'interval', interval:3, times:['06:30','18:30'],
  dailyRetention:24, manualRetention:3, upgradeRetention:3, graceMinutes:60
};

export function normalizePolicy(value) {
  const invalid = () => {throw Object.assign(new Error('请核对时刻、间隔、告警延迟和保留份数'),{statusCode:400});};
  if (typeof value?.enabled!=='boolean' || !['interval','times'].includes(value.mode) ||
    ![1,2,3,4,6,8,12,24].includes(value.interval) || !Array.isArray(value.times) ||
    !value.times.length || value.times.length>24 ||
    new Set(value.times).size !== value.times.length ||
    value.times.some(t=>typeof t!=='string'|| !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) invalid();
  for (const key of ['dailyRetention','manualRetention','upgradeRetention','graceMinutes']) {
    const n = value[key];
    if (!Number.isInteger(n) || n<1 || n>(key==='graceMinutes'?1440:365)) invalid();
  }
  return {...Object.fromEntries(Object.keys(defaults).map(k=>[k,value[k]])), times:[...value.times].sort()};
}

export async function atomicJson(file,value) {
  const temp = file+'.'+randomUUID()+'.tmp';
  await writeFile(temp, JSON.stringify(value), {mode:0o600,flag:'wx'});
  await rename(temp,file);
}

export async function readPolicy(dir) {
  try {
    const saved = JSON.parse(await readFile(path.join(dir,'backup-policy.json'),'utf8'));
    return {policy:normalizePolicy(saved.policy),revision:saved.revision,updatedAt:saved.updatedAt};
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const interval = Number(process.env.BACKUP_INTERVAL_HOURS || 3);
    return {policy:normalizePolicy({...defaults,interval:interval||3,mode:interval?'interval':'times',
      times:[process.env.BACKUP_SCHEDULE_MORNING || '06:30',process.env.BACKUP_SCHEDULE_EVENING || '18:30'],
      dailyRetention:interval ? Math.max(6,72/interval):6}), revision:'default'};
  }
}

// 用北京时间的固定偏移计算时段，与浏览器、容器所在时区无关。
export function schedule(policy, now = Date.now()) {
  if (!policy.enabled) return {next:null,due:null,deadline:null};
  const day = 86400000, offset = 8*3600000;
  const start = Math.floor((now+offset)/day)*day-offset;
  const slots = policy.mode==='interval' ?
    Array.from({length:24/policy.interval},(_,i)=>i*policy.interval*60) :
    policy.times.map(t=>Number(t.slice(0,2))*60+Number(t.slice(3)));
  const dates = [-2,-1,0,1].flatMap(d=>slots.map(m=>start+d*day+m*60000));
  const due = dates.filter(t=>t<=now).at(-1);
  const deadline = dates.filter(t=>t+policy.graceMinutes*60000<=now).at(-1);
  return {next:new Date(dates.find(t=>t>now)).toISOString(),due:new Date(due).toISOString(),deadline:new Date(deadline).toISOString()};
}

export function createPolicyStore({queueRoot,backupRoot}) {
  let pending = Promise.resolve();
  const status = async () => {
    const saved = await readPolicy(queueRoot);
    let consumer;
    try { consumer = JSON.parse(await readFile(path.join(backupRoot,'.scheduler-state.json'),'utf8')); }
    catch { consumer = null; }
    const age = Date.now()-Date.parse(consumer?.at);
    const online = age>=0 && age<Math.max(180000,Number(consumer?.pollSeconds||0)*2500);
    const plan = schedule(saved.policy);
    // 保存新策略后从下一个计划时刻开始，不追补保存之前的任务。
    if (saved.updatedAt && plan.deadline < saved.updatedAt) plan.deadline = null;
    return {...saved,...plan,online,applied:online && consumer.revision===saved.revision,
      heartbeat:consumer?.at || null};
  };
  return {status,save(input,userId) {
    // 同一服务的多个管理员同时修改时，仅允许从当前版本保存。
    const operation = pending.then(async()=>{
      const policy = normalizePolicy(input?.policy);
      const current = await readPolicy(queueRoot);
      if (current.revision!==input.revision) throw Object.assign(new Error('策略已更新，请重新读取再修改'),{statusCode:409});
      await mkdir(queueRoot,{recursive:true,mode:0o700});
      await atomicJson(path.join(queueRoot,'backup-policy.json'),{policy,revision:randomUUID(),updatedBy:userId,updatedAt:new Date().toISOString()});
      return status();
    });
    pending = operation.catch(()=>{});
    return operation;
  }};
}
