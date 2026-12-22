import test from 'node:test';
import assert from 'node:assert/strict';
import {appendReceipt} from '../../server/services/receipt-ledger.js';

test('保留历史累计额，按分核账，冲销也能幂等重试',()=>{
  const actor={id:'a',nickname:'财务'};
  const now=new Date('2026-12-20T16:01:00Z');
  const input={id:'receipt01',date:'2026-12-21',kind:'receipt',amount:'0.1',reference:'001',revision:0};
  const post=(p,fields)=>appendReceipt(p,{...input,...fields},actor,now);
  const base={receivedAmount:0.2};
  for (const amount of ['-1','1.001','0','1e3','']) assert.throws(()=>post(base,{amount}));
  for (const date of ['2026-02-29','2026-12-22']) assert.throws(()=>post(base,{date}));
  const saved=post(base);
  assert.equal(saved.openingCents,20);
  assert.equal(saved.receivedAmount,0.3);
  assert.throws(()=>post({...saved,receivedAmount:0.31},{revision:1,id:'receipt02',reference:'002'}),/不符/);
  const reverse={kind:'reversal',id:'reverse01',reference:'',reverses:input.id,revision:1,note:'入错项目'};
  const reverted=post(saved,reverse);
  assert.equal(reverted.receivedAmount,base.receivedAmount);
  assert.equal(post(reverted,reverse),reverted);
  assert.equal(reverted.receiptLedger.length,2);
  assert.throws(()=>post(reverted,{...reverse,id:'reverse02',revision:2}),/已冲销/);
});
