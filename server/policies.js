import { pendingApprovalIds } from '../lib/approval-flow.js';
const EXECUTIVE_DEPARTMENTS = new Set(['总经办', '财务部']);
const PROJECT_WRITE_DEPARTMENTS = new Set(['总经办', '销售部', '工程部']);
const PRODUCTION_WRITE_DEPARTMENTS = new Set(['总经办', '工程部', '生产部']);
const MONEY_WRITE_DEPARTMENTS = new Set(['总经办', '财务部', '销售部', '工程部']);

const OWNER_SCOPED_RESOURCES = new Set(['clients', 'equipment', 'docs']);

const RESOURCE_DEFINITIONS = Object.freeze({
  projects: Object.freeze({ read: 'scoped', write: 'scoped' }),
  clients: Object.freeze({ read: 'scoped', write: 'scoped' }),
  equipment: Object.freeze({ read: 'scoped', write: 'scoped' }),
  schedule: Object.freeze({ read: 'scoped', write: 'scoped' }),
  docs: Object.freeze({ read: 'scoped', write: 'scoped' }),
  archives: Object.freeze({ read: 'scoped', write: 'scoped' }),
  production: Object.freeze({ read: 'scoped', write: 'scoped' }),
  users: Object.freeze({ read: 'authenticated', write: 'admin' }),
  settings: Object.freeze({ read: 'authenticated', write: 'admin' }),
  payments: Object.freeze({ read: 'scoped', write: 'scoped' }),
  approvals: Object.freeze({ read: 'approval', write: 'approval' }),
  worklogs: Object.freeze({ read: 'scoped', write: 'owner_or_manager' }),
  messages: Object.freeze({ read: 'channel', write: 'channel' }),
  channels: Object.freeze({ read: 'channel', write: 'channel' }),
  email_configs: Object.freeze({ read: 'owner', write: 'owner' }),
  announcements: Object.freeze({ read: 'channel', write: 'channel' }),
  ai_messages: Object.freeze({ read: 'owner', write: 'owner' }),
  recycle_bin: Object.freeze({ read: 'admin', write: 'admin' })
});

export const RESOURCE_NAMES = Object.freeze(Object.keys(RESOURCE_DEFINITIONS));
const versionedResources = new Set(['projects', 'archives', 'payments', 'production', 'approvals']);

export const isVersionedResource = resource => versionedResources.has(resource);

function isAdministrator(user) {
  return user?.isDefaultAdmin === true || user?.role === 'Admin';
}

function isDefaultAdministrator(user) {
  return user?.isDefaultAdmin === true;
}

function isExecutive(user) {
  return EXECUTIVE_DEPARTMENTS.has(user?.department || '');
}

function isGlobalUser(user) {
  return isAdministrator(user) || isExecutive(user);
}

function hasReadWrite(user) {
  return user?.permission === 'ReadWrite';
}

function isDepartmentManager(user) {
  return user?.role === 'DeptManager';
}

function isOwnedRecord(resource, user, record) {
  if (!user || !record) return false;
  if (resource === 'email_configs') return record.id === user.id;
  return record.userId === user.id;
}

function contextUsers(context) {
  return Array.isArray(context?.users) ? context.users : [];
}

function contextProjects(context) {
  return Array.isArray(context?.projects) ? context.projects : [];
}

function contextChannels(context) {
  return Array.isArray(context?.channels) ? context.channels : [];
}

function sameDepartmentNicknames(user, context) {
  const names = new Set([user?.nickname].filter(Boolean));
  for (const item of contextUsers(context)) {
    if (item.department === user?.department && item.nickname) names.add(item.nickname);
  }
  return names;
}

function getContextUserById(id, context) {
  if (!id) return null;
  return contextUsers(context).find(item => item.id === id) || null;
}

function canSeeOwnerId(user, ownerId, context) {
  return ownerId === user.id || Boolean(isDepartmentManager(user) &&
    getContextUserById(ownerId, context)?.department === user.department);
}

function canSeeOwnerScopedRecord(user, record, context) {
  if (!user || !record) return false;
  if (isGlobalUser(user)) return true;
  const ownerId = record.creatorId || record.userId;
  if (ownerId) return canSeeOwnerId(user, ownerId, context);
  if (record.creatorName === user.nickname || record.uploader === user.nickname) return true;
  if (!isDepartmentManager(user)) return false;

  const names = sameDepartmentNicknames(user, context);
  return names.has(record.creatorName) || names.has(record.uploader);
}

