import {appendReceipt,toCents} from '../services/receipt-ledger.js';
import {queryChat} from '../services/chat-sync.js';
import {validateBatches} from '../../lib/production-records.js';
import { pendingApprovalIds, validateReviewers } from '../../lib/approval-flow.js';
import { createHash } from 'node:crypto';

// 仅存目标内容的摘要。审批发起后即使无 revision 的旧记录变化也要重新确认。
const targetStamp = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
import express from 'express';
import { newAttachmentUrls, validateNewAttachments } from './uploads.js';
import { requireAuth } from '../auth/middleware.js';
import {
  canUpdateResource,
  canWriteResource,
  filterReadableRecords,
  getResourceDefinition,
  isVersionedResource,
  sanitizeResourceRecord
} from '../policies.js';
import {
  hashPassword,
  isPasswordHash
} from '../auth/passwords.js';
import { revokeSessionsByUserId } from '../auth/sessions.js';
import { moveToRecycleBin, recycleInTransaction, withTransaction } from '../services/recycle-bin.js';
import { assignProjectIdentifiers } from '../services/project-identifiers.js';

const MAX_ARCHIVE_BATCH_SIZE = 30;
const INVALID_ARCHIVE_TITLE_CHARACTERS = /[\u0000-\u001f\u007f<>:"/\\|?*]/;

function parseJson(value, context) {
  if (value && typeof value === 'object') return structuredClone(value);
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`Invalid JSON data in ${context}`);
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateUserInput(input, { requirePassword }) {
  const nickname = typeof input.nickname === 'string' ? input.nickname.trim() : '';
  if (!nickname || nickname.length > 100) return 'Invalid username';

  if (requirePassword && (typeof input.password !== 'string' || input.password.length === 0)) {
    return 'Password is required';
  }
  if (typeof input.password === 'string' && input.password.length > 1024) {
    return 'Password is too long';
  }
  return null;
}

function normalizeArchiveTitle(value) {
  if (typeof value !== 'string') {
    return { error: 'Archive title must be a string' };
  }
  const title = value.trim();
  if (!title || title.length > 200) {
    return { error: 'Archive title must contain 1-200 characters' };
  }
  if (INVALID_ARCHIVE_TITLE_CHARACTERS.test(title) || /[. ]$/.test(title)) {
    return { error: 'Archive title contains invalid filename characters' };
  }
  return { title };
}

function canRenameArchive(user, archive) {
  if (user?.isDefaultAdmin === true) return true;
  if (archive?.uploaderId) return archive.uploaderId === user?.id;
  return archive?.uploader === user?.nickname;
}

const PROJECT_MEDIA_PHASES = new Set([
  '前期对接 & 设计',
  '生产准备',
  '进场施工',
  '安装调试',
  '验收交付',
  '结算收尾'
]);
const IMAGE_ARCHIVE_EXTENSIONS = new Set(['JPG', 'JPEG', 'PNG', 'GIF', 'WEBP']);
const VIDEO_ARCHIVE_EXTENSIONS = new Set(['MP4', 'MOV', 'WEBM']);

function isValidLocalDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day;
}

function protectedUploadExtension(value) {
  if (typeof value !== 'string') return '';
  const match = value.match(
    /^\/api\/uploads\/(?:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|\d{13}-\d{1,9})\.([a-z0-9]+)$/i
  );
  return match?.[1]?.toUpperCase() || '';
}

function normalizeAndValidateArchive(
  record,
  projects,
  previousRecord = null,
  existingArchives = []
) {
  if (record.category !== 'Media') {
    if (previousRecord?.category === 'Media') {
      return { error: 'Media archive category cannot be changed' };
    }
    if (['title', 'fileType', 'uploadDate', 'category', 'projectName', 'projectId', 'url']
      .some(key => record[key] != null && typeof record[key] !== 'string')) {
      return { error: '档案名称、类别、关联工程和文件信息必须为文本' };
    }
    return { record };
  }

  const project = projects.find(item => item.id === record.projectId);
  if (!project) return { error: 'Media archive project is invalid' };
  if (!PROJECT_MEDIA_PHASES.has(record.mediaPhase)) {
    return { error: 'Media archive phase is invalid' };
  }
  if (!isValidLocalDate(record.capturedAt)) {
    return { error: 'Media archive captured date is invalid' };
  }
  if (!['image', 'video'].includes(record.mediaType)) {
    return { error: 'Media archive type is invalid' };
  }
  const urlExtension = protectedUploadExtension(record.url);
  if (!urlExtension) {
    return { error: 'Media archive URL is invalid' };
  }

  const fileType = typeof record.fileType === 'string'
    ? record.fileType.trim().toUpperCase()
    : '';
  const expectedExtensions = record.mediaType === 'image'
    ? IMAGE_ARCHIVE_EXTENSIONS
    : VIDEO_ARCHIVE_EXTENSIONS;
  if (!expectedExtensions.has(fileType)) {
    return { error: 'Media archive file type does not match media type' };
  }
  if (urlExtension !== fileType) {
    return { error: 'Media archive URL extension does not match file type' };
  }

  const title = typeof record.title === 'string' ? record.title.trim() : '';
  if (!title || title.length > 200) {
    return { error: 'Media archive title is invalid' };
  }
  const description = typeof record.description === 'string'
    ? record.description.trim()
    : '';
  if (description.length > 2000) {
    return { error: 'Media archive description is too long' };
  }
  const mediaAlbumId = typeof record.mediaAlbumId === 'string'
    ? record.mediaAlbumId.trim()
    : '';
  if (!mediaAlbumId || mediaAlbumId.length > 100 || !/^[A-Za-z0-9._-]+$/.test(mediaAlbumId)) {
    return { error: 'Media archive folder id is invalid' };
  }
  const mediaAlbumTitle = typeof record.mediaAlbumTitle === 'string'
    ? record.mediaAlbumTitle.trim()
    : '';
  if (!mediaAlbumTitle || mediaAlbumTitle.length > 200) {
    return { error: 'Media archive folder title is invalid' };
  }

  let workflowNodeId;
  let workflowNodeTitle;
  if (record.workflowNodeId) {
    const node = Array.isArray(project.nodes)
      ? project.nodes.find(item => item.id === record.workflowNodeId)
      : null;
    if (!node || node.phase !== record.mediaPhase) {
      return { error: 'Media archive workflow node is invalid' };
    }
    workflowNodeId = node.id;
    workflowNodeTitle = node.title;
  }

  const existingFolderItem = existingArchives.find(item =>
    item.id !== record.id &&
    item.category === 'Media' &&
    item.mediaAlbumId === mediaAlbumId
  );
  if (existingFolderItem) {
    const folderFields = [
      ['projectId', project.id],
      ['mediaPhase', record.mediaPhase],
      ['capturedAt', record.capturedAt],
      ['mediaAlbumTitle', mediaAlbumTitle],
      ['workflowNodeId', workflowNodeId]
    ];
    if (folderFields.some(([key, value]) => (existingFolderItem[key] || undefined) !== value)) {
      return { error: 'Media archive folder metadata does not match existing folder' };
    }
  }

  return {
    record: {
      ...record,
      title,
      description,
      projectId: project.id,
      projectName: project.name,
      fileType,
      mediaAlbumId,
      mediaAlbumTitle,
      ...(workflowNodeId ? { workflowNodeId, workflowNodeTitle } : {
        workflowNodeId: undefined,
        workflowNodeTitle: undefined
      })
    }
  };
}

