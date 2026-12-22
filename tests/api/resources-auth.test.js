import { request as httpRequest } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../../server/app.js';
import { hashPassword } from '../../server/auth/passwords.js';

class FakeResourcePool {
  constructor(users, resources) {
    this.users = new Map(users.map(user => [user.id, structuredClone(user)]));
    this.resources = new Map(
      Object.entries(resources).map(([name, records]) => [
        name,
        new Map(records.map(record => [record.id, structuredClone(record)]))
      ])
    );
    this.sessions = new Map();
    this.projectSequences = new Map();
  }

  async query(sql, parameters = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized.includes('FROM users') && normalized.includes('JSON_EXTRACT')) {
      const user = [...this.users.values()].find(
        item => item.nickname.toLowerCase() === parameters[0]
      );
      return [user ? [{ id: user.id, json_data: JSON.stringify(user) }] : [], []];
    }

    if (normalized.startsWith('SELECT owner_id FROM upload_owners')) {
      const known = [
        '/api/uploads/12345678-1234-4123-8123-123456789abc.jpg',
        '/api/uploads/22345678-1234-4123-8123-123456789abc.jpg',
        '/api/uploads/1769674116177-400514667.pdf',
        '/api/uploads/1769674116177-400514667.xlsx',
        '/api/uploads/12345678-1234-4123-8123-123456789abc.mp4'
      ];
      return [known.includes(parameters[0]) ? [{ owner_id: 'u-2' }] : [], []];
    }
    if (normalized.includes('WHERE JSON_SEARCH')) return [[], []];
    const updateJson = normalized.match(/^UPDATE `([a-z_]+)` SET json_data = \? WHERE id = \?(?: AND COALESCE\(JSON_EXTRACT\(json_data, '\$\.revision'\), 0\) = \?)?$/);
    if (updateJson) {
      const [json, id, expected] = parameters;
      const rows = updateJson[1] === 'users' ? this.users : this.resources.get(updateJson[1]);
      if (!rows?.has(id) || (expected !== undefined && (rows.get(id).revision ?? 0) !== expected)) {
        return [{ affectedRows: 0 }, []];
      }
      rows.set(id, JSON.parse(json));
      return [{ affectedRows: 1 }, []];
    }
    if (normalized.startsWith('INSERT INTO auth_sessions')) {
      const [id, tokenHash, userId, , , , , expiresAt, absoluteExpiresAt] =
        parameters;
      this.sessions.set(id, {
        id,
        tokenHash,
        userId,
        expiresAt,
        absoluteExpiresAt,
        revokedAt: null
      });
      return [{ affectedRows: 1 }, []];
    }

    if (normalized.includes('FROM auth_sessions AS sessions')) {
      const [tokenHash, now] = parameters;
      const session = [...this.sessions.values()].find(
        item =>
          item.tokenHash === tokenHash &&
          !item.revokedAt &&
          item.expiresAt > now &&
          item.absoluteExpiresAt > now
      );
      if (!session) return [[], []];
      return [[{
        session_id: session.id,
        expires_at: session.expiresAt,
        absolute_expires_at: session.absoluteExpiresAt,
        json_data: JSON.stringify(this.users.get(session.userId))
      }], []];
    }

    if (normalized.startsWith('UPDATE auth_sessions SET last_seen_at')) {
      return [{ affectedRows: 1 }, []];
    }

    if (
      normalized.startsWith('UPDATE auth_sessions SET revoked_at') &&
      normalized.includes('WHERE user_id = ?')
    ) {
      const [revokedAt, userId] = parameters.length===1 ? [new Date(),parameters[0]] : parameters;
      let affectedRows = 0;
      for (const session of this.sessions.values()) {
        if (session.userId === userId && !session.revokedAt) {
          session.revokedAt = revokedAt;
          affectedRows += 1;
        }
      }
      return [{ affectedRows }, []];
    }

    if (normalized === 'SELECT json_data FROM channels WHERE id = ? LIMIT 1') {
      const channel = this.resources.get('channels')?.get(parameters[0]);
      return [channel ? [{json_data:JSON.stringify(channel)}] : [], []];
    }
    if (normalized === 'SELECT json_data FROM users WHERE id = ? LIMIT 1') {
      const user = this.users.get(parameters[0]);
      return [user ? [{ json_data: JSON.stringify(user) }] : [], []];
    }

    if (normalized === 'SELECT json_data FROM users') {
      return [[...this.users.values()].map(user => ({
        json_data: JSON.stringify(user)
      })), []];
    }

    if (normalized.startsWith('INSERT IGNORE INTO project_contract_sequences')) {
      const [year] = parameters;
      if (!this.projectSequences.has(year)) this.projectSequences.set(year, 0);
      return [{ affectedRows: 1 }, []];
    }

    if (normalized.startsWith('SELECT last_number FROM project_contract_sequences')) {
      const [year] = parameters;
      return [[{ last_number: this.projectSequences.get(year) }], []];
    }

    if (normalized === 'SELECT id, json_data FROM projects ORDER BY id FOR UPDATE') {
      const projects = this.resources.get('projects') || new Map();
      return [[...projects].map(([id, data]) => ({
        id,
        json_data: JSON.stringify(data)
      })), []];
    }

    if (normalized.startsWith('UPDATE project_contract_sequences SET last_number')) {
      const [lastNumber, year] = parameters;
      this.projectSequences.set(year, lastNumber);
      return [{ affectedRows: 1 }, []];
    }

