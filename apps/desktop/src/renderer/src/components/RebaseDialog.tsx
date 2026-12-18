import { useEffect, useMemo, useState } from 'react';
import type { RebaseStep } from '@gitdesk/git-core';
import {
  closeRebaseDialog,
  startRebaseFromPlan,
  useActiveTab,
} from '../stores/appStore';

type RebaseAction = RebaseStep['action'];

interface EditableStep {
  hash: string;
  action: RebaseAction;
  message: string;
}

const ACTION_LABELS: Record<RebaseAction, string> = {
  pick: '保留 (pick)',
  reword: '改写信息 (reword)',
  squash: '压缩合并 (squash)',
  fixup: '合并并丢弃信息 (fixup)',
  drop: '丢弃 (drop)',
};

const ACTIONS: RebaseAction[] = ['pick', 'reword', 'squash', 'fixup', 'drop'];

/**
 * Interactive rebase planner: choose a commit as the start of the replay,
 * reorder the commits in the range and set pick/reword/squash/fixup/drop.
 * The actual `git rebase -i` runs in the worker; conflicts are handled by the
 * existing banner + conflict resolver.
 */
export function RebaseDialog(): React.JSX.Element | null {
  const tab = useActiveTab();
  const plan = tab?.rebasePlan ?? null;
  const [steps, setSteps] = useState<EditableStep[]>([]);
  const [error, setError] = useState<string | null>(null);
  const planKey = plan ? `${plan.from}:${plan.head}` : '';

  useEffect(() => {
    if (!plan) {
      setSteps([]);
      setError(null);
      return;
    }
    setSteps(
      plan.commits.map((commit) => ({
        hash: commit.hash,
        action: 'pick',
        message: commit.message,
      }))
    );
    setError(null);
  }, [planKey]);

  const open = tab?.rebaseOpen ?? false;
  const busy = !!tab?.op;

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        closeRebaseDialog();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy]);

  const commitsByHash = useMemo(() => {
    const map = new Map<string, NonNullable<typeof plan>['commits'][number]>();
    if (plan) for (const commit of plan.commits) map.set(commit.hash, commit);
    return map;
  }, [plan]);

  if (!tab || !open) return null;

  const move = (index: number, delta: number): void => {
    setSteps((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const item = next[index];
      next[index] = next[target];
      next[target] = item;
      return next;
    });
    setError(null);
  };

  const updateAction = (index: number, action: RebaseAction): void => {
    setSteps((prev) =>
      prev.map((step, i) => (i === index ? { ...step, action } : step))
    );
    setError(null);
  };

  const updateMessage = (index: number, message: string): void => {
    setSteps((prev) =>
      prev.map((step, i) => (i === index ? { ...step, message } : step))
    );
    setError(null);
  };

  const validate = (): string | null => {
    const kept = steps.filter((step) => step.action !== 'drop');
    if (kept.length === 0) return '至少保留一个提交';
    if (kept[0].action === 'squash' || kept[0].action === 'fixup') {
      return '第一个提交不能使用 squash 或 fixup';
    }
    if (kept.some((step) => step.action === 'reword' && !step.message.trim())) {
      return 'reword 提交信息不能为空';
    }
    return null;
  };

  const submit = (): void => {
    if (!plan || busy) return;
    const message = validate();
    if (message) {
      setError(message);
      return;
    }
    const payload: RebaseStep[] = steps.map((step) => ({
      hash: step.hash,
      action: step.action,
      ...(step.action === 'reword' ? { message: step.message.trim() } : {}),
    }));
    startRebaseFromPlan(plan, payload);
  };

  return (
    <div
      className="rebase-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) closeRebaseDialog();
      }}
    >
      <div
        className="rebase-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rebase-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="rebase-header">
          <div>
            <h2 id="rebase-title">交互式变基</h2>
            <p className="rebase-subtitle">
              {plan
                ? `从 ${plan.from.slice(0, 8)} 开始，共 ${plan.commits.length} 个提交。可调整顺序并设置每个提交的动作。`
                : '正在读取可重放的提交范围。'}
            </p>
          </div>
          <button
            className="icon-btn"
            aria-label="关闭交互式变基"
            title="关闭"
            disabled={busy}
            onClick={closeRebaseDialog}
          >
            ×
          </button>
        </div>
        <div className="rebase-body">
          {tab.rebaseLoading && <div className="list-loading">正在读取提交范围…</div>}
          {!tab.rebaseLoading && tab.rebaseError && (
            <div className="diff-error">{tab.rebaseError}</div>
          )}
          {!tab.rebaseLoading && !tab.rebaseError && plan && (
            <ol className="rebase-list">
              {steps.map((step, index) => {
                const commit = commitsByHash.get(step.hash);
                const label = commit?.subject ?? step.hash.slice(0, 8);
                return (
                  <li
                    key={step.hash}
                    className={`rebase-row ${step.action === 'drop' ? 'dropped' : ''}`}
                  >
                    <div className="rebase-order">{index + 1}</div>
                    <div className="rebase-row-main">
                      <div className="rebase-row-head">
                        <code className="rebase-hash">{step.hash.slice(0, 8)}</code>
                        <span className="rebase-subject">{commit?.subject ?? ''}</span>
                        {commit && <span className="rebase-author">{commit.author}</span>}
                      </div>
                      <div className="rebase-row-controls">
                        <select
                          aria-label={`操作 ${label}`}
                          value={step.action}
                          disabled={busy}
                          onChange={(event) =>
                            updateAction(index, event.target.value as RebaseAction)
                          }
                        >
                          {ACTIONS.map((action) => (
                            <option key={action} value={action}>
                              {ACTION_LABELS[action]}
                            </option>
                          ))}
                        </select>
                        <button
                          className="btn small"
                          aria-label={`上移 ${label}`}
                          disabled={busy || index === 0}
                          onClick={() => move(index, -1)}
                        >
                          ↑
                        </button>
                        <button
                          className="btn small"
                          aria-label={`下移 ${label}`}
                          disabled={busy || index === steps.length - 1}
                          onClick={() => move(index, 1)}
                        >
                          ↓
                        </button>
                      </div>
                      {step.action === 'reword' && (
                        <textarea
                          className="rebase-message"
                          aria-label={`新提交信息 ${label}`}
                          rows={3}
                          value={step.message}
                          disabled={busy}
                          onChange={(event) => updateMessage(index, event.target.value)}
                        />
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          {error && (
            <div className="diff-error rebase-error" role="alert">
              {error}
            </div>
          )}
        </div>
        <div className="rebase-footer">
          <span className="rebase-hint">
            {steps.some((step) => step.action === 'reword')
              ? 'reword 会在 pick 之后修改提交信息。'
              : '冲突会在提交后停在当前步骤，可在“更改”页解决后继续或中止。'}
          </span>
          <div className="rebase-footer-actions">
            <button className="btn small" disabled={busy} onClick={closeRebaseDialog}>
              取消
            </button>
            <button
              className="btn small primary"
              disabled={busy || !plan || !!tab.rebaseLoading}
              onClick={submit}
            >
              开始变基
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
