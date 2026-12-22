import React,{useRef,useState} from 'react';
import type {PaymentRecord, ReceiptEntry} from '../types';
import {getBeijingDateString,formatBeijingTime} from '../constants';

const money=(cents:number)=>(cents/100).toLocaleString('zh-CN',{style:'currency',currency:'CNY'});
const field='mt-1 block w-full min-w-0 rounded-xl border bg-white dark:bg-slate-900 dark:border-slate-600 px-3 py-2 min-h-11';
type Props={payment:PaymentRecord;editable:boolean;save:(id:string,input:object)=>Promise<void>};

export default function ReceiptLedger({payment,editable,save}:Props) {
  const [draft,setDraft]=useState<{id:string;date:string;reference:string;note:string;amount:string;original?:ReceiptEntry;revision:number;project:string}|null>(null);
  const [info,setInfo]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const rows=payment.receiptLedger||[];
  const reversed=new Set(rows.map(r=>r.reverses).filter(Boolean));
  const project=payment.projectId || payment.projectName;
  const stale=!!draft && draft.revision!==(payment.revision??0);
  const recorded=!!draft && rows.some(row=>row.id===draft.id);
  const changedProject=!!draft && draft.project!==project;
  const unavailable=!!draft?.original && reversed.has(draft.original.id);
  function open(original?:ReceiptEntry){
    setInfo('');
    setDraft({id:crypto.randomUUID?.() || 'rcpt-'+Date.now()+'-'+Math.random().toString(36).slice(2),
      date:getBeijingDateString(),reference:'',note:'',amount:'',original,project,revision:payment.revision??0});
  }
  async function submit(e:React.FormEvent){
    e.preventDefault();
    if(!draft || !editable || lock.current || stale || recorded || changedProject || unavailable)return;
    const {original,...input}=draft;
    if(original && !confirm('确认冲销 '+original.reference+' 的 '+money(original.cents)+'？原流水会保留。'))return;
    lock.current=true;setBusy(true);setInfo('');
    try {
      await save(payment.id,{...input,kind:original?'reversal':'receipt',reverses:original?.id});
      setDraft(null);setInfo(original?'冲销已登记':'到账已登记');
    } catch(error){setInfo(error instanceof Error?error.message:'登记未确认，请核对凭证后重试');}
    finally{lock.current=false;setBusy(false);}
  }
  return <section className="mt-5 rounded-2xl border p-4 text-sm dark:border-slate-700">
    <div className="flex items-center justify-between gap-2">
      <h4 className="font-bold">收款流水 · {rows.length} 笔</h4>
      {editable && !draft && <button className="min-h-11 rounded-xl bg-emerald-600 px-4 text-white" onClick={()=>open()}>登记到账</button>}
    </div>
    <p className="mt-2 text-slate-500 dark:text-slate-300">期初余额 {money(payment.openingCents??Math.round((payment.receivedAmount||0)*100))} · 历史累计额</p>
    {draft && editable && <form onSubmit={submit} className="mt-3 space-y-3">
      {draft.original?<p className="font-bold text-orange-600 break-all">冲销 {draft.original.reference} · {money(draft.original.cents)}</p>:
        <><label className="block">到账金额（元）<input required inputMode="decimal" pattern="[0-9]+([.][0-9]{1,2})?" className={field} value={draft.amount}
           onChange={e=>setDraft({...draft,amount:e.target.value})}/></label>
        <label className="block">银行流水号或内部凭证号<input required maxLength={100} className={field} value={draft.reference}
           onChange={e=>setDraft({...draft,reference:e.target.value})}/></label></>}
      <label className="block">{draft.original?'冲销日期':'到账日期'}<input required type="date" min={draft.original?.date} max={getBeijingDateString()}
        className={field} value={draft.date} onChange={e=>setDraft({...draft,date:e.target.value})}/></label>
      <label className="block">{draft.original?'冲销原因（必填）':'备注'}<input required={!!draft.original} maxLength={500} className={field} value={draft.note}
        onChange={e=>setDraft({...draft,note:e.target.value})}/></label>
      {!busy && (stale || recorded || changedProject || unavailable) && <div role="alert" className="rounded-xl bg-amber-50 p-3 text-amber-900">
        {changedProject?'所属工程已变更，请取消后重新核对。':recorded?'本次提交的流水已入账，请在下方核对，勿重复登记。':unavailable?'原流水已被冲销，请核对下方记录。':
          <>回款已更新，当前累计到账 {money(Math.round((payment.receivedAmount||0)*100))}。输入已保留，请先核对下方流水。
            <button type="button" className="block min-h-11 font-bold underline"
              onClick={()=>{setDraft({...draft,revision:payment.revision??0});setInfo('')}}>已核对，保留输入继续</button></>}
      </div>}
      <div className="flex justify-end gap-3">
        <button disabled={busy} type="button" className="min-h-11 px-3" onClick={()=>{setDraft(null);setInfo('')}}>取消</button>
        <button disabled={busy || stale || recorded || changedProject || unavailable} className="rounded-xl bg-primary-600 text-white min-h-11 px-4 disabled:opacity-50">{busy?'保存中…':draft.original?'确认冲销':'确认到账'}</button>
      </div>
    </form>}
    {info && !stale && !recorded && !unavailable && !changedProject && <p className="mt-2 break-words" role="status">{info}</p>}
    {[...rows].reverse().map(row=><article key={row.id} className="mt-3 border-t pt-3 break-all dark:border-slate-700">
      <div className="flex flex-wrap justify-between gap-2"><b>{row.date} · {row.kind==='receipt'?reversed.has(row.id)?'已冲销':'到账':'冲销'}</b>
        <strong className={row.cents<0?'text-orange-600':'text-emerald-600'}>{money(row.cents)}</strong></div>
      <p>凭证 {row.reference || rows.find(r=>r.id===row.reverses)?.reference}　{row.note}</p>
      <p className="text-xs text-slate-500 dark:text-slate-300">{row.actor} · {formatBeijingTime(row.createdAt)}</p>
      {row.kind==='receipt' && !reversed.has(row.id) && editable && !draft &&
        <button className="min-h-11 text-orange-700 dark:text-orange-300" onClick={()=>open(row)}>冲销这笔</button>}
    </article>)}
  </section>;
}
