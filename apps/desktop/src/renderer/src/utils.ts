import type { InProgressOperation, OperationKind } from '@gitdesk/git-core';

/** Height of one virtualized commit row (must match the SVG in CommitGraphRow). */
export const ROW_HEIGHT = 32;
/** Number of commits requested per page. */
export const LOG_PAGE_LIMIT = 500;

const OPERATION_LABELS: Record<OperationKind | InProgressOperation, string> = {
  stage: '暂存',
  unstage: '取消暂存',
  commit: '提交',
  checkout: '切换分支',
  'create-branch': '新建分支',
  'delete-branch': '删除分支',
  fetch: '获取',
  pull: '拉取',
  push: '推送',
  'resolve-conflict': '解决冲突',
  'continue-operation': '继续操作',
  'abort-operation': '中止操作',
  stash: 'Stash 操作',
  discard: '丢弃未暂存更改',
  merge: '合并（merge）',
  rebase: '变基（rebase）',
  'cherry-pick': '拣选（cherry-pick）',
  revert: '还原（revert）',
};

export function operationLabel(kind: OperationKind | InProgressOperation): string {
  return OPERATION_LABELS[kind];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatDateTime(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(
    d.getHours()
  )}:${pad2(d.getMinutes())}`;
}

function formatDateOnly(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** "刚刚 / N 分钟前 / N 小时前 / N 天前", falling back to YYYY-MM-DD after 30 days. */
export function formatRelativeMs(ms: number, now: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 30 * 86400) return `${Math.floor(diffSec / 86400)} 天前`;
  return formatDateOnly(ms);
}

export function formatRelativeTime(unixSeconds: number, now: number = Date.now()): string {
  return formatRelativeMs(unixSeconds * 1000, now);
}