    if (normalized === 'INSERT INTO recycle_bin (id, json_data) VALUES (?, ?)') {
      if (!this.resources.has('recycle_bin')) this.resources.set('recycle_bin', new Map());
      this.resources.get('recycle_bin').set(parameters[0], JSON.parse(parameters[1]));
      return [{ affectedRows: 1 }];
    }
    const deletion = normalized.match(/^DELETE FROM `([a-z_]+)` WHERE id = \?$/);
    if (deletion) {
      const records=deletion[1]==='users'?this.users:this.resources.get(deletion[1]);
      return [{ affectedRows: Number(records?.delete(parameters[0])) }];
    }
    const recordByIdMatch = normalized.match(
      /^SELECT json_data FROM `([a-z_]+)` WHERE id = \?(?: LIMIT 1| FOR UPDATE)?$/
    );
    if (recordByIdMatch) {
      const table = recordByIdMatch[1];
      const records = table === 'users'
        ? this.users
        : this.resources.get(table) || new Map();
      const record = records.get(parameters[0]);
      return [record ? [{ json_data: JSON.stringify(record) }] : [], []];
    }

    const replaceMatch = normalized.match(
      /^(?:INSERT|REPLACE) INTO `([a-z_]+)` \(id, json_data, updated_at\) VALUES \(\?, \?, CURRENT_TIMESTAMP\)$/
    );
    if (replaceMatch) {
      const [id, jsonData] = parameters;
      const record = JSON.parse(jsonData);
      const table = replaceMatch[1];
      const records = table === 'users'
        ? this.users
        : this.resources.get(table) || new Map();
      records.set(id, record);
      if (table !== 'users') this.resources.set(table, records);
      return [{ affectedRows: 1 }, []];
    }

    const tableMatch = normalized.match(
      /^SELECT json_data FROM `([a-z_]+)`(?: ORDER BY created_at ASC)?$/
    );
    if (tableMatch) {
      const table = tableMatch[1];
      const records = table === 'users'
        ? this.users
        : this.resources.get(table) || new Map();
      return [[...records.values()].map(json_data => ({
        json_data: JSON.stringify(json_data)
      })), []];
    }

    throw new Error(`Unexpected SQL in fake resource pool: ${normalized}`);
  }

  async getConnection() {
    return {
      query: this.query.bind(this),
      beginTransaction: async () => undefined,
      commit: async () => undefined,
      rollback: async () => undefined,
      release: () => undefined
    };
  }
}

const config = {
  trustProxy: 1,
  publicOrigins: ['https://erp.example.test']
};

async function createResourceTestApp() {
  const users = [
    {
      id: 'u-1',
      nickname: 'admin',
      password: await hashPassword('admin-password'),
      department: '总经办',
      role: 'Admin',
      isDefaultAdmin: true,
      avatar: ''
    },
    {
      id: 'u-2',
      nickname: 'alice',
      password: await hashPassword('alice-password'),
      department: '工程部',
      role: 'User',
      permission: 'ReadWrite',
      avatar: '',
      preferences: {
        sound: true,
        webhooks: { pushPlusToken: 'private-token' }
      }
    },
    {
      id: 'u-3',
      nickname: 'sales-manager',
      password: await hashPassword('sales-manager-password'),
      department: '销售部',
      role: 'Manager',
      permission: 'ReadWrite',
      avatar: ''
    }
  ];
  const pool = new FakeResourcePool(users, {
    projects: [
      {
        id: 'p-1',
        name: 'Project',
        manager: 'alice',
        nodes: [{ id: 'node-1', title: '设备定位', phase: '进场施工' }]
      },
      { id: 'p-sales', name: 'Sales Project', manager: 'sales-manager' },
      { id: 'p-hidden', name: 'Hidden', manager: 'admin' }
    ],
    payments: [{
      id: 'pay-hidden',
      projectId: 'p-hidden',
      projectName: 'Hidden',
      managerName: 'admin'
    }],
    ai_messages: [
      { id: 'a-1', userId: 'u-2', content: 'mine' },
      { id: 'a-2', userId: 'u-1', content: 'other' }
    ]
  });
  return { app: createApp({ pool, config }), pool };
}

async function login(app) {
  const response = await request(app)
    .post('/auth/login')
    .send({ username: 'alice', password: 'alice-password' })
    .expect(200);
  return response.headers['set-cookie'][0].split(';')[0];
}

async function loginAdmin(app) {
  const response = await request(app)
    .post('/auth/login')
    .send({ username: 'admin', password: 'admin-password' })
    .expect(200);
  return response.headers['set-cookie'][0].split(';')[0];
}

async function loginSalesManager(app) {
  const response = await request(app)
    .post('/auth/login')
    .send({
      username: 'sales-manager',
      password: 'sales-manager-password'
    })
    .expect(200);
  return response.headers['set-cookie'][0].split(';')[0];
}

test('resource reads require a server session', async () => {
  const { app } = await createResourceTestApp();

  await request(app).get('/projects').expect(401);
  await request(app).get('/users').set('x-user-id', 'u-1').expect(401);
});

test('user reads remove passwords and webhook credentials', async () => {
  const { app } = await createResourceTestApp();
  const cookie = await login(app);
  const response = await request(app)
    .get('/users')
    .set('Cookie', cookie)
    .expect(200);

  assert.equal(response.body.length, 3);
  assert.equal(response.body.some(user => 'password' in user), false);
  assert.equal(
    response.body.some(user => user.preferences?.webhooks),
    false
  );
});

