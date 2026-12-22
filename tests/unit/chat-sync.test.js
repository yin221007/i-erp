import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalChat} from '../fixtures/local-chat.js';
import {queryChat} from '../../server/services/chat-sync.js';

test('聊天分页同毫秒不丢消息，摘要只统计可见频道，搜索可查历史附件',async t=>{
  const timestamp = new Date().toISOString();
  const rows = Array.from({length:125},(_,i)=>({
    id:'m'+String(i).padStart(3,'0'), timestamp, channelId:'group', userId:i?'other':'me',
    content:i===1?'报价含税8%':'消息', attachments:i===3?[{name:'预算.xlsx'}]:[]
  }));
  const db=createLocalChat([...rows,{...rows[1],id:'hidden',channelId:'other'},
    {...rows[1],id:'past',channelId:'read',timestamp:'2020-02-01T00:00:00.000Z'}]);
  t.after(()=>db.close());
  const run=q=>queryChat(db,{id:'me',lastReadMap:{read:timestamp}},[{id:'group'},{id:'read'}],q);
  const get=q=>run({sync:'page',channelId:'group',...q});
  const stats=await run({sync:'summary'});
  assert.equal(stats.channels.length,2);
  assert.equal(stats.channels.find(c=>c.id==='group').unread,124);
  assert.equal(stats.channels.find(c=>c.id==='read').unread,0);
  const today=new Date(Date.parse(timestamp)+28800000).toISOString().slice(0,10);
  assert.deepEqual(stats.days,{[today]:125});
  const cursor=m=>JSON.stringify([m.timestamp,m.id]);
  const a=await get(),b=await get({before:cursor(a.items[0])}),c=await get({before:cursor(b.items[0])});
  assert.deepEqual([a.items.length,b.items.length,c.items.length,a.more,b.more,c.more],[50,50,25,true,true,false]);
  assert.deepEqual([...c.items,...b.items,...a.items],rows);
  assert.deepEqual((await get({after:cursor(rows[115])})).items,rows.slice(116));
  assert.deepEqual((await get({q:'%'})).items,[rows[1]]);
  assert.deepEqual(await run({sync:'search',q:'预算.XLSX'}),['group']);
  await assert.rejects(get({before:'bad'}),{statusCode:400});
  await assert.rejects(get({channelId:'other'}),{statusCode:403});
});