async function hasDuplicateUsername(pool, nickname, excludedId = '') {
  const normalized = nickname.trim().toLowerCase();
  const users = await readJsonTable(pool, 'users');
  return users.some(user =>
    user.id !== excludedId &&
    typeof user.nickname === 'string' &&
    user.nickname.trim().toLowerCase() === normalized
  );
}


// 在账号删除事务内复核，不能依赖管理员界面可能不完整的群组列表。
async function checkHandover(connection, {id,nickname}) {
  const projects = await readJsonTable(connection, 'projects');
  const approvals = await readJsonTable(connection, 'approvals');
  const groups = await readJsonTable(connection, 'channels');
  // 历史工程只有负责人姓名。已绑定 ID 的工程始终以 ID 为准。
  const owned=projects.filter(p=>Object.hasOwn(p,'managerId')?p.managerId===id:!!nickname && p.manager===nickname).length;
  const pending=approvals.filter(a=>a.status==='Pending' && (a.applicantId===id || a.approverIds?.includes(id))).length;
  const managed=groups.filter(c=>c.type==='Group' && c.creatorId===id).length;
  if (owned || pending || managed) {
    throw Object.assign(new Error(`注销前请先交接 ${owned} 个工程、${pending} 项在审申请和 ${managed} 个群组。`), {statusCode:409});
  }
}