function canWriteOwnerScopedRecord(user, record, context) {
  return hasReadWrite(user) && canSeeOwnerScopedRecord(user, record, context);
}

function canSeeClientRecord(user, record, context) {
  if (!user || !record) return false;
  if (isGlobalUser(user)) return true;
  if (['销售部'].includes(user.department || '')) return true;
  return canSeeOwnerScopedRecord(user, record, context);
}

function canWriteClientRecord(user, record, context) {
  return hasReadWrite(user) && canSeeClientRecord(user, record, context);
}

function getProjectByRecord(record, context) {
  if (!record) return null;
  const projects = contextProjects(context);
  // 显式 projectId 是工程关联的权威字段；一旦存在，禁止再用路由 ID
  // 或可伪造的工程名称兜底，否则更新生产记录时可能绕过目标工程权限。
  if (record.projectId) {
    return projects.find(project => project.id === record.projectId) || null;
  }
  if (record.id && record.items) {
    return projects.find(project => project.id === record.id) || null;
  }
  if (record.projectName) {
    const matches = projects.filter(project => project.name === record.projectName);
    return matches.length === 1 ? matches[0] : null;
  }
  return null;
}

function canSeeProject(user, project, context) {
  if (!user || !project) return false;
  if (isGlobalUser(user)) return true;
  if (Object.hasOwn(project, 'managerId')) {
    return Boolean(project.managerId && canSeeOwnerId(user, project.managerId, context));
  }
  if (project.manager === user.nickname) return true;
  return isDepartmentManager(user) && sameDepartmentNicknames(user, context).has(project.manager);
}

function canSeeProjectRecord(user, record, context) {
  if (!user || !record) return false;
  if (isGlobalUser(user)) return true;
  const project = getProjectByRecord(record, context);
  if (project) return canSeeProject(user, project, context);
  if (record.projectId || (record.projectName &&
      contextProjects(context).some(item => item.name === record.projectName))) return false;
  const ownerIds = [record.managerId, record.creatorId, record.userId, record.uploaderId].filter(Boolean);
  if (ownerIds.length) return ownerIds.some(id => canSeeOwnerId(user, id, context));
  if (record.manager === user.nickname || record.managerName === user.nickname) return true;
  if (record.uploader === user.nickname || record.assignee === user.nickname) return true;
  if (isDepartmentManager(user)) {
    const names = sameDepartmentNicknames(user, context);
    return names.has(record.manager) || names.has(record.managerName) || names.has(record.assignee) || names.has(record.uploader);
  }
  return false;
}

function channelParticipants(record) {
  return Array.isArray(record?.participants) ? record.participants : [];
}

const CHAT_RESOURCES = new Set(['channels', 'messages', 'announcements']);

function channelFor(resource, record, context) {
  return resource === 'channels' ? record :
    contextChannels(context).find(channel => channel.id === record?.channelId);
}

function canSeeChannel(user, channel, context) {
  if (!channel) return false;
  if (channel.type === 'General' || channelParticipants(channel).includes(user.id)) return true;
  return channel.type === 'Project' && (isAdministrator(user) ||
    Boolean(channel.projectId && canSeeProjectRecord(user, { projectId: channel.projectId }, context)));
}

function canWriteChat(resource, user, record, context) {
  const channel = channelFor(resource, record, context);
  if (!canSeeChannel(user, channel, context)) return false;
  const admin = isAdministrator(user);
  if (!admin && !hasReadWrite(user)) return false;
  if (resource === 'messages') return admin || record.userId === user.id;
  if (resource === 'announcements') return admin || channel.creatorId === user.id || channel.admins?.includes(user.id);
  if (context.action === 'create') {
    if (channel.type === 'Private') return channelParticipants(channel).length === 2 &&
      new Set(channel.participants).size === 2;
    return admin || channel.type === 'Group' || (channel.type === 'Project' &&
      canSeeProjectRecord(user, { projectId: channel.projectId }, context));
  }
  if (channel.type === 'Private') return false;
  return admin || channel.creatorId === user.id;
}

function canSeeApproval(user, approval) {
  if (approval?.status === 'Draft') return Boolean(user && approval.applicantId === user.id);
  if (!user || !approval) return false;
  if (isGlobalUser(user)) return true;
  if (approval.applicantId === user.id) return true;
  if (Array.isArray(approval.approverIds) && approval.approverIds.includes(user.id)) return true;
  return approvalVersions(approval).some(version =>
    Array.isArray(version?.outcomes) && version.outcomes.some(outcome => outcome?.approverId === user.id)
  );
}

