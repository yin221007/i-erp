import type { Approval,User } from '../types';
export function pendingApprovalIds(a: Approval): string[];
export function eligibleApprover(user: User): boolean;
export function validateReviewers(a: Pick<Approval,'approverIds'|'status'|'strategy'|'applicantId'>, users: User[]): string;