test('updating safe user fields preserves hidden credentials and preferences', async () => {
  const { app, pool } = await createResourceTestApp();
  const cookie = await loginAdmin(app);
  const originalPassword = pool.users.get('u-1').password;
  pool.users.set('u-1', {
    ...pool.users.get('u-1'),
    lastReadMap: { general: '2026-07-18T00:00:00.000Z' },
    preferences: {
      sound: true,
      webhooks: { pushPlusToken: 'private-token' }
    }
  });

  await request(app)
    .put('/users/u-1')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      id: 'u-1',
      nickname: 'admin',
      department: '总经办',
      role: 'Admin',
      isDefaultAdmin: true,
      avatar: ''
    })
    .expect(200);

  assert.equal(pool.users.get('u-1').password, originalPassword);
  assert.deepEqual(pool.users.get('u-1').lastReadMap, {
    general: '2026-07-18T00:00:00.000Z'
  });
  assert.deepEqual(pool.users.get('u-1').preferences, {
    sound: true,
    webhooks: { pushPlusToken: 'private-token' }
  });
});

test('changing a password revokes every existing session for that user', async () => {
  const { app } = await createResourceTestApp();
  const memberCookie = await login(app);
  const adminCookie = await loginAdmin(app);

  await request(app)
    .put('/users/u-2')
    .set('Cookie', adminCookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      nickname: 'alice',
      password: 'new-alice-password',
      department: '工程部',
      role: 'User',
      permission: 'ReadWrite',
      avatar: ''
    })
    .expect(200);

  await request(app)
    .get('/auth/me')
    .set('Cookie', memberCookie)
    .expect(401);
});

test('user creation validates passwords and case-insensitive unique usernames', async () => {
  const { app } = await createResourceTestApp();
  const cookie = await loginAdmin(app);

  await request(app)
    .post('/users')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      id: 'u-duplicate',
      nickname: 'ADMIN',
      password: 'new-password',
      department: '工程部',
      role: 'User',
      permission: 'ReadWrite',
      avatar: ''
    })
    .expect(409);

  await request(app)
    .post('/users')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      id: 'u-empty-password',
      nickname: 'new-user',
      password: '',
      department: '工程部',
      role: 'User',
      permission: 'ReadWrite',
      avatar: ''
    })
    .expect(400);
});

test('AI message reads return only the authenticated user records', async () => {
  const { app } = await createResourceTestApp();
  const cookie = await login(app);
  const response = await request(app)
    .get('/ai_messages')
    .set('Cookie', cookie)
    .expect(200);

  assert.deepEqual(response.body.map(message => message.id), ['a-1']);
});

test('unknown resource identifiers are rejected before database access', async () => {
  const { app } = await createResourceTestApp();
  const cookie = await login(app);

  await request(app)
    .get('/projects%3B%20DROP%20TABLE%20users')
    .set('Cookie', cookie)
    .expect(404);
});

test('create rejects an existing id instead of replacing a hidden record', async () => {
  const { app, pool } = await createResourceTestApp();
  const cookie = await login(app);

  await request(app)
    .post('/payments')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      id: 'pay-hidden',
      projectId: 'p-1',
      projectName: 'Project',
      managerName: 'alice'
    })
    .expect(409);

  assert.equal(pool.resources.get('payments').get('pay-hidden').projectId, 'p-hidden');
});

test('project creation assigns server UUID and a company annual contract code', async () => {
  const { app, pool } = await createResourceTestApp();
  const cookie = await login(app);
  const response = await request(app)
    .post('/projects')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      id: 'client-forged-id',
      code: 'PJ-CLIENT-FORGED',
      name: '服务器编号工程',
      clientName: '测试建设单位',
      manager: 'alice',
      internalContractNo: '',
      nodes: []
    })
    .expect(201);

  assert.match(
    response.body.id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  );
  assert.match(response.body.code, /^\d{4}-\d{2}-001$/);
  assert.equal(response.body.internalContractNo, response.body.code);
  assert.notEqual(response.body.id, 'client-forged-id');
  assert.notEqual(response.body.code, 'PJ-CLIENT-FORGED');
  assert.deepEqual(
    pool.resources.get('projects').get(response.body.id),
    response.body
  );
});

test('manual project codes take priority and duplicate codes are rejected', async () => {
  const { app } = await createResourceTestApp();
  const cookie = await login(app);
  const first = await request(app)
    .post('/projects')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      name: '人工编号工程',
      clientName: '测试建设单位',
      manager: 'alice',
      internalContractNo: ' IN-2026-088 ',
      nodes: []
    })
    .expect(201);
  assert.equal(first.body.code, 'IN-2026-088');
  assert.equal(first.body.internalContractNo, 'IN-2026-088');

  await request(app)
    .post('/projects')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      name: '重复人工编号工程',
      clientName: '测试建设单位',
      manager: 'alice',
      internalContractNo: 'in-2026-088',
      nodes: []
    })
    .expect(409);
});

test('project identity, code and creation time stay immutable after creation', async () => {
  const { app } = await createResourceTestApp();
  const cookie = await login(app);
  const created = await request(app)
    .post('/projects')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      name: '不可变编号工程',
      clientName: '测试建设单位',
      manager: 'alice',
      internalContractNo: '',
      nodes: []
    })
    .expect(201);

  const updated = await request(app)
    .put(`/projects/${created.body.id}`)
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      ...created.body,
      id: 'forged-project-id',
      code: 'FORGED-CODE',
      internalContractNo: 'FORGED-CODE',
      createdAt: '1999-01-01T00:00:00.000Z',
      name: '允许更新的工程名称'
    })
    .expect(200);

  assert.equal(updated.body.id, created.body.id);
  assert.equal(updated.body.code, created.body.code);
  assert.equal(updated.body.internalContractNo, created.body.internalContractNo);
  assert.equal(updated.body.createdAt, created.body.createdAt);
  assert.equal(updated.body.name, '允许更新的工程名称');
});