function sameJson(left, right) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function approvalVersions(approval) {
  return Array.isArray(approval?.versions) ? approval.versions : [];
}

function latestApprovalOutcomes(approval) {
  const outcomes = approvalVersions(approval)[0]?.outcomes;
  return Array.isArray(outcomes) ? outcomes : [];
}

function isCleanApprovalSubmission(approval) {
  if (approval?.versions !== undefined && !Array.isArray(approval.versions)) return false;
  const versions = approvalVersions(approval);
  return versions.length <= 1 && (versions.length === 0 ||
    (Array.isArray(versions[0]?.outcomes) && versions[0].outcomes.length === 0));
}

function expectedApprovalStatus(approval, outcomes, latestStatus) {
  if (latestStatus === 'Rejected') return 'Rejected';
  if (latestStatus === 'Returned') return 'Returned';
  if (approval.strategy === 'OR_SIGN') return 'Approved';
  const approvedIds = new Set(
    outcomes
      .filter(outcome => outcome.status === 'Approved')
      .map(outcome => outcome.approverId)
  );
  const approverIds = Array.isArray(approval.approverIds) ? approval.approverIds : [];
  return approverIds.length > 0 && approverIds.every(id => approvedIds.has(id))
    ? 'Approved'
    : 'Pending';
}

function isApprovalCreateAllowed(user, record) {
  if (!hasReadWrite(user) && !isAdministrator(user)) return false;
  if (record?.applicantId !== user.id) return false;
  if (!['Draft', 'Pending'].includes(record?.status)) return false;
  if (!Array.isArray(record?.approverIds) || (record.status !== 'Draft' && record.approverIds.length === 0)) return false;
  return isCleanApprovalSubmission(record);
}

function isApprovalDeleteAllowed(user, record) {
  if (!hasReadWrite(user)) return false;
  if (record?.applicantId !== user.id) return false;
  return ['Draft', 'Returned'].includes(record?.status);
}

function canApplicantUpdateApproval(user, nextRecord, previousRecord) {
  if (!hasReadWrite(user) && !isAdministrator(user)) return false;
  if (previousRecord?.applicantId !== user.id || nextRecord?.applicantId !== user.id) return false;
  if (!['Draft', 'Returned'].includes(previousRecord.status)) return false;
  if (!['Draft', 'Pending'].includes(nextRecord.status)) return false;
  const immutableKeys = [
    'id', 'applicantId', 'applicantName', 'department',
    'createdAt', 'relatedId', 'relatedType',
    'actionExecutionStatus', 'actionExecutedAt', 'actionExecutionError'
  ];
  if (immutableKeys.some(key => !sameJson(previousRecord[key], nextRecord?.[key]))) return false;
  const previous = approvalVersions(previousRecord);
  const next = approvalVersions(nextRecord);
  if (nextRecord.status === 'Draft') return sameJson(next, previous);
  const [latest, ...history] = next;
  const nextVersion = Math.max(0, ...previous.map(version => Number(version?.version) || 0)) + 1;
  return sameJson(history, previous) && latest?.version === nextVersion &&
    Array.isArray(latest.outcomes) && !latest.outcomes.length &&
    sameJson(latest.content, nextRecord.currentContent) &&
    sameJson(latest.attachments, nextRecord.currentAttachments || []);
}

function canApproverAuditApproval(user, nextRecord, previousRecord) {
  if ((!hasReadWrite(user) && !isAdministrator(user)) || previousRecord?.status !== 'Pending') return false;
  if (!pendingApprovalIds(previousRecord).includes(user.id)) return false;

  const immutableKeys = [
    'id', 'title', 'type', 'applicantId', 'applicantName', 'department',
    'strategy', 'approverIds', 'approverNamesDisplay', 'currentContent',
    'currentAttachments', 'createdAt', 'relatedId', 'relatedType',
    'actionExecutionStatus', 'actionExecutedAt', 'actionExecutionError'
  ];
  if (immutableKeys.some(key => !sameJson(previousRecord[key], nextRecord?.[key]))) return false;

  const previousVersions = approvalVersions(previousRecord);
  const nextVersions = approvalVersions(nextRecord);
  if (previousVersions.length === 0 || previousVersions.length !== nextVersions.length) return false;
  for (let index = 1; index < previousVersions.length; index += 1) {
    if (!sameJson(previousVersions[index], nextVersions[index])) return false;
  }

  const previousLatest = previousVersions[0];
  const nextLatest = nextVersions[0];
  for (const key of ['version', 'content', 'attachments', 'submittedAt']) {
    if (!sameJson(previousLatest[key], nextLatest?.[key])) return false;
  }

  const previousOutcomes = Array.isArray(previousLatest.outcomes) ? previousLatest.outcomes : [];
  const nextOutcomes = Array.isArray(nextLatest?.outcomes) ? nextLatest.outcomes : [];
  if (nextOutcomes.length !== previousOutcomes.length + 1) return false;
  if (!sameJson(previousOutcomes, nextOutcomes.slice(0, previousOutcomes.length))) return false;

  const addedOutcome = nextOutcomes[nextOutcomes.length - 1];
  if (addedOutcome?.approverId !== user.id) return false;
  if (addedOutcome?.approverName !== user.nickname) return false;
  if (!['Approved', 'Rejected', 'Returned'].includes(addedOutcome?.status)) return false;
  if (typeof addedOutcome.comment !== 'string' || typeof addedOutcome.date !== 'string') return false;
  if (addedOutcome.status !== 'Approved' && !addedOutcome.comment.trim()) return false;
  if (latestApprovalOutcomes(previousRecord).some(outcome => outcome.approverId === user.id)) return false;

  return nextRecord.status === expectedApprovalStatus(previousRecord, nextOutcomes, addedOutcome.status);
}

