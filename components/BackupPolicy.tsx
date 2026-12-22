import React,{useEffect,useState} from 'react';
import {API_URL,apiJson} from '../lib/api';

type Policy = {
  enabled:boolean;mode:'interval'|'times';interval:number;times:string[];
  dailyRetention:number;manualRetention:number;upgradeRetention:number;graceMinutes:number;
};
type State = {
  policy:Policy;revision:string;online:boolean;applied:boolean;heartbeat:string|null;
  next:string|null;deadline:string|null;
};
const url = API_URL+'/backup/policy';
const control = 'block w-full min-w-0 min-h-11 mt-1 rounded-xl border px-2 bg-white dark:border-slate-600 dark:bg-slate-900';
const date = (iso:string|null)=>iso ? new Date(iso).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}) : '暂无';
const numbers = [
  ['dailyRetention','常规保留（份）'],['manualRetention','手动保留（份）'],
  ['upgradeRetention','升级保留（份）'],['graceMinutes','超时告警（分钟）']
] as const;

export default function BackupPolicy({latest}:{latest:string|null}) {
  const [saved,setSaved] = useState<State>();
  const [draft,setDraft] = useState<Policy>();
  const [feedback,setFeedback] = useState('');
  const [busy,setBusy] = useState(false);
  const [version,refresh] = useState(0);

  useEffect(()=>{
    let active = true;
    const load = async (first:boolean)=>{
      try {
        const result = await apiJson<State>(url);
        if (!active) return;
        if (first) { setSaved(result);setDraft(result.policy);setFeedback(''); }
        else setSaved(old=>old?.revision===result.revision ? result : old);
      } catch { if (active) setFeedback('策略读取失败，请刷新并检查调度服务。'); }
    };
    void load(true);
    // 只更新调度回执，不覆盖管理员正在编辑的输入。
    const timer = window.setInterval(()=>{if (!document.hidden) void load(false);},30000);
    return ()=>{active=false;window.clearInterval(timer);};
  },[version]);

  const changed = JSON.stringify(draft)!==JSON.stringify(saved?.policy);
  const reload = <button type="button" className="min-h-11 px-2 text-primary-600" disabled={busy}
    onClick={()=>{if (!changed || confirm('放弃未保存的策略修改，重新读取？')) refresh(v=>v+1);}}>重新读取</button>;
  if (!draft || !saved) return <div role="status">{feedback || '正在读取备份策略…'} {reload}</div>;
  const set = (patch:Partial<Policy>)=>{setDraft({...draft,...patch});setFeedback('');};
  const late = !latest || (saved.deadline && Date.parse(latest)<Date.parse(saved.deadline));
  const save = async ()=>{
    if (busy || !changed) return;
    if (draft.times.some(t=>!t) || new Set(draft.times).size!==draft.times.length)
      return setFeedback('请选择有效时刻，同一天不能重复。');
    if (numbers.some(([key])=>!Number.isInteger(draft[key]) || draft[key]<1 || draft[key]>(key==='graceMinutes'?1440:365)))
      return setFeedback('保留份数可填 1 至 365，超时告警可填 1 至 1440 分钟。');
    const warnings = [];
    if (!draft.enabled && saved.policy.enabled) warnings.push('将暂停自动备份。');
    if (numbers.some(([k])=>k!=='graceMinutes' && draft[k]<saved.policy[k]))
      warnings.push('下次备份可能清理超过新保留份数的未锁定副本。');
    if (warnings.length && !confirm(warnings.join('')+'确定保存？')) return;
    setBusy(true);
    try {
      const result = await apiJson<State>(url,{method:'PUT',json:{policy:draft,revision:saved.revision}});
      setSaved(result);setDraft(result.policy);setFeedback('策略已保存。请核对调度器回执。');
    } catch (error) {setFeedback(error instanceof Error?error.message:'保存失败，输入已保留。');}
    finally{setBusy(false);}
  };

  return <section className="space-y-3 rounded-2xl border p-4 text-sm dark:border-slate-700">
    <div className="flex items-center justify-between gap-2"><h3 className="font-bold">自动备份策略</h3>{reload}</div>
    <div role="status" className={'rounded-xl p-3 leading-6 '+(!saved.applied || late || !saved.policy.enabled ?
        'bg-amber-50 text-amber-900':'bg-emerald-50 text-emerald-900')}>
      <strong>{!saved.online?'未收到调度器心跳，请检查服务和挂载':!saved.applied?'调度器在线，等待读取新策略':
        !saved.policy.enabled?'自动备份已暂停':!latest?'策略已应用，尚未发现常规备份':late?'调度器在线，常规备份已超时':'调度器已应用当前策略'}</strong>
      <p>最近心跳　{date(saved.heartbeat)}</p>
      {saved.policy.enabled && <p>下次计划　{date(saved.next)}（北京时间）</p>}
    </div>
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      <label className="flex items-center gap-2 min-h-11"><input type="checkbox" className="h-5 w-5" checked={draft.enabled}
        onChange={e=>set({enabled:e.target.checked})}/>启用自动备份</label>
      <label className="block">运行方式
        <select className={control} value={draft.mode} onChange={e=>set({mode:e.target.value as Policy['mode']})}>
          <option value="interval">按小时间隔</option><option value="times">每日指定时刻</option>
        </select>
      </label>
      {draft.mode==='interval'?<label className="block">备份间隔（从北京时间零点起算）
        <select className={control} value={draft.interval} onChange={e=>set({interval:Number(e.target.value)})}>
          {[1,2,3,4,6,8,12,24].map(n=><option key={n} value={n}>每 {n} 小时</option>)}
        </select>
      </label>:<div className="space-y-2">
        {draft.times.map((time,i)=><div className="flex items-center gap-2" key={i}>
          <input type="time" aria-label={'备份时刻'+(i+1)} className={control} value={time}
            onChange={e=>set({times:draft.times.map((t,j)=>j===i?e.target.value:t)})}/>
          <button type="button" className="min-h-11 shrink-0 px-2 disabled:opacity-40" disabled={draft.times.length===1}
            onClick={()=>set({times:draft.times.filter((_,j)=>i!==j)})}>移除</button></div>)}
        <button type="button" className="min-h-11 text-primary-600" disabled={draft.times.length>=24}
          onClick={()=>set({times:[...draft.times,'']})}>＋ 添加时刻</button>
      </div>}
      <div className="grid grid-cols-2 gap-2">
        {numbers.map(([key,label])=><label key={key}>{label}
          <input className={control} type="number" inputMode="numeric" min={1} max={key==='graceMinutes'?1440:365}
            value={draft[key]||''} onChange={e=>set({[key]:Number(e.target.value)})}/>
        </label>)}
      </div>
      <p className="text-xs leading-5">每天计划 {draft.mode==='interval'?24/draft.interval:draft.times.length} 次。保留份数受可用空间和容量上限约束，已锁定副本不参与清理。策略单独保存。</p>
      {feedback && <p role="status" className="break-words">{feedback}</p>}
      <button type="button" className="min-h-11 w-full rounded-xl bg-primary-600 px-4 font-bold text-white disabled:opacity-50"
        disabled={busy || !changed} onClick={save}>{busy?'保存中…':'保存备份策略'}</button>
    </fieldset>
  </section>;
}