function checkApprovalFiles(record, previous = {}) {
  const files = record.currentAttachments ?? [];
  // 旧版本已保存的附件保持兼容，新附件还须通过下方的归属校验。
  const old = new Set((previous.currentAttachments || []).map(f=>f?.url).filter(Boolean));
  if (!Array.isArray(files) || files.some(f => !old.has(f?.url) &&
    (typeof f?.url !== 'string' || !/^\/api\/uploads\/[^/?#]+$/.test(f.url)))) {
    throw Object.assign(new Error('审批附件未上传成功，请重新上传或移除'), {statusCode:400});
  }
}

async function readJsonTable(pool, resource) {
  const [rows] = await pool.query(
    `SELECT json_data FROM \`${resource}\` ORDER BY created_at ASC`
  );
  return rows.map((row, index) => parseJson(row.json_data, `${resource}/${index}`));
}

async function readJsonRecord(pool, resource, id) {
  const [rows] = await pool.query(
    `SELECT json_data FROM \`${resource}\` WHERE id = ? LIMIT 1`,
    [id]
  );
  return rows.length > 0 ? parseJson(rows[0].json_data, `${resource}/${id}`) : null;
}

async function updateVersionedRecord(connection, resource, record, expected) {
  const [result] = await connection.query(
    `UPDATE \`${resource}\` SET json_data = ? WHERE id = ?
     AND COALESCE(JSON_EXTRACT(json_data, '$.revision'), 0) = ?`,
    [JSON.stringify(record), record.id, expected]
  );
  if (!result.affectedRows) throw Object.assign(new Error('记录已更新，请刷新后再保存'), { statusCode: 409 });
}

function validatePayment(record) {
  if (typeof record.projectName !== 'string' || !record.projectName.trim()) return '请输入或选择工程名称';
  if (['projectId', 'managerName', 'clientContactName', 'paymentTerms', 'warrantyPeriod', 'finalPaymentDueDate']
    .some(key => record[key] != null && typeof record[key] !== 'string')) return '回款文本字段格式无效';
  if (record.finalPaymentDueDate && !isValidLocalDate(record.finalPaymentDueDate)) return '尾款截止日期无效';
  if (['contractAmount', 'variationAmount', 'submissionAmount', 'auditedAmount', 'receivedAmount', 'invoicedAmount']
    .some(key => record[key] !== undefined && !Number.isFinite(record[key]))) return '金额必须为有效数字';
  return '';
}

async function loadPolicyContext(pool, resource, record = null, { includeArchiveSiblings = false } = {}) {
  const context = {};
  if (['projects', 'clients', 'equipment', 'docs', 'payments', 'production', 'archives', 'schedule', 'channels', 'worklogs'].includes(resource)) {
    context.users = await readJsonTable(pool, 'users');
  }
  if (['projects', 'payments', 'production', 'archives', 'schedule', 'channels'].includes(resource)) {
    context.projects = resource === 'projects' ? [] : await readJsonTable(pool, 'projects');
  }
  if (includeArchiveSiblings) {
    context.archives = await readJsonTable(pool, 'archives');
  }
  if (['messages', 'announcements'].includes(resource)) {
    if (record?.channelId) {
      const [rows] = await pool.query(
        'SELECT json_data FROM channels WHERE id = ? LIMIT 1',
        [record.channelId]
      );
      context.channels = rows.map((row, index) => parseJson(row.json_data, `channels/${record.channelId || index}`));
    } else {
      context.channels = await readJsonTable(pool, 'channels');
    }
    if (context.channels.some(channel => channel.projectId)) {
      context.projects = await readJsonTable(pool, 'projects');
      context.users = await readJsonTable(pool, 'users');
    }
  }
  return context;
}

function bindProjectManager(record, previous, users) {
  const assigned = users.find(user => user.id === previous?.managerId);
  if (previous && Object.hasOwn(previous, 'managerId') &&
      (record.manager === previous.manager || (assigned && assigned.nickname === record.manager))) {
    return { ...record, managerId: previous.managerId, manager: assigned?.nickname || previous.manager };
  }
  const matches = users.filter(user => user.nickname === record.manager);
  return { ...record, managerId: matches.length === 1 ? matches[0].id : null };
}

const protectedDeletes = new Set(['projects', 'archives', 'clients', 'equipment', 'payments', 'worklogs', 'docs', 'schedule', 'production']);
const deletionAliases = new Map([['project','projects'], ['archive','archives'], ['client','clients'], ['payment','payments'], ['worklog','worklogs'], ['doc','docs']]);
function deletionResource(type) {
  const name = String(type || '').toLowerCase();
  return deletionAliases.get(name) || name;
}

function directDeleteAllowed(resource, user, record) {
  if (!protectedDeletes.has(resource) || user.isDefaultAdmin) return true;
  const age = Date.now() - Date.parse(record.createdAt || record.uploadDate || '');
  const owner = record.creatorId || (resource === 'projects' && record.managerId) ||
    (resource === 'archives' && record.uploaderId) || (['worklogs', 'schedule'].includes(resource) && record.userId);
  return owner === user.id && age >= 0 && age < 86400000;
}

function requireKnownResource(req, res, next) {
  const definition = getResourceDefinition(req.params.resource);
  if (!definition) return res.status(404).json({ error: 'Resource not found' });
  req.resourceDefinition = definition;
  next();
}

async function prepareRecord(resource, user, input, routeId) {
  const record = { ...input };
  if (resource === 'payments') {
    delete record.canEdit;
    delete record.receiptLedger;
    delete record.openingCents;
  }
  if (resource === 'approvals') delete record.lastReminder;

  if (resource === 'production') {
    record.id = routeId || record.id || record.projectId;
    for (const item of Array.isArray(record.items) ? record.items : []) {
      const batches = record.itemDetails?.[item?.id]?.shipmentBatches;
      if (batches !== undefined) {
        try { validateBatches(item, batches); }
        catch (error) { throw Object.assign(error,{statusCode:400}); }
      }
    }
  } else if (resource === 'email_configs') {
    record.id = user.id;
  } else {
    record.id = routeId || record.id;
  }

  if (protectedDeletes.has(resource) && !routeId) {
    record.creatorId = user.id;
    record.createdAt = new Date().toISOString();
  }
  if (resource === 'channels' && !routeId) record.creatorId = user.id;
  if (resource === 'ai_messages') record.userId = user.id;
  if (resource === 'messages') {
    record.userId = user.id;
    record.userName = user.nickname;
    record.userAvatar = user.avatar || '';
  }
  if (resource === 'announcements') {
    record.creatorId = user.id;
    record.creatorName = user.nickname;
  }
  if (['clients', 'equipment', 'docs'].includes(resource) && !routeId) {
    record.creatorId = user.id;
    record.creatorName = user.nickname;
  }
  if (resource === 'archives' && !routeId) {
    record.uploader = user.nickname;
    record.uploaderId = user.id;
  }
  if (resource === 'approvals' && !routeId) {
    record.applicantId = user.id;
    record.applicantName = user.nickname;
    record.department = user.department;
    delete record.actionExecutionStatus;
    delete record.actionExecutedAt;
    delete record.actionExecutionError;
  }

  if (
    resource === 'users' &&
    typeof record.password === 'string' &&
    !isPasswordHash(record.password)
  ) {
    record.password = await hashPassword(record.password);
  }

  return record;
}

function presentResource(resource, record, user, context) {
  const safe = sanitizeResourceRecord(resource, record);
  return resource === 'payments'
    ? { ...safe, canEdit: canUpdateResource(resource, user, record, record, context) }
    : safe;
}

export function createResourceRouter({ pool, onRecordSaved }) {
  const router = express.Router();

  router.post('/archives/batch', requireAuth, async (req, res, next) => {
    try {
      if (
        !Array.isArray(req.body) ||
        req.body.length === 0 ||
        req.body.length > MAX_ARCHIVE_BATCH_SIZE ||
        req.body.some(item => !isRecord(item))
      ) {
        return res.status(400).json({
          error: `Archive batch must contain 1-${MAX_ARCHIVE_BATCH_SIZE} records`
        });
      }

      const policyContext = await loadPolicyContext(pool, 'archives', null, { includeArchiveSiblings: true });
      const existingArchives = policyContext.archives || [];
      const existingIds = new Set(existingArchives.map(record => record.id));
      const requestIds = new Set();
      const records = [];

      for (const input of req.body) {
        let record = await prepareRecord('archives', req.authUser, input);
        if (!record.id) {
          return res.status(400).json({ error: 'Record id is required' });
        }
        if (existingIds.has(record.id) || requestIds.has(record.id)) {
          return res.status(409).json({ error: 'Record id already exists' });
        }
        requestIds.add(record.id);

        const validation = normalizeAndValidateArchive(
          record,
          policyContext.projects || [],
          null,
          [...existingArchives, ...records]
        );
        if (validation.error) {
          return res.status(400).json({ error: validation.error });
        }
        record = validation.record;
        if (!canWriteResource('archives', req.authUser, record, {
          ...policyContext,
          action: 'create'
        })) {
          return res.status(403).json({ error: 'Write access denied' });
        }
        records.push({ ...record, revision: 0 });
      }

      await withTransaction(pool, async connection => {
        for (const record of [...records].sort((left, right) => String(left.url || '').localeCompare(String(right.url || '')))) {
          await validateNewAttachments(connection, req.authUser, 'archives', record);
          await connection.query(
            `INSERT INTO \`archives\`
              (id, json_data, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)`,
            [record.id, JSON.stringify(record)]
          );
        }
      });

      if (onRecordSaved) {
        for (const record of records) {
          await onRecordSaved('archives', record, 'create', {
            actor: req.authUser,
            previousRecord: null
          });
        }
      }

      return res.status(201).json(
        records.map(record => sanitizeResourceRecord('archives', record))
      );
    } catch (error) {
      if (error?.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({ error: 'Record id already exists' });
      }
      return next(error);
    }
  });

  router.use('/:resource', requireKnownResource, requireAuth);

  // 锁定原记录后再验证权限和版本，重复点击或丢失响应不能重复入账。
  router.post('/payments/:id/receipts', async (req,res,next)=>{
    try {
      const result = await withTransaction(pool,async connection=>{
        const [rows]=await connection.query('SELECT json_data FROM `payments` WHERE id = ? FOR UPDATE',[req.params.id]);
        if (!rows.length) return null;
        const original=parseJson(rows[0].json_data,'payments');
        const context=await loadPolicyContext(connection,'payments',original);
        if(!canUpdateResource('payments',req.authUser,original,original,context))
          throw Object.assign(new Error('没有登记回款的权限'),{statusCode:403});
        const saved=appendReceipt(original,req.body,req.authUser);
        if(saved!==original) await updateVersionedRecord(connection,'payments',saved,original.revision??0);
        return presentResource('payments',saved,req.authUser,context);
      });
      return result?res.json(result):res.sendStatus(404);
    } catch(error){
      if(error.statusCode) return res.status(error.statusCode).json({error:error.message});
      next(error);
    }
  });

  // 申请人只能提醒当前环节。并发请求在行锁内合并，签署后进入新环节。
  router.post('/approvals/:id/remind', async (req,res,next)=>{
    try {
      const saved=await withTransaction(pool,async connection=>{
        const [rows]=await connection.query('SELECT json_data FROM `approvals` WHERE id = ? FOR UPDATE',[req.params.id]);
        if(!rows.length) return null;
        const item=parseJson(rows[0].json_data,'approvals');
        if(item.applicantId!==req.authUser.id || !(req.authUser.isDefaultAdmin || req.authUser.role==='Admin' || req.authUser.permission==='ReadWrite'))
          throw Object.assign(new Error('只有申请人可催办'),{statusCode:403});
        const reviewers=pendingApprovalIds(item);
        if(!reviewers.length || req.body?.revision!==(item.revision??0))
          throw Object.assign(new Error('审批进度已变化，请刷新后核对'),{statusCode:409});
        if(item.lastReminder && Date.now()-Date.parse(item.lastReminder.at)<86400000)
          throw Object.assign(new Error('本环节 24 小时内已催办'),{statusCode:429});
        const updated={...item,lastReminder:{at:new Date().toISOString(),reviewers},revision:(item.revision??0)+1};
        await updateVersionedRecord(connection,'approvals',updated,item.revision??0);
        return updated;
      });
      if(!saved) return res.sendStatus(404);
      if(onRecordSaved) await onRecordSaved('approvals',saved,'remind',{actor:req.authUser});
      return res.json(saved);
    } catch(error){
      if(error.statusCode) return res.status(error.statusCode).json({error:error.message});
      next(error);
    }
  });

  router.post('/archives/workflow', async (req, res, next) => {
    try {
      const { projectId, nodeId, attachment } = req.body || {};
      if (!isRecord(attachment) ||
          ![projectId, nodeId, attachment.id, attachment.name, attachment.type, attachment.size, attachment.category]
            .every(value => typeof value === 'string' && value.trim()) ||
          !protectedUploadExtension(attachment.url) || attachment.category === 'Media') {
        return res.status(400).json({ error: '流程附件资料不完整' });
      }
      const saved = await withTransaction(pool, async connection => {
        const [archiveRows] = await connection.query('SELECT json_data FROM `archives` WHERE id = ? FOR UPDATE', [attachment.id]);
        const [projectRows] = await connection.query('SELECT json_data FROM `projects` WHERE id = ? FOR UPDATE', [projectId]);
        const project = projectRows[0] && parseJson(projectRows[0].json_data, projectId);
        const node = Array.isArray(project?.nodes) && project.nodes.find(item => item?.id === nodeId);
        if (!node) throw Object.assign(new Error('工程或流程节点不存在'), { statusCode: 404 });
        const context = await loadPolicyContext(connection, 'projects');
        context.projects = [project];
        if (!canWriteResource('projects', req.authUser, project, { ...context, action: 'update' })) {
          throw Object.assign(new Error('没有修改该工程的权限'), { statusCode: 403 });
        }
        const files = Array.isArray(node.attachments) ? node.attachments : [];
        if (archiveRows.length) {
          const archive = parseJson(archiveRows[0].json_data, attachment.id);
          if (archive.projectId === projectId && archive.workflowNodeId === nodeId &&
              archive.url === attachment.url && files.some(file => file.id === archive.id && file.url === archive.url)) {
            return { project, archive };
          }
          throw Object.assign(new Error('档案编号已存在'), { statusCode: 409 });
        }
        if (files.some(file => file.id === attachment.id)) {
          throw Object.assign(new Error('流程附件编号已存在'), { statusCode: 409 });
        }
        const uploadDate = new Date().toISOString();
        const archive = await prepareRecord('archives', req.authUser, {
          id: attachment.id,
          projectId,
          projectName: project.name,
          workflowNodeId: nodeId,
          workflowNodeTitle: node.title,
          title: attachment.name.replace(/\.[^.]+$/, '') || attachment.name,
          url: attachment.url,
          category: attachment.category,
          fileType: protectedUploadExtension(attachment.url),
          size: attachment.size,
          uploadDate,
          revision: 0
        });
        await validateNewAttachments(connection, req.authUser, 'archives', archive);
        const expected = project.revision ?? 0;
        const updatedProject = {
          ...project,
          revision: expected + 1,
          nodes: project.nodes.map(item => item.id === nodeId
            ? { ...item, attachments: [...files, { ...attachment, uploadDate }] }
            : item)
        };
        await connection.query(
          'INSERT INTO `archives` (id, json_data, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)',
          [archive.id, JSON.stringify(archive)]
        );
        await updateVersionedRecord(connection, 'projects', updatedProject, expected);
        return { project: updatedProject, archive };
      });
      return res.status(201).json(saved);
    } catch (error) {
      if (error?.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: '档案编号已存在' });
      if (error?.statusCode) return res.status(error.statusCode).json({ error: error.message });
      return next(error);
    }
  });

  router.patch('/archives/:id/name', async (req, res, next) => {
    const { id } = req.params;
    try {
      if (!isRecord(req.body)) {
        return res.status(400).json({ error: 'Record body must be an object' });
      }
      const previousRecord = await readJsonRecord(pool, 'archives', id);
      if (!previousRecord) {
        return res.status(404).json({ error: 'Record not found' });
      }
      const context = await loadPolicyContext(pool, 'archives', previousRecord);
      if (!canRenameArchive(req.authUser, previousRecord) ||
          !canWriteResource('archives', req.authUser, previousRecord, context)) {
        return res.status(403).json({ error: 'Archive rename access denied' });
      }
      const normalized = normalizeArchiveTitle(req.body.title);
      if (normalized.error) {
        return res.status(400).json({ error: normalized.error });
      }

      const expected = previousRecord.revision ?? 0;
      if (req.body.revision !== undefined && req.body.revision !== expected) {
        return res.status(409).json({ error: '档案已更新，请刷新后再改名' });
      }
      const record = {
        ...previousRecord,
        title: normalized.title,
        revision: expected + 1,
        ...(!previousRecord.uploaderId && previousRecord.uploader === req.authUser.nickname
          ? { uploaderId: req.authUser.id }
          : {})
      };
      await updateVersionedRecord(pool, 'archives', record, expected);
      if (onRecordSaved) {
        await onRecordSaved('archives', record, 'update', {
          actor: req.authUser,
          previousRecord
        });
      }
      return res.json(sanitizeResourceRecord('archives', record));
    } catch (error) {
      if (error?.statusCode === 409) return res.status(409).json({ error: error.message });
      return next(error);
    }
  });

  router.get('/:resource', async (req, res, next) => {
    const { resource } = req.params;
    try {
      if (resource==='messages' && req.query.sync) {
        const scope = await loadPolicyContext(pool,resource);
        const allowed = filterReadableRecords('channels',req.authUser,scope.channels,scope);
        res.set('Cache-Control','private, no-store');
        try { return res.json(await queryChat(pool,req.authUser,allowed,req.query)); }
        catch (error) {
          if ([400,403].includes(error.statusCode)) return res.status(error.statusCode).json({error:error.message});
          throw error;
        }
      }
      const records = await readJsonTable(pool, resource);
      const policyContext = await loadPolicyContext(pool, resource);
      if (resource === 'projects') {
        const names = new Map(policyContext.users.map(user => [user.id, user.nickname]));
        for (const project of records) project.manager = names.get(project.managerId) || project.manager;
      }
      const visible = filterReadableRecords(resource, req.authUser, records, policyContext);
      res.json(visible.map(record => presentResource(resource, record, req.authUser, policyContext)));
    } catch (error) {
      next(error);
    }
  });

  router.post('/:resource', async (req, res, next) => {
    const { resource } = req.params;
    try {
      if (!isRecord(req.body)) {
        return res.status(400).json({ error: 'Record body must be an object' });
      }
      const input = { ...req.body };
      if (resource === 'users') {
        const validationError = validateUserInput(input, { requirePassword: true });
        if (validationError) return res.status(400).json({ error: validationError });
        input.nickname = input.nickname.trim();
        if (await hasDuplicateUsername(pool, input.nickname)) {
          return res.status(409).json({ error: 'Username already exists' });
        }
      }
      let record = await prepareRecord(resource, req.authUser, input);
      if (resource === 'channels' && record.type === 'Private' && Array.isArray(record.participants)) {
        // 并发互发私聊共用同一主键，兼容已有的随机会话 ID。
        const pair = [...record.participants].sort();
        if (pair.length !== 2 || !pair.includes(req.authUser.id) || pair.some(id=>typeof id !== 'string')) return res.sendStatus(400);
        const prior = (await readJsonTable(pool, 'channels')).find(c=>c.type==='Private' &&
          c.participants?.length===2 && pair.every(id=>c.participants.includes(id)));
        if (prior) return res.json(prior);
        record.id = 'dm-' + targetStamp(pair).slice(0,32);
      }
      const isProjectCreate = resource === 'projects';
      if (!isProjectCreate && !record.id) {
        return res.status(400).json({ error: 'Record id is required' });
      }
      const existing = !isProjectCreate && await readJsonRecord(pool, resource, record.id);
      if (existing) {
        if (resource === 'messages' && existing.userId === req.authUser.id &&
            existing.channelId === record.channelId && existing.content === record.content &&
            (existing.clientTimestamp ?? existing.timestamp) === record.timestamp && JSON.stringify(existing.attachments) === JSON.stringify(record.attachments)) {
          const context = await loadPolicyContext(pool, resource, record);
          if (canWriteResource(resource, req.authUser, record, {...context,action:'create'})) return res.json(existing);
        }
        return res.status(409).json({ error: 'Record id already exists' });
      }
      if(resource==='messages'){
        // 用服务器时间排序，保留客户端原时间以识别弱网重试。
        record.clientTimestamp=record.timestamp;
        record.timestamp=new Date().toISOString();
      }
      const policyContext = await loadPolicyContext(pool, resource, record, { includeArchiveSiblings: resource === 'archives' });
      if (resource === 'projects') record = bindProjectManager(record, null, policyContext.users);
      if (resource === 'archives') {
        const validation = normalizeAndValidateArchive(
          record,
          policyContext.projects || [],
          null,
          policyContext.archives || []
        );
        if (validation.error) return res.status(400).json({ error: validation.error });
        record = validation.record;
      }
      if (resource === 'approvals' && record.type === 'Deletion') {
        const target = deletionResource(record.relatedType);
        if (!protectedDeletes.has(target) || typeof record.relatedId !== 'string') return res.sendStatus(400);
        const original = await readJsonRecord(pool, target, record.relatedId);
        const scope = await loadPolicyContext(pool, target, original);
        if (!original || !filterReadableRecords(target, req.authUser, [original], scope).length) return res.sendStatus(403);
        const administrator = (await readJsonTable(pool, 'users')).find(user => user.isDefaultAdmin === true);
        if (!administrator) return res.status(409).json({ error: '未配置超级管理员' });
        record.deletionTargetStamp = targetStamp(original);
        record.approverIds = [administrator.id];
        record.approverNamesDisplay = administrator.nickname;
        record.strategy = 'OR_SIGN';
      }
      if (!canWriteResource(resource, req.authUser, record, { ...policyContext, action: 'create' })) {
        return res.status(403).json({ error: 'Write access denied' });
      }
      if (resource === 'approvals') {
        checkApprovalFiles(record);
        if (record.type !== 'Deletion' && record.status === 'Pending') {
          const issue = validateReviewers(record, await readJsonTable(pool, 'users'));
          if (issue) return res.status(400).json({error: issue});
        }
        record.createdAt ||= new Date().toISOString();
        record.versions = [{
          version: 1,
          content: record.currentContent || '',
          attachments: Array.isArray(record.currentAttachments) ? record.currentAttachments : [],
          submittedAt: record.createdAt,
          outcomes: []
        }];
      }
      if (resource === 'payments') {
        const error = validatePayment(record);
        if (error) return res.status(400).json({ error });
        toCents(record.receivedAmount??0);
      }

      if (isVersionedResource(resource)) record.revision = 0;
      if (isProjectCreate) {
        record = await withTransaction(pool, async connection => {
          await validateNewAttachments(connection, req.authUser, resource, record);
          const identifiedRecord = await assignProjectIdentifiers(connection, record);
          await connection.query(
            `INSERT INTO \`projects\`
              (id, json_data, updated_at)
            VALUES (?, ?, CURRENT_TIMESTAMP)`,
            [identifiedRecord.id, JSON.stringify(identifiedRecord)]
          );
          return identifiedRecord;
        });
      } else {
        const insert = async connection => {
          await validateNewAttachments(connection, req.authUser, resource, record);
          await connection.query(
          `INSERT INTO \`${resource}\`
            (id, json_data, updated_at)
          VALUES (?, ?, CURRENT_TIMESTAMP)`,
          [record.id, JSON.stringify(record)]
          );
        };
        if (newAttachmentUrls(resource, record).length) await withTransaction(pool, insert);
        else await insert(pool);
      }
      if (onRecordSaved) {
        await onRecordSaved(resource, record, 'create', {
          actor: req.authUser,
          previousRecord: null
        });
      }
      res.status(201).json(presentResource(resource, record, req.authUser, policyContext));
    } catch (error) {
      if ([400, 403, 409].includes(error?.statusCode)) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      if (error?.code === 'ER_DUP_ENTRY') {
        if (resource === 'channels' && req.body.type === 'Private' && Array.isArray(req.body.participants)) {
          const pair = [...req.body.participants].sort();
          const saved = await readJsonRecord(pool, resource, 'dm-' + targetStamp(pair).slice(0,32));
          if (saved?.type==='Private' && saved.participants?.includes(req.authUser.id) &&
            saved.participants.length===2 && pair.every(id=>saved.participants.includes(id))) return res.json(saved);
        }
        return res.status(409).json({ error: 'Record id already exists' });
      }
      next(error);
    }
  });

  router.put('/:resource/:id', async (req, res, next) => {
    const { resource, id } = req.params;
    try {
      if (!isRecord(req.body)) {
        return res.status(400).json({ error: 'Record body must be an object' });
      }
      const previousRecord = await readJsonRecord(pool, resource, id);
      if (!previousRecord) {
        return res.status(404).json({ error: 'Record not found' });
      }

      let input = req.body;
      if (resource === 'users') {
        // 用户列表会隐藏密码、webhook 等私密字段。编辑基本资料时必须以旧记录
        // 为基线合并，否则一次普通资料修改就会误删偏好、通知配置和已读状态。
        input = { ...previousRecord, ...input };
        if (typeof req.body?.password !== 'string' || req.body.password.length === 0) {
          input.password = previousRecord.password;
        }
        if (previousRecord.preferences || req.body?.preferences) {
          input.preferences = {
            ...(previousRecord.preferences || {}),
            ...(req.body?.preferences || {}),
            ...(previousRecord.preferences?.webhooks
              ? { webhooks: previousRecord.preferences.webhooks }
              : {})
          };
        }
        const validationError = validateUserInput(input, { requirePassword: false });
        if (validationError) return res.status(400).json({ error: validationError });
        input.nickname = input.nickname.trim();
        if (await hasDuplicateUsername(pool, input.nickname, id)) {
          return res.status(409).json({ error: 'Username already exists' });
        }
      }

      let record = await prepareRecord(resource, req.authUser, input, id);
      if(resource==='messages'){
        record.timestamp=previousRecord.timestamp;
        record.clientTimestamp=previousRecord.clientTimestamp;
      }
      if (resource === 'projects') {
        // 工程内部主键、正式编号和建档时间一经生成即保持不变，避免客户端
        // 修改后破坏档案、回款、生产等跨模块关联与审计语义。
        record = {
          ...record,
          id: previousRecord.id || id,
          code: previousRecord.code,
          internalContractNo: previousRecord.internalContractNo,
          createdAt: previousRecord.createdAt
        };
      }
      if (['clients', 'equipment', 'docs'].includes(resource)) {
        record = {
          ...record,
          creatorId: previousRecord.creatorId || record.creatorId || req.authUser.id,
          creatorName: previousRecord.creatorName || record.creatorName || req.authUser.nickname
        };
      }
      const policyContext = await loadPolicyContext(pool, resource, record, { includeArchiveSiblings: resource === 'archives' });
      if (resource === 'projects') record = bindProjectManager(record, previousRecord, policyContext.users);
      if (resource === 'archives') {
        record = {
          ...record,
          uploader: previousRecord.uploader || req.authUser.nickname,
          uploaderId: previousRecord.uploaderId || (
            previousRecord.uploader === req.authUser.nickname
              ? req.authUser.id
              : undefined
          ),
          createdAt: previousRecord.createdAt || record.createdAt
        };
        if (
          record.url !== previousRecord.url ||
          record.fileType !== previousRecord.fileType
        ) {
          return res.status(400).json({
            error: 'Archive file reference and extension cannot be changed'
          });
        }
        if (
          record.title !== previousRecord.title &&
          !canRenameArchive(req.authUser, previousRecord)
        ) {
          return res.status(403).json({ error: 'Archive rename access denied' });
        }
        const validation = normalizeAndValidateArchive(
          record,
          policyContext.projects || [],
          previousRecord,
          policyContext.archives || []
        );
        if (validation.error) return res.status(400).json({ error: validation.error });
        record = validation.record;
      }

      if (protectedDeletes.has(resource)) {
        record.createdAt = previousRecord.createdAt;
        if (resource === 'archives') record.uploadDate = previousRecord.uploadDate;
        record.creatorId = previousRecord.creatorId;
        if (['worklogs', 'schedule'].includes(resource)) record.userId = previousRecord.userId;
      }
      if (resource === 'approvals') {
        if (previousRecord.status !== 'Pending') checkApprovalFiles(record, previousRecord);
        record.deletionTargetStamp = previousRecord.deletionTargetStamp;
        if (record.type !== 'Deletion' && previousRecord.status !== 'Pending' && record.status === 'Pending') {
          const issue = validateReviewers(record, await readJsonTable(pool, 'users'));
          if (issue) return res.status(400).json({ error: issue });
        }
      }
      if (resource === 'approvals' && (previousRecord.type === 'Deletion' || record.type === 'Deletion')) {
        if (previousRecord.type !== record.type || previousRecord.relatedId !== record.relatedId ||
            previousRecord.relatedType !== record.relatedType || previousRecord.actionExecutionStatus ||
            !['Draft', 'Pending', 'Returned'].includes(previousRecord.status)) return res.sendStatus(403);
        if (!req.authUser.isDefaultAdmin && (record.status === 'Approved' ||
            JSON.stringify(record.approverIds) !== JSON.stringify(previousRecord.approverIds) ||
            record.actionExecutionStatus !== previousRecord.actionExecutionStatus)) return res.sendStatus(403);
      }
      if (!canUpdateResource(resource, req.authUser, record, previousRecord, policyContext)) {
        return res.status(403).json({ error: 'Write access denied' });
      }
      if (resource === 'payments') {
        const error = validatePayment(record);
        if (error) return res.status(400).json({ error });
        if (previousRecord.receiptLedger) {
          if (previousRecord.receivedAmount!==record.receivedAmount ||
              (previousRecord.projectId || '')!==(record.projectId || ''))
            return res.status(409).json({error:'已有回款流水，不能直接修改累计额或更换工程'});
          record.receiptLedger=previousRecord.receiptLedger;
          record.openingCents=previousRecord.openingCents;
        } else if (record.receivedAmount!==previousRecord.receivedAmount) {
          toCents(record.receivedAmount??0);
        }
      }
      if (isVersionedResource(resource)) {
        const expected = previousRecord.revision ?? 0;
        if ((record.revision ?? 0) !== expected) return res.status(409).json({ error: '记录已更新，请刷新后再保存' });
        record.revision = expected + 1;
        await withTransaction(pool, async connection => {
          await validateNewAttachments(connection, req.authUser, resource, record, previousRecord);
          if (resource === 'approvals' && record.type === 'Deletion' && record.status === 'Approved') {
            const target = deletionResource(previousRecord.relatedType);
            if (!protectedDeletes.has(target) || !req.authUser.isDefaultAdmin)
              throw Object.assign(new Error('删除审批需要超级管理员确认'), { statusCode: 403 });
            const removed = await recycleInTransaction(connection, {
              resource: target, id: previousRecord.relatedId, user: req.authUser,
              authorize: locked => {
                if (targetStamp(locked) !== previousRecord.deletionTargetStamp)
                  throw Object.assign(new Error('删除目标有变化或缺少快照，请重新发起申请'), {statusCode:409});
              }
            });
            if (!removed) throw Object.assign(new Error('删除目标已不存在'), {statusCode:409});
            record.actionExecutionStatus = 'Completed';
            record.actionExecutedAt = new Date().toISOString();
          }
          await updateVersionedRecord(connection, resource, record, expected);
        });
      } else {
        const update = async connection => {
          await validateNewAttachments(connection, req.authUser, resource, record, previousRecord);
          const [result] = await connection.query(
            `UPDATE \`${resource}\` SET json_data = ? WHERE id = ?`,
            [JSON.stringify(record), id]
          );
          if (!result.affectedRows) throw Object.assign(new Error('Record not found'), { statusCode: 404 });
        };
        if (newAttachmentUrls(resource, record, previousRecord).length) await withTransaction(pool, update);
        else await update(pool);
      }
      if (
        resource === 'users' &&
        typeof req.body?.password === 'string' &&
        req.body.password.length > 0
      ) {
        await revokeSessionsByUserId(pool, id);
      }
      if (onRecordSaved) {
        await onRecordSaved(resource, record, 'update', {
          actor: req.authUser,
          previousRecord
        });
      }
      res.json(presentResource(resource, record, req.authUser, policyContext));
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      next(error);
    }
  });

  router.delete('/:resource/:id', async (req, res, next) => {
    const { resource, id } = req.params;
    try {
      const [rows] = await pool.query(
        `SELECT json_data FROM \`${resource}\` WHERE id = ?`,
        [id]
      );
      if (rows.length === 0) return res.status(204).end();

      const record = parseJson(rows[0].json_data, `${resource}/${id}`);
      const policyContext = await loadPolicyContext(pool, resource, record);
      if (!canWriteResource(resource, req.authUser, record, { ...policyContext, action: 'delete' })) {
        return res.status(403).json({ error: 'Write access denied' });
      }

      await moveToRecycleBin(pool, {
        resource,
        id,
        user: req.authUser,
        authorize: async (locked, connection) => {
          const context = await loadPolicyContext(connection, resource, locked);
          if (!canWriteResource(resource, req.authUser, locked, { ...context, action: 'delete' }) ||
              !directDeleteAllowed(resource, req.authUser, locked)) {
            throw Object.assign(new Error('需要删除审批'), { statusCode: 403 });
          }
          if (resource === 'users') await checkHandover(connection, locked);
        }
      });
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  });

  router.use((error, _req, res, next) => {
    if (error.statusCode === 409) return res.status(409).json({ error: error.message });
    if (error.statusCode === 403) return res.status(403).json({ error: error.message });
    return next(error);
  });
  return router;
}