function canUpdateApprovalRecord(user, nextRecord, previousRecord) {
  return canApplicantUpdateApproval(user, nextRecord, previousRecord) ||
    canApproverAuditApproval(user, nextRecord, previousRecord);
}

export function getResourceDefinition(resource) {
  return Object.hasOwn(RESOURCE_DEFINITIONS, resource) ? RESOURCE_DEFINITIONS[resource] : null;
}

export function getResourcePolicy(resource) {
  return getResourceDefinition(resource)?.read || null;
}

export function canWriteResource(resource, user, record, context = {}) {
  const definition = getResourceDefinition(resource);
  if (!definition || !user || resource === 'recycle_bin') return false;
  if (CHAT_RESOURCES.has(resource)) return canWriteChat(resource, user, record, context);
  if (resource === 'users') {
    if (!isDefaultAdministrator(user)) return false;
    if (context?.action === 'create') return record?.isDefaultAdmin !== true;
    if (context?.action === 'delete') {
      return record?.isDefaultAdmin !== true && record?.id !== user.id;
    }
    return true;
  }
  if (resource === 'approvals' && context.action === 'create') {
    return isApprovalCreateAllowed(user, record);
  }
  if (resource === 'approvals' && context.action === 'delete') {
    return record.status === 'Draft' && record.applicantId === user.id && (isAdministrator(user) || hasReadWrite(user));
  }
  if (isAdministrator(user)) return true;
  if (definition.write === 'admin') return false;
  if (definition.write === 'owner') return isOwnedRecord(resource, user, record);
  if (definition.write === 'readwrite') return hasReadWrite(user);

  if (resource === 'clients') {
    return canWriteClientRecord(user, record, context);
  }

  if (OWNER_SCOPED_RESOURCES.has(resource)) {
    return canWriteOwnerScopedRecord(user, record, context);
  }

  if (resource === 'projects') {
    if (!hasReadWrite(user)) return false;
    if (isExecutive(user)) return true;
    if (PROJECT_WRITE_DEPARTMENTS.has(user.department)) {
      return canSeeProject(user, record, context);
    }
    return false;
  }

  if (resource === 'payments') {
    if (!hasReadWrite(user) || !MONEY_WRITE_DEPARTMENTS.has(user.department)) return false;
    return canSeeProjectRecord(user, record, context);
  }

  if (resource === 'production') {
    if (!hasReadWrite(user)) return false;

    const project = getProjectByRecord(record, context);
    // 销售部 Manager 同时承担项目经理职责时，只允许维护本人负责的工程。
    // 这里必须依赖服务端查询到的真实工程，不信任请求体伪造的 manager 字段。
    if (project && (Object.hasOwn(project, 'managerId') ? project.managerId === user.id : project.manager === user.nickname)) return true;

    if (!PRODUCTION_WRITE_DEPARTMENTS.has(user.department)) return false;
    return isExecutive(user) || canSeeProjectRecord(user, record, context);
  }

  if (['archives', 'schedule'].includes(resource)) {
    if (!hasReadWrite(user)) return false;
    return canSeeProjectRecord(user, record, context);
  }

  if (resource === 'worklogs') {
    if (!hasReadWrite(user)) return false;
    return canSeeWorklog(user, record, context);
  }

  if (resource === 'approvals') {
    if (context?.action === 'delete') return isApprovalDeleteAllowed(user, record);
    return false;
  }



  return definition.write === 'authenticated' && hasReadWrite(user);
}

