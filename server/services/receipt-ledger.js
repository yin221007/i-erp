const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode});};

// 金额在服务端按分累计，避免浮点数叠加。历史累计额只作为期初余额。
export function toCents(value) {
  const text=String(value);
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) fail('金额必须非负且最多保留两位小数');
  const [whole,part='']=text.split('.');
  const cents=Number(whole)*100+Number(part.padEnd(2,'0'));
  if(!Number.isSafeInteger(cents) || Math.round(cents/100*100)!==cents) fail('金额超出范围');
  return cents;
}

export function appendReceipt(payment,input,user,now=new Date()){
  const id=input?.id;
  if(typeof id!=='string'|| !/^[a-zA-Z0-9_-]{8,100}$/.test(id)) fail('流水编号无效');
  const {date,kind}=input;
  const note=typeof input.note==='string'?input.note.trim():'';
  const reference=typeof input.reference==='string'?input.reference.trim():'';
  if(!['receipt','reversal'].includes(kind)||note.length>500 || reference.length>100)
    fail('请检查收款类型、凭证号或备注');
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date ||
      date>new Date(now.getTime()+28800000).toISOString().slice(0,10)) fail('请选择有效的实际到账或冲销日期');
  const ledger=payment.receiptLedger || [];
  const opening=payment.openingCents ?? toCents(payment.receivedAmount??0);
  const previous=ledger.find(e=>e.id===id);
  const original=ledger.find(e=>e.kind==='receipt' && e.id===input.reverses);
  if(kind==='reversal' && (!original || !note || date<original.date)) fail('请选择原流水，核对冲销日期并填写原因');
  const cents=kind==='receipt'?toCents(input.amount):-original.cents;
  if(!cents) fail('到账金额须大于零');
  if(kind==='receipt' && !reference) fail('请填写银行流水号或内部凭证号');
  const reverses=kind==='reversal'?original.id:null;
  if(previous) {
    if(previous.actorId===user.id && previous.kind===kind && previous.cents===cents &&
      previous.reference===reference && previous.note===note && previous.date===date && previous.reverses===reverses)
      return payment;
    fail('流水编号已被使用',409);
  }
  if(input.revision!==(payment.revision??0)) fail('回款已更新，请刷新后核对流水',409);
  if(reverses && ledger.some(e=>e.reverses===reverses)) fail('这笔回款已冲销',409);
  if(kind==='receipt' && ledger.some(e=>e.kind==='receipt' && e.reference===reference && !ledger.some(r=>r.reverses===e.id)))
    fail('该凭证已登记，请核对原流水',409);
  const balance=ledger.reduce((n,e)=>n+e.cents,opening);
  if(balance!==toCents(payment.receivedAmount??0)) fail('流水与累计额不符，请先核对数据',409);
  const total=balance+cents;
  if(total<0 || !Number.isSafeInteger(total) || toCents(total/100)!==total) fail('请核对金额');
  const row={id,date,kind,cents,reference,note,reverses,actorId:user.id,actor:user.nickname,createdAt:now.toISOString()};
  return {...payment,openingCents:opening,receiptLedger:[...ledger,row],receivedAmount:total/100,
    revision:(payment.revision??0)+1};
}
