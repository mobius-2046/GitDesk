import { useMemo, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { ConflictInfo } from '@gitdesk/git-core';
import { resolveConflict } from '../stores/appStore';

const CONFLICT_ROW_HEIGHT = 20;

type LineKind = 'marker' | 'ours' | 'theirs' | 'base' | 'context';

interface ConflictLine {
  key: string;
  number: number;
  text: string;
  kind: LineKind;
}

/**
 * Splits the working-tree content of a conflict into display rows, tagging
 * conflict markers and the text between them (ours / base / theirs) so the
 * user can tell which side each block came from.
 */
function buildConflictLines(content: string): ConflictLine[] {
  if (content.length === 0) return [];
  const lines: ConflictLine[] = [];
  let region: LineKind = 'context';
  content.split('\n').forEach((text, index) => {
    let kind: LineKind = region;
    if (text.startsWith('<<<<<<<')) {
      kind = 'marker';
      region = 'ours';
    } else if (text.startsWith('|||||||')) {
      kind = 'marker';
      region = 'base';
    } else if (text.startsWith('=======')) {
      kind = 'marker';
      region = 'theirs';
    } else if (text.startsWith('>>>>>>>')) {
      kind = 'marker';
      region = 'context';
    }
    lines.push({ key: `c${index}`, number: index + 1, text, kind });
  });
  return lines;
}

/**
 * Conflict resolution pane: one row of explicit resolution buttons plus a
 * virtualized, marker-aware view of the working-tree file. Destructive
 * resolutions are confirmed by the store before they run; every button is
 * disabled while an operation is executing.
 */
export function ConflictView({
  conflict,
  busy,
}: {
  conflict: ConflictInfo;
  busy: boolean;
}): React.JSX.Element {
  const lines = useMemo(() => buildConflictLines(conflict.content), [conflict.content]);
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => CONFLICT_ROW_HEIGHT,
    overscan: 20,
  });

  const conflicted = conflict.conflicted;
  const canUnion =
    conflicted && conflict.hasOurs && conflict.hasTheirs && !conflict.binary;
  const hint = conflict.binary
    ? '二进制或特殊文件冲突，无法自动保留双方版本。'
    : !conflicted
      ? '该文件的冲突已标记为已解决。'
      : !conflict.exists
        ? '工作区中缺少该文件（一侧将其删除）。'
        : '可选择保留方式，或在外部编辑保存后点击「标记为已解决」。';

  return (
    <div className="conflict-pane">
      <div className="conflict-actions">
        <button
          className="btn small"
          disabled={busy || !conflicted}
          onClick={() => resolveConflict('ours')}
          title="用当前分支/提交一侧的完整文件替换工作区文件"
        >
          采用 Ours
        </button>
        <button
          className="btn small"
          disabled={busy || !conflicted}
          onClick={() => resolveConflict('theirs')}
          title="用传入分支/正在应用的提交一侧的完整文件替换工作区文件"
        >
          采用 Theirs
        </button>
        <button
          className="btn small"
          disabled={busy || !canUnion}
          onClick={() => resolveConflict('both')}
          title={
            canUnion
              ? '按合并结果同时保留双方内容'
              : '只有双方都存在的文本文件才能自动保留双方版本'
          }
        >
          保留双方
        </button>
        <button
          className="btn small primary"
          disabled={busy || !conflicted}
          onClick={() => resolveConflict('mark-resolved')}
          title="把工作区当前内容标记为已解决并暂存"
        >
          标记为已解决
        </button>
        <span className="conflict-actions-hint">{hint}</span>
      </div>
      <div className="diff-view">
        {conflict.binary && (
          <div className="diff-notice warning">
            二进制或特殊文件冲突，不显示文本内容；请选择保留一侧或标记为已解决。
          </div>
        )}
        {!conflict.binary && !conflict.exists && (
          <div className="diff-notice warning">
            工作区中不存在该文件（可能已在一侧被删除）。可选择保留一侧，或中止操作恢复文件。
          </div>
        )}
        {!conflict.binary && conflicted && conflict.tooLarge && (
          <div className="diff-notice warning">
            文件过大，仅显示前 1MB 或前 5000 行。
          </div>
        )}
        {!conflict.binary && !conflicted && (
          <div className="diff-notice">该文件的冲突已标记为已解决，可查看当前内容。</div>
        )}
        {!conflict.binary && conflict.exists && lines.length === 0 && (
          <div className="empty-state small">文件为空，没有可显示的内容。</div>
        )}
        {!conflict.binary && lines.length > 0 && (
          <div ref={parentRef} className="diff-scroll">
            <div
              className="diff-inner"
              style={{ height: virtualizer.getTotalSize() }}
            >
              {virtualizer.getVirtualItems().map((vi) => {
                const line = lines[vi.index];
                return (
                  <div
                    key={line.key}
                    className={`conflict-line conflict-line-${line.kind}`}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      height: CONFLICT_ROW_HEIGHT,
                      transform: `translateY(${vi.start}px)`,
                    }}
                  >
                    <span className="diff-num">{line.number}</span>
                    <span className="conflict-text">{line.text || ' '}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
