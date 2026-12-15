/**
 * Detects an in-progress multi-step git operation by looking for the marker
 * files/directories git itself maintains in the git dir. When one is present
 * the UI switches to read-only mode and directs the user to finish or abort
 * the operation in a terminal (GitDesk MVP has no conflict-resolution UI).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { InProgressOperation } from './types';

export function detectOperationInProgress(gitDir: string): InProgressOperation | undefined {
  const has = (name: string): boolean => {
    try {
      return fs.existsSync(path.join(gitDir, name));
    } catch {
      return false;
    }
  };
  // rebase-merge / rebase-apply can coexist with CHERRY_PICK_HEAD; check them first.
  if (has('rebase-merge') || has('rebase-apply')) return 'rebase';
  if (has('MERGE_HEAD')) return 'merge';
  if (has('CHERRY_PICK_HEAD')) return 'cherry-pick';
  if (has('REVERT_HEAD')) return 'revert';
  return undefined;
}
