import {readFile} from 'node:fs/promises';
import ts from 'typescript';
import test from 'node:test';
import assert from 'node:assert/strict';
import { backupHealth } from '../../lib/backup-health.js';
import { pendingApprovalIds, validateReviewers } from '../../lib/approval-flow.js';
import { canWriteResource, filterReadableRecords, canUpdateResource } from '../../server/policies.js';
import { registerShipment, productionTotals, changeProductionShipment } from '../../lib/production-records.js';

test('升级快照、损坏快照和未来时间均不能掩盖漏备', () => {
  const now = Date.parse('2026-12-22T04:00Z');
  const valid = {kind:'daily',selectable:true,createdAt:'2026-12-22T00:00Z'};
  const mixed = [{...valid,kind:'upgrade'}, {...valid,selectable:false}, {...valid,createdAt:'2026-12-23T00:00Z'}];
  assert.deepEqual(backupHealth(mixed,now), {latest:null,overdue:true,invalid:1,drilled:false});
  assert.equal(backupHealth([valid],now).overdue,false);
  assert.equal(backupHealth([valid],now+1).overdue,true);
});

test('审批按最新版本计算，草稿保持私有，不能自审、重复选人或交给只读账号', () => {
  const users = [{id:'a',permission:'ReadWrite'},{id:'b',role:'Admin'},{id:'c',permission:'ReadOnly'}];
  const record = {status:'Pending',applicantId:'c',strategy:'SEQUENTIAL',approverIds:['a','b'],
    versions:[{outcomes:[{approverId:'a'}]},{outcomes:[{approverId:'b'}]}]};
  assert.deepEqual(pendingApprovalIds(record),['b']);
  assert.equal(validateReviewers(record,users),'');
  assert.deepEqual(filterReadableRecords('approvals',users[1],[{...record,status:'Draft'}]),[]);
  for (const approverIds of [['a','a'],['c'],['unknown'],[]]) assert.ok(validateReviewers({...record,approverIds},users));
  assert.match(validateReviewers({...record,applicantId:'b',approverIds:['c']},users),/无审批权限/);
});

test('私聊不允许删除共享历史，群主只能把原群移交给可写的现有成员', () => {
  const users = ['a','b','c'].map(id=>({id,permission:'ReadWrite',role:'Employee'}));
  const group = {id:'group',type:'Group',creatorId:'a',participants:['a','b']};
  assert.equal(canWriteResource('channels',users[0],{...group,type:'Private'},{action:'delete'}),false);
  const transfer = (actor,patch) => canUpdateResource('channels',actor,{...group,...patch},group,{users});
  assert.equal(transfer(users[0],{creatorId:'b'}),true);
  assert.equal(transfer(users[1],{creatorId:'b'}),false);
  assert.equal(transfer(users[0],{creatorId:'c'}),false);
  assert.equal(transfer(users[0],{creatorId:'b',participants:['b']}),false);
});

test('分批发货后只统计余量，拒绝超发和无效日期，撤销恢复原库存', () => {
  const initial = {items:[{id:'item',quantity:3,status:'InStock'}]};
  const first = registerShipment(initial,'item','2026-12-21',1);
  assert.deepEqual(productionTotals(first), {Waiting:0,InStock:2,Shipped:1});
  for (const qty of [-1,0,1.5,3]) assert.throws(()=>registerShipment(first,'item','2026-12-22',qty));
  assert.throws(()=>registerShipment(first,'item','2026-02-29',1));
  const final = registerShipment(first,'item','2026-12-22',2);
  assert.deepEqual(productionTotals(final), {Waiting:0,InStock:0,Shipped:3});
  assert.deepEqual(productionTotals(changeProductionShipment(final,'item',false)),productionTotals(initial));
});

test('北京业务日跨年与月末，日期边界不受本机时区影响',async()=>{
  const source = await readFile(new URL('../../constants.ts',import.meta.url),'utf8');
  const {outputText} = ts.transpileModule(source.slice(source.indexOf('const businessDate'),source.indexOf('export const formatBeijingTime')),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
  const {getBeijingDateString} = await import('data:text/javascript;base64,'+Buffer.from(outputText).toString('base64'));
  assert.equal(getBeijingDateString(new Date('2026-12-31T15:59:59Z')),'2026-12-31');
  assert.equal(getBeijingDateString(new Date('2026-12-31T16:00:00Z')),'2027-01-01');
  assert.equal(getBeijingDateString(new Date('2028-02-29T16:00:00Z')),'2028-03-01');
});