test('approval creation always persists an initial auditable version', async () => {
  const { app, pool } = await createResourceTestApp();
  const cookie = await login(app);
  pool.resources.set('archives', new Map([['archive-1', {id: 'archive-1', projectId: 'p-1'}]]));
  const createdAt = '2026-07-29T00:00:00.000Z';
  const response = await request(app)
    .post('/approvals')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      id: 'approval-1',
      title: '删除申请',
      type: 'Deletion',
      strategy: 'OR_SIGN',
      approverIds: ['u-1'],
      approverNamesDisplay: 'admin',
      status: 'Pending',
      currentContent: '申请删除档案',
      currentAttachments: [],
      versions: [],
      createdAt,
      updatedAt: createdAt,
      relatedId: 'archive-1',
      relatedType: 'archives'
    })
    .expect(201);

  assert.deepEqual(response.body.versions, [{
    version: 1,
    content: '申请删除档案',
    attachments: [],
    submittedAt: createdAt,
    outcomes: []
  }]);
  assert.deepEqual(
    pool.resources.get('approvals').get('approval-1').versions,
    response.body.versions
  );
});

test('sales project manager can create and update production data only for the assigned project', async () => {
  const { app, pool } = await createResourceTestApp();
  const cookie = await loginSalesManager(app);

  await request(app)
    .post('/production')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      id: 'p-sales',
      projectId: 'p-sales',
      projectName: 'Sales Project',
      items: [{ id: 'item-1', name: '工作台', quantity: 1, status: 'Waiting' }]
    })
    .expect(201);

  assert.equal(pool.resources.get('production').get('p-sales').items.length, 1);

  await request(app)
    .put('/production/p-sales')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      id: 'p-sales',
      projectId: 'p-sales',
      projectName: 'Sales Project',
      items: [
        { id: 'item-1', name: '工作台', quantity: 1, status: 'InStock' },
        { id: 'item-2', name: '烟罩', quantity: 2, status: 'Waiting' }
      ]
    })
    .expect(200);

  assert.equal(pool.resources.get('production').get('p-sales').items.length, 2);
  assert.equal(
    pool.resources.get('production').get('p-sales').items[0].status,
    'InStock'
  );

  await request(app)
    .put('/production/p-sales')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      id: 'p-sales',
      projectId: 'p-hidden',
      projectName: 'Hidden',
      items: []
    })
    .expect(403);

  assert.equal(
    pool.resources.get('production').get('p-sales').projectId,
    'p-sales'
  );

  await request(app)
    .post('/production')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      id: 'p-hidden',
      projectId: 'p-hidden',
      projectName: 'Hidden',
      manager: 'sales-manager',
      items: []
    })
    .expect(403);

  assert.equal(pool.resources.get('production').has('p-hidden'), false);
});

test('existing account carries a production record through new and old frontend writes', async () => {
  const { app } = await createResourceTestApp();
  const cookie = await loginSalesManager(app);
  const legacy = {
    id: 'p-sales', projectId: 'p-sales', projectName: 'Sales Project', projectCode: 'A-01',
    items: [{ id: 'old-device', name: '工作台', model: '1200×600×800', quantity: 1, notes: '原记录', status: 'InStock' }]
  };
  const create = payload => request(app).post('/production').set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test').send(payload);
  const read = async () => {
    const response = await request(app).get('/production').set('Cookie', cookie).expect(200);
    return response.body.find(record => record.id === legacy.id);
  };
  const update = payload => request(app).put('/production/p-sales').set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test').send(payload);

  await create(legacy).expect(201);
  const before = await read();
  assert.deepEqual(before.items, legacy.items);
  const newDevice = { id: 'table-1:1', name: '蒸饭柜', model: '24 盘', notes: '接线确认', quantity: 1, status: 'Shipped' };
  const sourceTables = [{ id: 'table-1', title: '主厨房', fileName: '清单.docx', columnCount: 2, rows: [
    { cells: [{ column: 0, text: '热加工区', colSpan: 2 }] },
    { itemId: newDevice.id, cells: [{ column: 0, text: '蒸饭柜' }, { column: 1, text: '380 V\n24 kW' }] }
  ] }];
  const itemDetails = { [newDevice.id]: { sourcing: 'Outsourced', outsourcedInstallation: true, shipmentDate: '2026-11-22' } };
  await update({ ...before, items: [...before.items, newDevice], sourceTables, itemDetails }).expect(200);

  // 回退前端通过保留工程记录的其他键、只替换 items 的方式保存旧页面修改。
  const duringRollback = await read();
  assert.deepEqual(duringRollback.items, [...legacy.items, newDevice]);
  await update({ ...duringRollback, items: [{ ...legacy.items[0], notes: '旧版补录' }, newDevice] }).expect(200);

  const after = await read();
  assert.deepEqual(after.sourceTables, sourceTables);
  assert.deepEqual(after.itemDetails, itemDetails);
  assert.equal(after.items[0].notes, '旧版补录');
  assert.deepEqual(after.items[1], newDevice);
});

test('update rejects retargeting a hidden record into a visible project', async () => {
  const { app, pool } = await createResourceTestApp();
  const cookie = await login(app);

  await request(app)
    .put('/payments/pay-hidden')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      id: 'pay-hidden',
      projectId: 'p-1',
      projectName: 'Project',
      managerName: 'alice'
    })
    .expect(403);

  assert.equal(pool.resources.get('payments').get('pay-hidden').projectId, 'p-hidden');
});

