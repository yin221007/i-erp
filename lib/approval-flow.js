// 所有界面、签署授权和通知都以第 0 个（最新）版本为准。
export function pendingApprovalIds(approval) {
  if (approval?.status !== 'Pending' || !Array.isArray(approval.approverIds)) return [];
  const outcomes = approval.versions?.[0]?.outcomes;
  const signed = new Set(Array.isArray(outcomes) ? outcomes.map(o => o?.approverId) : []);
  const remaining = [...new Set(approval.approverIds)].filter(id => id && !signed.has(id));
  return approval.strategy === 'SEQUENTIAL' ? remaining.slice(0, 1) : remaining;
}

export function eligibleApprover(user) {
  return Boolean(user && (user.role === 'Admin' || user.isDefaultAdmin || user.permission === 'ReadWrite'));
}

export function validateReviewers(record, users) {
  if (record.status === 'Draft') return '';
  const ids = record.approverIds;
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length)
    return '请选择审批人，且不能重复';
  if (ids.includes(record.applicantId)) return '申请人不能审批自己的申请';
  if (ids.some(id => !eligibleApprover(users.find(u => u.id === id)))) return '审批人已离职或无审批权限，请重新选择';
  if (!['SEQUENTIAL','JOINT','PARALLEL','OR_SIGN'].includes(record.strategy)) return '请选择有效审批策略';
  return '';
}
