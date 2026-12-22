import { randomUUID } from 'node:crypto';
import { hashPassword, isPasswordHash } from '../auth/passwords.js';
import { getResourceDefinition, isVersionedResource } from '../policies.js';

function parseJson(value, context) {
  if (value && typeof value === 'object') return structuredClone(value);
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`Invalid JSON data in ${context}`);
  }
}

function assertRecyclableResource(resource) {
  if (!getResourceDefinition(resource) || resource === 'recycle_bin') {
    const error = new Error('Resource cannot be recycled');
    error.statusCode = 400;
    throw error;
  }
}

export async function withTransaction(pool, operation) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await operation(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function moveToRecycleBin(pool, args) {
  return withTransaction(pool, connection => recycleInTransaction(connection, args));
}

export async function recycleInTransaction(connection, { resource, id, user, authorize }) {
  assertRecyclableResource(resource);
  const [rows] = await connection.query(
    `SELECT json_data FROM \`${resource}\` WHERE id = ? FOR UPDATE`,
    [id]
  );
  if (rows.length === 0) return null;

  const record = parseJson(rows[0].json_data, `${resource}/${id}`);
  if (authorize) await authorize(record, connection);
  if (resource === 'users') {
    await connection.query('UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND revoked_at IS NULL', [id]);
  }
  const attachmentLinks = [];
  if (resource === 'archives') {
    // 档案和工程节点的附件引用在同一事务内删除。
    const [projects] = await connection.query('SELECT id, json_data FROM projects ORDER BY id FOR UPDATE');
    const namedProjects = record.projectId ? [] : projects.filter(row =>
      record.projectName && parseJson(row.json_data, 'projects/' + row.id).name === record.projectName
    );
    const projectRow = projects.find(row => row.id === (record.projectId || record.projectName)) ||
      (namedProjects.length === 1 ? namedProjects[0] : null);
    if (projectRow) {
      const project = parseJson(projectRow.json_data, 'projects/' + projectRow.id);
      let changed = false;
      for (const node of Array.isArray(project.nodes) ? project.nodes : []) {
        if (!Array.isArray(node?.attachments)) continue;
        const remaining = node.attachments.filter((file, index) => {
          if (file?.id !== id && !(record.url && file?.url === record.url)) return true;
          attachmentLinks.push({ projectId: projectRow.id, nodeId: node.id, index, file });
          return false;
        });
        if (remaining.length !== node.attachments.length) {
          node.attachments = remaining;
          changed = true;
        }
      }
      if (changed) {
        project.revision = (project.revision ?? 0) + 1;
        await connection.query('UPDATE projects SET json_data = ? WHERE id = ?', [JSON.stringify(project), projectRow.id]);
      }
    }
  }
  const recycleRecord = {
    id: randomUUID(),
    originalId: id,
    resourceType: resource,
    name:
      record.name ||
      record.title ||
      record.nickname ||
      record.projectName ||
      '未知',
    deletedAt: new Date().toISOString(),
    deletedBy: user?.nickname || user?.id || 'System',
    deletedById: user?.id || null,
    ...(attachmentLinks.length ? { attachmentLinks } : {}),
    data: record
  };

  await connection.query(
    'INSERT INTO recycle_bin (id, json_data) VALUES (?, ?)',
    [recycleRecord.id, JSON.stringify(recycleRecord)]
  );
  await connection.query(
    `DELETE FROM \`${resource}\` WHERE id = ?`,
    [id]
  );
  return recycleRecord;
}

export async function restoreRecycleItem(pool, recycleId, actor, verifyUploads) {
  return withTransaction(pool, async connection => {
    const [rows] = await connection.query(
      'SELECT json_data FROM recycle_bin WHERE id = ? FOR UPDATE',
      [recycleId]
    );
    if (rows.length === 0) {
      const error = new Error('Recycle item not found');
      error.statusCode = 404;
      throw error;
    }

    const recycleRecord = parseJson(
      rows[0].json_data,
      `recycle_bin/${recycleId}`
    );
    const resource = recycleRecord.resourceType;
    const originalId = recycleRecord.originalId;
    assertRecyclableResource(resource);
    if (resource === 'users' && (!actor?.isDefaultAdmin || recycleRecord.data?.isDefaultAdmin)) {
      throw Object.assign(new Error('账号恢复需要超级管理员权限，不能恢复第二个默认管理员'), { statusCode: 403 });
    }
    if (resource === 'users') {
      const account = recycleRecord.data;
      if (!account || (account.id && account.id !== originalId) ||
          typeof account.nickname !== 'string' || !account.nickname.trim() ||
          typeof account.password !== 'string' || !account.password.length) {
        throw Object.assign(new Error('回收站账号资料不完整，请核对原始备份'), { statusCode: 409 });
      }
      // 早期快照可能保存旧格式口令。恢复时升级存储格式，原账号继续使用原口令。
      if (!isPasswordHash(account.password)) account.password = await hashPassword(account.password);
      await connection.query('UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND revoked_at IS NULL', [originalId]);
      const [matches] = await connection.query(
        "SELECT id FROM users WHERE LOWER(JSON_UNQUOTE(JSON_EXTRACT(json_data, '$.nickname'))) = LOWER(?) FOR UPDATE",
        [recycleRecord.data.nickname]
      );
      if (matches.length) throw Object.assign(new Error('用户名已存在'), { statusCode: 409 });
    }

    const [conflicts] = await connection.query(
      `SELECT id FROM \`${resource}\` WHERE id = ? FOR UPDATE`,
      [originalId]
    );
    if (conflicts.length > 0) {
      const error = new Error('A live record with the same ID already exists');
      error.statusCode = 409;
      throw error;
    }
    if (verifyUploads) await verifyUploads(resource, recycleRecord.data, recycleRecord.attachmentLinks);

    // 只补回当前仍存在的节点引用，保留删除之后用户添加的其他附件。
    if (resource === 'archives' && recycleRecord.attachmentLinks?.length) {
      const links = recycleRecord.attachmentLinks;
      for (const projectId of [...new Set(links.map(link => link.projectId))].sort()) {
        const [projects] = await connection.query('SELECT json_data FROM `projects` WHERE id = ? FOR UPDATE', [projectId]);
        if (!projects.length) continue;
        const project = parseJson(projects[0].json_data, 'projects/' + projectId);
        for (const link of links.filter(entry => entry.projectId === projectId)) {
          const node = project.nodes?.find(entry => entry.id === link.nodeId);
          if (!node) continue;
          node.attachments ||= [];
          if (!node.attachments.some(file => file.id === link.file.id)) {
            node.attachments.splice(link.index, 0, link.file);
          }
        }
        project.revision = (project.revision ?? 0) + 1;
        await connection.query('UPDATE projects SET json_data = ? WHERE id = ?', [JSON.stringify(project), projectId]);
      }
    }
    const restored = {
      ...recycleRecord.data,
      id: recycleRecord.data?.id || originalId,
      ...(isVersionedResource(resource) ? { revision: (recycleRecord.data?.revision ?? 0) + 1 } : {})
    };
    await connection.query(
      `INSERT INTO \`${resource}\` (id, json_data) VALUES (?, ?)`,
      [originalId, JSON.stringify(restored)]
    );
    await connection.query(
      'DELETE FROM recycle_bin WHERE id = ?',
      [recycleId]
    );
    return restored;
  });
}

export async function permanentlyDeleteRecycleItem(pool, recycleId) {
  return withTransaction(pool, async connection => {
    const [rows] = await connection.query(
      'SELECT json_data FROM recycle_bin WHERE id = ? FOR UPDATE',
      [recycleId]
    );
    if (rows.length === 0) return false;

    await connection.query(
      'DELETE FROM recycle_bin WHERE id = ?',
      [recycleId]
    );
    return true;
  });
}

export async function emptyRecycleBin(pool) {
  return withTransaction(pool, async connection => {
    const [result] = await connection.query('DELETE FROM recycle_bin');
    return result.affectedRows || 0;
  });
}