test('media archives require a valid project, phase, date, type and protected upload URL', async () => {
  const { app, pool } = await createResourceTestApp();
  const cookie = await login(app);
  const baseRecord = {
    id: 'media-1',
    title: '安装现场',
    category: 'Media',
    projectId: 'p-1',
    projectName: 'Forged project name',
    fileType: 'JPG',
    size: '1.0 MB',
    uploadDate: '2026-07-26T04:00:00.000Z',
    uploader: 'forged-user',
    url: '/api/uploads/12345678-1234-4123-8123-123456789abc.jpg',
    mediaPhase: '进场施工',
    capturedAt: '2026-07-26',
    mediaType: 'image',
    description: '灶台定位完成',
    mediaAlbumId: 'album-1',
    mediaAlbumTitle: '设备定位现场',
    workflowNodeId: 'node-1',
    workflowNodeTitle: 'Forged node title'
  };

  const response = await request(app)
    .post('/archives')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send(baseRecord)
    .expect(201);

  assert.equal(response.body.projectName, 'Project');
  assert.equal(response.body.uploader, 'alice');
  assert.equal(response.body.uploaderId, 'u-2');
  assert.equal(response.body.workflowNodeTitle, '设备定位');
  assert.equal(pool.resources.get('archives').get('media-1').uploader, 'alice');
  assert.equal(pool.resources.get('archives').get('media-1').uploaderId, 'u-2');

  for (const [suffix, patch] of [
    ['project', { projectId: 'missing' }],
    ['phase', { mediaPhase: '未知阶段' }],
    ['date', { capturedAt: '2026-02-30' }],
    ['type', { mediaType: 'audio' }],
    ['url', { url: 'https://evil.example/media.jpg' }],
    ['extension', { fileType: 'MP4' }],
    ['url-extension', {
      url: '/api/uploads/12345678-1234-4123-8123-123456789abc.png'
    }],
    ['folder-id', { mediaAlbumId: '../unsafe' }],
    ['folder-title', { mediaAlbumTitle: '' }],
    ['node', { workflowNodeId: 'missing-node' }]
  ]) {
    await request(app)
      .post('/archives')
      .set('Cookie', cookie)
      .set('Origin', 'https://erp.example.test')
      .send({ ...baseRecord, ...patch, id: `invalid-${suffix}` })
      .expect(400);
  }

  await request(app)
    .post('/archives')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      ...baseRecord,
      id: 'media-2',
      title: '设备定位第二张',
      url: '/api/uploads/22345678-1234-4123-8123-123456789abc.jpg'
    })
    .expect(201);

  await request(app)
    .post('/archives')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      ...baseRecord,
      id: 'folder-mismatch',
      title: '同文件夹第二张',
      mediaAlbumTitle: '伪造的另一个文件夹名称',
      url: '/api/uploads/22345678-1234-4123-8123-123456789abc.jpg'
    })
    .expect(400);
});

test('only the archive uploader or default administrator can rename a stored file', async () => {
  const { app, pool } = await createResourceTestApp();
  const original = {
    id: 'archive-rename',
    title: '原文件名',
    category: 'Invoice',
    projectId: 'p-1',
    projectName: 'Project',
    fileType: 'PDF',
    size: '12 KB',
    uploadDate: '2026-08-11T00:00:00.000Z',
    uploader: 'alice',
    url: '/api/uploads/1769674116177-400514667.pdf',
    createdAt: '2026-08-11T00:00:00.000Z'
  };
  pool.resources.set('archives', new Map([[original.id, original]]));

  const uploaderCookie = await login(app);
  const uploaderRename = await request(app)
    .patch('/archives/archive-rename/name')
    .set('Cookie', uploaderCookie)
    .set('Origin', 'https://erp.example.test')
    .send({ title: '  海牛厨房设备发票  ', url: '/api/uploads/forged.pdf' })
    .expect(200);
  assert.equal(uploaderRename.body.title, '海牛厨房设备发票');
  assert.equal(uploaderRename.body.url, original.url);
  assert.equal(uploaderRename.body.fileType, 'PDF');
  assert.equal(uploaderRename.body.uploaderId, 'u-2');

  const managerCookie = await loginSalesManager(app);
  await request(app)
    .patch('/archives/archive-rename/name')
    .set('Cookie', managerCookie)
    .set('Origin', 'https://erp.example.test')
    .send({ title: '无权修改' })
    .expect(403);

  const ordinaryAdmin = {
    id: 'u-ordinary-admin',
    nickname: 'ordinary-admin',
    password: await hashPassword('ordinary-admin-password'),
    department: '总经办',
    role: 'Admin',
    permission: 'ReadWrite',
    isDefaultAdmin: false,
    avatar: ''
  };
  pool.users.set(ordinaryAdmin.id, ordinaryAdmin);
  const ordinaryAdminLogin = await request(app)
    .post('/auth/login')
    .send({ username: 'ordinary-admin', password: 'ordinary-admin-password' })
    .expect(200);
  const ordinaryAdminCookie = ordinaryAdminLogin.headers['set-cookie'][0].split(';')[0];
  await request(app)
    .patch('/archives/archive-rename/name')
    .set('Cookie', ordinaryAdminCookie)
    .set('Origin', 'https://erp.example.test')
    .send({ title: '普通管理员无权修改' })
    .expect(403);

  await request(app)
    .put('/archives/archive-rename')
    .set('Cookie', managerCookie)
    .set('Origin', 'https://erp.example.test')
    .send({ ...pool.resources.get('archives').get(original.id), title: '通用接口旁路' })
    .expect(403);

  const currentRecord = pool.resources.get('archives').get(original.id);
  await request(app)
    .put('/archives/archive-rename')
    .set('Cookie', uploaderCookie)
    .set('Origin', 'https://erp.example.test')
    .send({
      ...currentRecord,
      url: '/api/uploads/1769674116177-400514667.xlsx',
      fileType: 'XLSX'
    })
    .expect(400);
  assert.equal(pool.resources.get('archives').get(original.id).url, original.url);
  assert.equal(pool.resources.get('archives').get(original.id).fileType, 'PDF');

  for (const title of ['', '   ', '错误/名称', '错误.', 'a'.repeat(201)]) {
    await request(app)
      .patch('/archives/archive-rename/name')
      .set('Cookie', uploaderCookie)
      .set('Origin', 'https://erp.example.test')
      .send({ title })
      .expect(400);
  }

  const adminCookie = await loginAdmin(app);
  const adminRename = await request(app)
    .patch('/archives/archive-rename/name')
    .set('Cookie', adminCookie)
    .set('Origin', 'https://erp.example.test')
    .send({ title: '超级管理员修订名称' })
    .expect(200);
  assert.equal(adminRename.body.title, '超级管理员修订名称');
  assert.equal(pool.resources.get('archives').get(original.id).url, original.url);
});

