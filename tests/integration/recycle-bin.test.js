import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyPassword } from '../../server/auth/passwords.js';
import {
  moveToRecycleBin,
  restoreRecycleItem,
  permanentlyDeleteRecycleItem
} from '../../server/services/recycle-bin.js';

class FakeRecyclePool {
  constructor() {
    this.tables = new Map([
      ['projects', new Map()],
      ['recycle_bin', new Map()]
    ]);
    this.snapshot = null;
    this.failRecycleInsert = false;
  }

  async getConnection() {
    return this;
  }

  async beginTransaction() {
    this.snapshot = structuredClone(this.tables);
  }

  async commit() {
    this.snapshot = null;
  }

  async rollback() {
    this.tables = this.snapshot;
    this.snapshot = null;
  }

  release() {}

  async query(sql, parameters = []) {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    if (normalized === 'SELECT id, json_data FROM projects ORDER BY id FOR UPDATE') {
      return [[...this.tables.get('projects')].map(([id, json_data]) => ({ id, json_data }))];
    }
    if (normalized === 'UPDATE projects SET json_data = ? WHERE id = ?') {
      this.tables.get('projects').set(parameters[1], JSON.parse(parameters[0]));
      return [{ affectedRows: 1 }];
    }
    if (normalized.startsWith('UPDATE auth_sessions SET revoked_at')) {
      this.revokedUserId = parameters[0];
      return [{ affectedRows: 1 }];
    }
    if (normalized.startsWith('SELECT id FROM users WHERE LOWER')) {
      const matches = [...this.tables.get('users').values()].filter(user => user.nickname === parameters[0]);
      return [matches.map(({ id }) => ({ id }))];
    }
    const selectJson = normalized.match(
      /^SELECT json_data FROM `?([a-z_]+)`? WHERE id = \? FOR UPDATE$/
    );
    if (selectJson) {
      const record = this.tables.get(selectJson[1])?.get(parameters[0]);
      return [record ? [{ json_data: JSON.stringify(record) }] : [], []];
    }

    const selectId = normalized.match(
      /^SELECT id FROM `([a-z_]+)` WHERE id = \? FOR UPDATE$/
    );
    if (selectId) {
      const exists = this.tables.get(selectId[1])?.has(parameters[0]);
      return [exists ? [{ id: parameters[0] }] : [], []];
    }

    if (normalized.startsWith('INSERT INTO recycle_bin')) {
      if (this.failRecycleInsert) throw new Error('simulated insert failure');
      const [id, json] = parameters;
      this.tables.get('recycle_bin').set(id, JSON.parse(json));
      return [{ affectedRows: 1 }, []];
    }

    const insertRecord = normalized.match(
      /^INSERT INTO `([a-z_]+)` \(id, json_data\) VALUES \(\?, \?\)$/
    );
    if (insertRecord) {
      const [id, json] = parameters;
      this.tables.get(insertRecord[1]).set(id, JSON.parse(json));
      return [{ affectedRows: 1 }, []];
    }

    const deleteRecord = normalized.match(
      /^DELETE FROM `?([a-z_]+)`? WHERE id = \?$/
    );
    if (deleteRecord) {
      const deleted = this.tables.get(deleteRecord[1]).delete(parameters[0]);
      return [{ affectedRows: deleted ? 1 : 0 }, []];
    }

    throw new Error(`Unexpected SQL in fake recycle pool: ${normalized}`);
  }
}

const user = { id: 'u-1', nickname: 'admin' };

test('delete creates one recycle item and removes the live record atomically', async () => {
  const pool = new FakeRecyclePool();
  pool.tables.get('projects').set('p-1', { id: 'p-1', name: 'Project One' });

  const result = await moveToRecycleBin(pool, {
    resource: 'projects',
    id: 'p-1',
    user
  });

  assert.equal(pool.tables.get('projects').has('p-1'), false);
  assert.equal(pool.tables.get('recycle_bin').size, 1);
  assert.equal(result.originalId, 'p-1');
});

test('failed recycle insert leaves the live record intact', async () => {
  const pool = new FakeRecyclePool();
  pool.tables.get('projects').set('p-1', { id: 'p-1', name: 'Project One' });
  pool.failRecycleInsert = true;

  await assert.rejects(
    () => moveToRecycleBin(pool, {
      resource: 'projects',
      id: 'p-1',
      user
    }),
    /simulated insert failure/
  );

  assert.equal(pool.tables.get('projects').has('p-1'), true);
  assert.equal(pool.tables.get('recycle_bin').size, 0);
});