function canSeeWorklog(user, record, context) {
  if (record?.userId) return canSeeOwnerId(user, record.userId, context);
  return record?.userName === user.nickname ||
    (isDepartmentManager(user) && sameDepartmentNicknames(user, context).has(record?.userName));
}

export function canUpdateResource(resource, user, nextRecord, previousRecord, context = {}) {
  if (resource === 'approvals') {
    return canUpdateApprovalRecord(user, nextRecord, previousRecord);
  }
  if (!previousRecord) return false;
  // 交接时只允许改变群主，不能顺便改成员、关联工程或频道性质。
  if (resource === 'channels' && previousRecord.creatorId !== nextRecord.creatorId) {
    const owner = context.users?.find(u => u.id === nextRecord.creatorId);
    return previousRecord.type === 'Group' && previousRecord.creatorId === user?.id &&
      canWriteChat(resource,user,previousRecord,context) &&
      channelParticipants(previousRecord).includes(nextRecord.creatorId) &&
      (isAdministrator(owner) || hasReadWrite(owner)) &&
      sameJson({...previousRecord,creatorId:nextRecord.creatorId}, nextRecord);
  }
  if (resource === 'channels' && ['type', 'creatorId', 'projectId'].some(key =>
    !sameJson(previousRecord[key], nextRecord[key]))) return false;
  if (['messages', 'announcements'].includes(resource) && previousRecord.channelId !== nextRecord.channelId) return false;
  if (resource === 'users') {
    if (previousRecord.isDefaultAdmin !== nextRecord?.isDefaultAdmin) return false;
    if (previousRecord.isDefaultAdmin === true && nextRecord?.role !== 'Admin') return false;
  }
  if (OWNER_SCOPED_RESOURCES.has(resource)) {
    if (!sameJson(previousRecord.creatorId ?? null, nextRecord?.creatorId ?? null)) return false;
  }
  return canWriteResource(resource, user, previousRecord, { ...context, action: 'update' }) &&
    canWriteResource(resource, user, nextRecord, { ...context, action: 'update' });
}

export function filterReadableRecords(resource, user, records, context = {}) {
  const definition = getResourceDefinition(resource);
  if (!definition || !user) return [];
  if (CHAT_RESOURCES.has(resource)) {
    return records.filter(record => canSeeChannel(user, channelFor(resource, record, context), context));
  }
  if (resource === 'approvals') return records.filter(record => canSeeApproval(user, record));
  if (isAdministrator(user)) return records;
  if (definition.read === 'admin') return [];
  if (definition.read === 'owner') return records.filter(record => isOwnedRecord(resource, user, record));
  if (definition.read === 'authenticated') return records;
  if (resource === 'clients') return records.filter(record => canSeeClientRecord(user, record, context));
  if (OWNER_SCOPED_RESOURCES.has(resource)) return records.filter(record => canSeeOwnerScopedRecord(user, record, context));
  if (resource === 'projects') return records.filter(record => canSeeProject(user, record, context));
  if (['payments', 'production', 'archives', 'schedule'].includes(resource)) return records.filter(record => canSeeProjectRecord(user, record, context));
  if (resource === 'worklogs') return records.filter(record => canSeeWorklog(user, record, context));

  return records;
}

function sanitizePreferences(preferences) {
  if (!preferences || typeof preferences !== 'object') return preferences;
  const { webhooks: _webhooks, ...safePreferences } = preferences;
  return safePreferences;
}

export function sanitizeResourceRecord(resource, record) {
  if (!record || typeof record !== 'object') return record;

  if (resource === 'recycle_bin') {
    const fields = ['id', 'originalId', 'resourceType', 'name', 'deletedAt', 'deletedBy', 'deletedById'];
    return Object.fromEntries(fields.filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]]));
  }
  if (resource === 'users') {
    const { password: _password, authCode: _authCode, preferences, ...safeUser } = record;
    return {
      ...safeUser,
      ...(preferences ? { preferences: sanitizePreferences(preferences) } : {})
    };
  }

  if (resource === 'email_configs') {
    const { authCode: _authCode, ...safeConfig } = record;
    return safeConfig;
  }

  if (resource === 'ai_messages' && Array.isArray(record.attachments)) {
    return {
      ...record,
      attachments: record.attachments.map(({ base64Data: _base64Data, ...attachment }) => attachment)
    };
  }

  return record;
}