test('media archive updates preserve uploader and reject invalid metadata', async () => {
  const { app, pool } = await createResourceTestApp();
  const cookie = await login(app);
  pool.resources.set('archives', new Map([[
    'media-existing',
    {
      id: 'media-existing',
      title: '调试记录',
      category: 'Media',
      projectId: 'p-1',
      projectName: 'Project',
      fileType: 'MP4',
      size: '8.0 MB',
      uploadDate: '2026-07-26T04:00:00.000Z',
      uploader: 'alice',
      url: '/api/uploads/12345678-1234-4123-8123-123456789abc.mp4',
      mediaPhase: '安装调试',
      capturedAt: '2026-07-25',
      mediaType: 'video',
      description: '',
      mediaAlbumId: 'album-existing',
      mediaAlbumTitle: '调试记录',
      workflowNodeId: undefined
    }
  ]]));

  const existing = pool.resources.get('archives').get('media-existing');
  const updated = await request(app)
    .put('/archives/media-existing')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({ ...existing, uploader: 'forged-user', title: '设备联调' })
    .expect(200);

  assert.equal(updated.body.uploader, 'alice');
  assert.equal(updated.body.title, '设备联调');

  await request(app)
    .put('/archives/media-existing')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send({ ...existing, capturedAt: 'not-a-date' })
    .expect(400);
});

test('media archives can be validated and saved in one batch request', async () => {
  const { app, pool } = await createResourceTestApp();
  const cookie = await login(app);
  const baseRecord = {
    title: '安装现场',
    category: 'Media',
    projectId: 'p-1',
    projectName: 'Forged project name',
    fileType: 'JPG',
    size: '1.0 MB',
    uploadDate: '2026-07-26T04:00:00.000Z',
    uploader: 'forged-user',
    mediaPhase: '进场施工',
    capturedAt: '2026-07-26',
    mediaType: 'image',
    description: '设备定位完成',
    mediaAlbumId: 'album-batch',
    mediaAlbumTitle: '设备定位现场',
    workflowNodeId: 'node-1'
  };

  const response = await request(app)
    .post('/archives/batch')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send([
      {
        ...baseRecord,
        id: 'media-batch-1',
        url: '/api/uploads/12345678-1234-4123-8123-123456789abc.jpg'
      },
      {
        ...baseRecord,
        id: 'media-batch-2',
        title: '安装现场第二张',
        url: '/api/uploads/22345678-1234-4123-8123-123456789abc.jpg'
      }
    ])
    .expect(201);

  assert.equal(response.body.length, 2);
  assert.equal(response.body.every(record => record.uploader === 'alice'), true);
  assert.equal(pool.resources.get('archives').size, 2);
});

test('an invalid archive prevents the entire batch from being saved', async () => {
  const { app, pool } = await createResourceTestApp();
  const cookie = await login(app);

  await request(app)
    .post('/archives/batch')
    .set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test')
    .send([
      {
        id: 'valid-looking',
        title: '安装现场',
        category: 'Media',
        projectId: 'p-1',
        fileType: 'JPG',
        size: '1.0 MB',
        uploadDate: '2026-07-26T04:00:00.000Z',
        url: '/api/uploads/12345678-1234-4123-8123-123456789abc.jpg',
        mediaPhase: '进场施工',
        capturedAt: '2026-07-26',
        mediaType: 'image',
        mediaAlbumId: 'album-batch',
        mediaAlbumTitle: '设备定位现场'
      },
      {
        id: 'invalid',
        category: 'Media',
        projectId: 'missing'
      }
    ])
    .expect(400);

  assert.equal(pool.resources.get('archives')?.size || 0, 0);
});