test('restore recreates the live record and removes the recycle item', async () => {
  const pool = new FakeRecyclePool();
  pool.tables.get('recycle_bin').set('r-1', {
    id: 'r-1',
    originalId: 'p-1',
    resourceType: 'projects',
    data: { id: 'p-1', name: 'Project One' }
  });

  await restoreRecycleItem(pool, 'r-1');

  assert.deepEqual(pool.tables.get('projects').get('p-1'), {
    id: 'p-1',
    name: 'Project One',
    revision: 1
  });
  assert.equal(pool.tables.get('recycle_bin').has('r-1'), false);
});

test('restore conflict does not overwrite live data or remove recycle item', async () => {
  const pool = new FakeRecyclePool();
  pool.tables.get('projects').set('p-1', { id: 'p-1', name: 'Current' });
  pool.tables.get('recycle_bin').set('r-1', {
    id: 'r-1',
    originalId: 'p-1',
    resourceType: 'projects',
    data: { id: 'p-1', name: 'Old' }
  });

  await assert.rejects(() => restoreRecycleItem(pool, 'r-1'), error => {
    assert.equal(error.statusCode, 409);
    return true;
  });

  assert.equal(pool.tables.get('projects').get('p-1').name, 'Current');
  assert.equal(pool.tables.get('recycle_bin').has('r-1'), true);
});

test('permanent delete removes only the recycle item', async () => {
  const pool = new FakeRecyclePool();
  pool.tables.get('recycle_bin').set('r-1', {
    id: 'r-1',
    originalId: 'p-1',
    resourceType: 'projects',
    data: { id: 'p-1' }
  });

  await permanentlyDeleteRecycleItem(pool, 'r-1');

  assert.equal(pool.tables.get('recycle_bin').size, 0);
  assert.equal(pool.tables.get('projects').size, 0);
});

test('restoring an archive reconnects its node attachment and preserves later additions', async () => {
  const pool = new FakeRecyclePool();
  const file = { id: 'doc', url: '/api/uploads/test.pdf' };
  pool.tables.set('archives', new Map([[file.id, { ...file, projectId: 'p' }]]));
  pool.tables.get('projects').set('p', { id: 'p', nodes: [{ id: 'n', attachments: [file] }] });
  const recycled = await moveToRecycleBin(pool, { resource: 'archives', id: file.id, user });
  const attachments = () => pool.tables.get('projects').get('p').nodes[0].attachments;
  assert.deepEqual(attachments(), []);
  attachments().push({ id: 'later' });
  await restoreRecycleItem(pool, recycled.id, user);
  assert.deepEqual(attachments(), [file, { id: 'later' }]);
});

test('recycling an unlinked legacy archive leaves attachments in same-name projects intact', async () => {
  const pool = new FakeRecyclePool();
  const file = { id: 'doc', url: '/api/uploads/test.pdf' };
  pool.tables.set('archives', new Map([[file.id, { ...file, projectName: '同名工程' }]]));
  const projects = pool.tables.get('projects');
  for (const id of ['p-1', 'p-2']) {
    projects.set(id, { id, name: '同名工程', nodes: [{ id: 'n', attachments: [file] }] });
  }
  const recycled = await moveToRecycleBin(pool, { resource: 'archives', id: file.id, user });
  assert.equal(recycled.attachmentLinks, undefined);
  for (const project of projects.values()) assert.deepEqual(project.nodes[0].attachments, [file]);
});

test('restoring a legacy user retains the login password and revokes old sessions', async () => {
  const pool = new FakeRecyclePool();
  pool.tables.set('users', new Map());
  pool.tables.get('recycle_bin').set('r-user', {
    id: 'r-user', resourceType: 'users', originalId: 'employee',
    data: { id: 'employee', role: 'User', nickname: '老账号', password: 'fixture-old-password' }
  });
  await assert.rejects(restoreRecycleItem(pool, 'r-user', { role: 'Admin' }), { statusCode: 403 });
  await restoreRecycleItem(pool, 'r-user', { isDefaultAdmin: true });
  const account = pool.tables.get('users').get('employee');
  assert.equal(await verifyPassword('fixture-old-password', account.password), true);
  assert.equal(pool.revokedUserId, account.id);
});
