import test from 'node:test';
import assert from 'node:assert/strict';
import { createPushService } from '../../server/services/push.js';

function response(ok = true, body = { code: 200, msg: '执行成功' }) {
  return {
    ok,
    status: ok ? 200 : 502,
    async json() {
      return body;
    }
  };
}

test('PushPlus tests use the fixed official endpoint', async () => {
  const calls = [];
  const service = createPushService({
    fetchImpl: async (...args) => {
      calls.push(args);
      return response();
    }
  });

  await service.sendTest('PushPlus', { pushPlusToken: 'secret-token' });

  assert.equal(calls[0][0], 'https://www.pushplus.plus/send');
  assert.doesNotMatch(calls[0][0], /secret-token/);
  assert.equal(JSON.parse(calls[0][1].body).template, 'txt');
});

test('webhook tests reject non-official hosts', async () => {
  const service = createPushService({
    fetchImpl: async () => response()
  });

  await assert.rejects(
    service.sendTest('WeCom', {
      wecomWebhook: 'https://internal.example/webhook'
    }),
    /official WeCom/
  );
  await assert.rejects(
    service.sendTest('DingTalk', {
      dingtalkWebhook: 'https://internal.example/webhook'
    }),
    /official DingTalk/
  );
});

test('unknown push providers are rejected', async () => {
  const service = createPushService({
    fetchImpl: async () => response()
  });

  await assert.rejects(
    service.sendTest('Unknown', {}),
    /Unsupported push provider/
  );
});

test('PushPlus business errors are rejected even when HTTP succeeds', async () => {
  const service = createPushService({
    fetchImpl: async () => response(true, {
      code: 401,
      msg: 'Token无效'
    })
  });

  await assert.rejects(
    service.sendTest('PushPlus', { pushPlusToken: 'invalid-token' }),
    /Token无效/
  );
});

test('临时不可用时只重试失败的通道，已成功的消息不重复投递',async () => {
  let push = 0, group = 0;
  const service = createPushService({fetchImpl:async url=>{
    if (String(url).includes('pushplus')) return ++push===1 ? {ok:false,status:503} : response();
    group++;
    return response(true,{errcode:0});
  }});
  await service.sendConfigured({pushPlusToken:'test',wecomWebhook:'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test'},
    {title:'提醒',content:'模拟消息'});
  assert.deepEqual([push,group],[2,1]);
});

test('企业微信和钉钉 HTTP 成功但业务返回拒绝时不报成功',async()=>{
  const service=createPushService({fetchImpl:async()=>response(true,{errcode:40001})});
  await assert.rejects(service.sendTest('WeCom',{wecomWebhook:'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=test'}),/rejected/);
  await assert.rejects(service.sendTest('DingTalk',{dingtalkWebhook:'https://oapi.dingtalk.com/robot/send?access_token=test'}),/rejected/);
});