test('concurrent editors of one production record cannot overwrite the winning revision', async () => {
  const { app } = await createResourceTestApp();
  const cookie = await loginSalesManager(app);
  const draft = { id: 'p-sales', projectId: 'p-sales', items: [] };
  await request(app).post('/production').set('Cookie', cookie).set('Origin', 'https://erp.example.test')
    .send(draft).expect(201);
  const save = (name, revision) => request(app).put('/production/p-sales').set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test').send({ ...draft, revision, items: [{ id: '1', name }] });
  const results = await Promise.all([save('工作台', 0), save('蒸柜', 0)]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  const winner = results.find(result => result.status === 200).body;
  assert.equal(winner.revision, 1);
  const read = await request(app).get('/production').set('Cookie', cookie).expect(200);
  assert.deepEqual(read.body.find(record => record.id === draft.id).items, winner.items);
  assert.equal((await save('补录设备', 1).expect(200)).body.revision, 2);
});

test('project and payment saves reject revisions that were already replaced', async () => {
  const { app, pool } = await createResourceTestApp();
  const cookie = await login(app);
  const origin = 'https://erp.example.test';
  const write = (resource, id, record) => request(app).put('/' + resource + '/' + id)
    .set('Cookie', cookie).set('Origin', origin).send(record);

  const project = pool.resources.get('projects').get('p-1');
  await write('projects', project.id, { ...project, name: '新的工程名称' }).expect(200);
  await write('projects', project.id, { ...project, name: '旧版本写入' }).expect(409);
  assert.equal(pool.resources.get('projects').get(project.id).name, '新的工程名称');

  const { body: payment } = await request(app).post('/payments').set('Cookie', cookie).set('Origin', origin)
    .send({ id: 'payment-local', projectId: project.id, projectName: '新的工程名称', receivedAmount: 100 }).expect(201);
  assert.equal(payment.canEdit, true);
  await write('payments', payment.id, { ...payment, receivedAmount: 'invalid' }).expect(400);
  await write('payments', payment.id, { ...payment, receivedAmount: 200 }).expect(200);
  await write('payments', payment.id, { ...payment, receivedAmount: 300 }).expect(409);
  assert.equal(pool.resources.get('payments').get(payment.id).receivedAmount, 200);
});

test('production accepts larger lists without raising the limit on other endpoints', async () => {
  const { app } = await createResourceTestApp();
  const cookie = await loginSalesManager(app);
  const origin = 'https://erp.example.test';
  const notes = 'x'.repeat(2 * 1024 * 1024 + 10);
  const production = { projectId: 'p-sales', items: [], notes };
  const post = path => request(app).post(path).set('Cookie', cookie).set('Origin', origin);
  // 无会话时服务器在读取正文前就返回 401。避免客户端仍在写入大正文时
  // 触发 ECONNRESET，直接断言仅发出请求头就能得到拒绝响应。
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const req=httpRequest({host:'127.0.0.1',port:server.address().port,method:'POST',path:'/production',
      headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(JSON.stringify(production))},
      signal:AbortSignal.timeout(3000),agent:false});
    try {
      const response=once(req,'response');
      req.flushHeaders();
      const [res]=await response;
      res.resume();
      assert.equal(res.statusCode,401);
    } finally {req.destroy();}
  } finally {server.close();}
  await post('/production').send(production).expect(201);
  await post('/payments').send({ id: 'too-large', notes }).expect(413);
});

test('workflow registration saves the archive and node together and retries with the same id', async () => {
  const { app, pool } = await createResourceTestApp();
  const cookie = await login(app);
  const value = {
    projectId: 'p-1',
    nodeId: 'node-1',
    attachment: {
      id: 'local-file', name: '报价.v2.pdf', type: 'application/pdf', size: '1 KB',
      category: 'Contract', url: '/api/uploads/1769674116177-400514667.pdf'
    }
  };
  const submit = data => request(app).post('/archives/workflow').set('Cookie', cookie)
    .set('Origin', 'https://erp.example.test').send(data);
  await submit({ ...value, nodeId: 'missing' }).expect(404);
  assert.equal(pool.resources.get('archives')?.has(value.attachment.id) ?? false, false);
  const { body: saved } = await submit(value).expect(201);
  assert.equal(saved.archive.title, '报价.v2');
  assert.equal(saved.project.revision, 1);
  assert.equal(saved.project.nodes[0].attachments.length, 1);
  const { body: retried } = await submit(value).expect(201);
  assert.deepEqual(retried, saved);
});

test('a protected historical project is recycled only after its assigned administrator signs', async () => {
  const { app, pool } = await createResourceTestApp();
  const applicant = await loginSalesManager(app);
  const adminCookie = await loginAdmin(app);
  const origin = 'https://erp.example.test';
  await request(app).delete('/projects/p-sales').set('Cookie', applicant).set('Origin', origin).expect(403);
  const { body: pending } = await request(app).post('/approvals').set('Cookie', applicant).set('Origin', origin)
    .send({ id: 'approval-delete', title: '删除旧工程', status: 'Pending', type: 'Deletion', relatedType: 'projects',
      relatedId: 'p-sales', currentContent: '旧工程已归档', currentAttachments: [], approverIds: [] }).expect(201);
  assert.deepEqual(pending.approverIds, ['u-1']);
  const decision = { ...pending, status: 'Approved', versions: [{ ...pending.versions[0], outcomes: [{
    approverId: 'u-1', approverName: 'admin', date: new Date().toISOString(), comment: '同意', status: 'Approved'
  }] }] };
  const result = await request(app).put('/approvals/approval-delete').set('Cookie', adminCookie).set('Origin', origin)
    .send(decision).expect(200);
  assert.equal(result.body.actionExecutionStatus, 'Completed');
  assert.equal(result.body.revision, 1);
  assert.equal(pool.resources.get('projects').has('p-sales'), false);
  assert.equal([...pool.resources.get('recycle_bin').values()][0].originalId, 'p-sales');
});

test('删除申请发起后若工程已修改，签署不能删除变更后的工程', async () => {
  const { app, pool } = await createResourceTestApp();
  const applicant = await loginSalesManager(app);
  const adminCookie = await loginAdmin(app);
  const origin = 'https://erp.example.test';
  await request(app).delete('/projects/p-sales').set('Cookie', applicant).set('Origin', origin).expect(403);
  const { body: pending } = await request(app).post('/approvals').set('Cookie', applicant).set('Origin', origin)
    .send({ id: 'approval-delete', title: '删除旧工程', status: 'Pending', type: 'Deletion', relatedType: 'projects',
      relatedId: 'p-sales', currentContent: '旧工程已归档', currentAttachments: [], approverIds: [] }).expect(201);
  assert.deepEqual(pending.approverIds, ['u-1']);
  const decision = { ...pending, status: 'Approved', versions: [{ ...pending.versions[0], outcomes: [{
    approverId: 'u-1', approverName: 'admin', date: new Date().toISOString(), comment: '同意', status: 'Approved'
  }] }] };
  const project = pool.resources.get('projects').get('p-sales');
  project.name = '更新后的工程';
  await request(app).put('/approvals/approval-delete').set('Cookie',adminCookie).set('Origin',origin)
    .send(decision).expect(409);
  assert.equal(pool.resources.get('projects').get('p-sales').name, '更新后的工程');
});

