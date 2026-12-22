const PROJECT_SUFFIXES = [
  '厨房设备采购安装',
  '厨房设备',
  '设备采购安装',
  '采购安装',
  '厨房改造',
  '工程项目',
  '建设项目',
  '厨房',
  '工程',
  '项目'
];

export function normalizeProjectText(value = '') {
  return String(value)
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[（）()【】\[\]《》<>·,，.。:：;；、_\-—]/g, '');
}

function stripProjectSuffixes(value) {
  let result = value;
  let changed = true;

  while (changed) {
    changed = false;
    for (const suffix of PROJECT_SUFFIXES) {
      if (result.length > suffix.length + 2 && result.endsWith(suffix)) {
        result = result.slice(0, -suffix.length);
        changed = true;
        break;
      }
    }
  }

  return result;
}

function projectNameKeys(value) {
  const normalized = normalizeProjectText(value);
  const stripped = stripProjectSuffixes(normalized);
  const keys = new Set([normalized, stripped].filter(Boolean));

  for (const candidate of [...keys]) {
    for (let index = 2; index <= Math.min(4, candidate.length - 1); index += 1) {
      if (/[市区县]/.test(candidate[index])) {
        keys.add(`${candidate.slice(0, index)}${candidate.slice(index + 1)}`);
      }
    }
  }

  return keys;
}

function namesAreAliases(left, right) {
  const leftKeys = projectNameKeys(left);
  const rightKeys = projectNameKeys(right);
  return [...leftKeys].some(key => rightKeys.has(key));
}

export function resolvePaymentProject(payment, projects) {
  if (payment.projectId) {
    return projects.find(project => project.id === payment.projectId);
  }

  const normalizedPaymentName = normalizeProjectText(payment.projectName);
  if (!normalizedPaymentName) return undefined;
  const exactMatches = projects.filter(
    project => normalizeProjectText(project.name) === normalizedPaymentName
  );
  if (exactMatches.length === 1) return exactMatches[0];
  if (exactMatches.length > 1) return undefined;

  const aliasMatches = projects.filter(project =>
    namesAreAliases(project.name, payment.projectName)
  );
  return aliasMatches.length === 1 ? aliasMatches[0] : undefined;
}

export function isInvoiceArchive(archive) {
  return archive.category === 'Invoice' ||
    /发票|开票|票据|invoice/i.test(
      `${archive.title || ''} ${archive.projectName || ''} ${archive.fileType || ''}`
    );
}

function attachmentFileType(attachment) {
  const extension = String(attachment?.name || '').split('.').pop();
  if (extension && extension !== attachment?.name) return extension.toUpperCase();

  const mimeSubtype = String(attachment?.type || '').split('/').pop();
  return mimeSubtype ? mimeSubtype.toUpperCase() : 'FILE';
}

function projectAttachments(project) {
  if (!project) return [];

  return (Array.isArray(project.nodes) ? project.nodes : []).flatMap(node =>
    (Array.isArray(node?.attachments) ? node.attachments : [])
      .filter(attachment => attachment && typeof attachment === 'object')
      .map(attachment => ({
        id: attachment.id,
        title: String(attachment.name || '流程附件').replace(/\.[^.]+$/, ''),
        category: attachment.category || 'Other',
        projectId: project.id,
        projectName: project.name,
        fileType: attachmentFileType(attachment),
        size: attachment.size || '',
        uploadDate: attachment.uploadDate || '',
        createdAt: attachment.uploadDate || '',
        uploader: project.manager || '历史数据',
        url: attachment.url
      }))
  );
}

export function getPaymentArchives(payment, projects, archives) {
  const project = resolvePaymentProject(payment, projects);
  const stableProjectId = payment.projectId || project?.id;
  if (!stableProjectId) return [];

  const matchedArchives = archives.filter(archive => {
    if (archive.projectId) return archive.projectId === stableProjectId;
    if (archive.projectName === stableProjectId) return true;
    // 旧档案只保存工程名称时，也要唯一解析到同一个工程。
    return Boolean(project && resolvePaymentProject({ projectName: archive.projectName }, projects)?.id === stableProjectId);
  });

  // 正式档案优先。同一文件若有多个档案或流程引用，则只显示一次。
  const attachments = projectAttachments(project);
  const availableAttachments = new Map(attachments.filter(attachment => attachment.url).map(attachment => [attachment.id, attachment.url]));
  const formalArchives = matchedArchives.map(archive => {
    const fallback = availableAttachments.get(archive.id);
    return !archive.url && fallback ? { ...archive, url: fallback } : archive;
  });
  const seenIds = new Set();
  const seenUrls = new Set();
  return [...formalArchives, ...attachments].filter(archive => {
    if ((archive.id && seenIds.has(archive.id)) || (archive.url && seenUrls.has(archive.url))) return false;
    if (archive.id) seenIds.add(archive.id);
    if (archive.url) seenUrls.add(archive.url);
    return true;
  }).sort((left, right) => (
    (Date.parse(right.uploadDate || right.createdAt) || 0) - (Date.parse(left.uploadDate || left.createdAt) || 0)
  ));
}

export function getInvoiceArchives(payment, projects, archives) {
  return getPaymentArchives(payment, projects, archives).filter(isInvoiceArchive);
}
