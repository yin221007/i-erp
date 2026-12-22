import React,{useEffect,useState} from 'react';
import {API_URL,apiJson} from '../lib/api';

type Stats={
  requests:number;serverErrors:number;sampleCount:number;p95Ms:number|null;
  databaseMs:number;memoryMiB:number;startedAt:string;
  notifications:{sent:number;failed:number;dispatchErrors:number;lastErrorAt:string|null};
};
const local=(date:string)=>new Date(date).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'});

export default function ServiceHealth(){
  const [stats,setStats]=useState<Stats|null>(null);
  const [offline,setOffline]=useState(false);
  useEffect(()=>{
    let request:AbortController|undefined;
    const refresh=async()=>{
      if(document.hidden || request)return;
      const controller=new AbortController();
      request=controller;
      const timeout=setTimeout(()=>controller.abort(),10000);
      try{
        const next=await apiJson<Stats>(API_URL+'/backup/runtime',{signal:controller.signal});
        if(!next?.notifications)throw new Error();
        if(request===controller){setStats(next);setOffline(false);}
      }catch{if(request===controller)setOffline(true);}
      finally{clearTimeout(timeout);request=undefined;}
    };
    void refresh();
    const timer=setInterval(refresh,30000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',refresh);request?.abort();request=undefined;};
  },[]);
  return <section className="rounded-2xl border dark:border-slate-700 p-4 text-sm space-y-3">
    <h3 className="font-bold">服务运行概况</h3>
    {offline?<p role="alert" className="text-orange-700 dark:text-orange-300">无法读取运行状态，请检查服务连接。30 秒后重试。</p>:
      !stats?<p>正在读取…</p>:<>
        <p className="text-slate-500 dark:text-slate-300">自 {local(stats.startedAt)} 启动以来 · 每 30 秒刷新</p>
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {[['数据库响应',stats.databaseMs+' ms'],['进程内存',stats.memoryMiB+' MiB'],['服务端错误',stats.serverErrors+' / '+stats.requests],
            ['通知失败',String(stats.notifications.failed+stats.notifications.dispatchErrors)]].map(([name,value])=>
            <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-900" key={name}><dt>{name}</dt><dd className="font-bold break-words">{value}</dd></div>)}
        </dl>
        {stats.p95Ms!==null && <p>最近 {stats.sampleCount} 次请求中，95% 在 {stats.p95Ms} 毫秒内完成。</p>}
        <p>按收件人统计，通知渠道全部受理 {stats.notifications.sent} 次，存在失败 {stats.notifications.failed} 次。分发异常 {stats.notifications.dispatchErrors} 次。</p>
        {stats.notifications.lastErrorAt && <p className="text-orange-700 dark:text-orange-300">最近通知异常 {local(stats.notifications.lastErrorAt)}，请检查推送设置。</p>}
      </>}
  </section>;
}