test('回款流水保留期初和原凭证，冲销可追溯，拒绝重复记账、越权和直接改余额',async()=>{
  const {app,pool}=await createResourceTestApp();
  const admin=await loginAdmin(app), member=await login(app);
  const url='/payments/pay-hidden/receipts';
  const post=(cookie,input)=>request(app).post(url).set('Cookie',cookie).set('Origin','https://erp.example.test').send(input);
  const row=pool.resources.get('payments').get('pay-hidden');
  row.receivedAmount=100.05;
  const payload={kind:'receipt',id:'entry-0001',date:'2025-01-01',revision:0,amount:'19.95',reference:'银行单-1'};
  await post(member,payload).expect(403);
  const {body:saved}=await post(admin,payload).expect(200);
  assert.equal(saved.receivedAmount,120);
  assert.equal(saved.openingCents,10005);
  assert.equal(saved.receiptLedger[0].actorId,'u-1');
  const retry=await post(admin,payload).expect(200);
  assert.equal(retry.body.receiptLedger.length,1);
  await post(admin,{...payload,revision:1,id:'entry-0002'}).expect(409);
  await post(admin,{...payload,reference:'new',id:'entry-0003'}).expect(409);
  const update=data=>request(app).put('/payments/pay-hidden').set('Cookie',admin).set('Origin','https://erp.example.test').send(data);
  await update({...saved,receivedAmount:119}).expect(409);
  const changed=await update({...saved,receiptLedger:[],paymentTerms:'已核对'}).expect(200);
  assert.deepEqual(changed.body.receiptLedger,saved.receiptLedger);
  const rollback={kind:'reversal',id:'reverse-01',date:'2025-01-02',revision:2,reverses:payload.id};
  await post(admin,rollback).expect(400);
  const result=await post(admin,{...rollback,note:'凭证录错'}).expect(200);
  assert.equal(result.body.receivedAmount,100.05);
  assert.equal(result.body.receiptLedger.length,2);
  await post(admin,{...rollback,id:'reverse-02',revision:3,note:'重复'}).expect(409);
});

test('催办仅限申请人，锁定当前环节，签署后不能继续催办',async()=>{
  const {app,pool}=await createResourceTestApp();
  const owner=await login(app),admin=await loginAdmin(app);
  const target={id:'a-follow',applicantId:'u-2',title:'交付',status:'Pending',strategy:'SEQUENTIAL',
    approverIds:['u-1','u-3'],versions:[{version:1,outcomes:[]}]};
  pool.resources.set('approvals',new Map([[target.id,target]]));
  const post=(cookie,revision)=>request(app).post('/approvals/a-follow/remind').set('Cookie',cookie)
    .set('Origin','https://erp.example.test').send({revision});
  await post(admin,0).expect(403);
  const result=await post(owner,0).expect(200);
  assert.deepEqual(result.body.lastReminder.reviewers,['u-1']);
  await post(owner,0).expect(409);
  await post(owner,1).expect(429);
  pool.resources.get('approvals').get(target.id).status='Approved';
  await post(owner,1).expect(409);
});

test('不在私聊成员中无法按频道分页，摘要与搜索也不包含该会话',async()=>{
  const {app,pool}=await createResourceTestApp();
  pool.resources.set('channels',new Map([['hidden',{type:'Private',id:'hidden',participants:['u-1','u-3']}]]));
  const cookie=await login(app);
  const get=query=>request(app).get('/messages').query(query).set('Cookie',cookie);
  await get({sync:'page',channelId:'hidden'}).expect(403);
  assert.deepEqual((await get({sync:'summary'}).expect(200)).body.channels,[]);
  assert.deepEqual((await get({sync:'search',q:'word'}).expect(200)).body,[]);
});

test('注销前逐项核对旧工程姓名、明确负责人、审批和群主',async()=>{
  const {app,pool}=await createResourceTestApp();
  const admin=await loginAdmin(app);
  const oldLogin=await login(app);
  const remove=()=>request(app).delete('/users/u-2').set('Cookie',admin).set('Origin','https://erp.example.test');
  assert.match((await remove().expect(409)).body.error,/1 个工程/);
  pool.resources.get('projects').get('p-1').managerId='u-3';
  pool.resources.set('channels',new Map([['g',{type:'Group',creatorId:'u-2'}]]));
  pool.resources.set('approvals',new Map([['a',{status:'Pending',approverIds:['u-2']}]]));
  assert.match((await remove().expect(409)).body.error,/0 个工程、1 项在审申请和 1 个群组/);
  assert.ok(pool.users.has('u-2'));
  pool.resources.get('approvals').get('a').status='Approved';
  pool.resources.get('channels').get('g').creatorId='u-3';
  await remove().expect(200);
  await request(app).get('/projects').set('Cookie',oldLogin).expect(401);
  assert.equal(pool.users.has('u-2'),false);
  assert.equal(pool.resources.get('recycle_bin').size,1);
});

test('发送方设备时间异常不影响消息顺序，同一条消息重试保留原服务端时间',async()=>{
  const {app,pool}=await createResourceTestApp();
  const cookie=await login(app);
  pool.resources.set('channels',new Map([['g',{type:'General',id:'g'}]]));
  const message={id:'same-message',channelId:'g',content:'检查',timestamp:'2099-01-01T00:00:00.000Z'};
  const send=()=>request(app).post('/messages').set('Cookie',cookie).set('Origin','https://erp.example.test').send(message);
  const saved=(await send().expect(201)).body;
  assert.ok(Date.parse(saved.timestamp)<=Date.now());
  assert.equal((await send().expect(200)).body.timestamp,saved.timestamp);
  assert.equal(pool.resources.get('messages').size,1);
});
