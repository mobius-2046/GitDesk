/**
 * Public entry point of @gitdesk/git-core.
 *
 * The package is intentionally free of Electron/React imports so it can run
 * in tests, in a worker process, or behind a future adapter (CLI / DSH panel).
 */
export * from './types';
export {
  GitError,
  runGit,
  detectGitVersion,
  parseGitVersion,
  compareVersions,
  formatCommand,
  type GitRunOptions,
  type GitRunResult,
} from './gitProcess';
export {
  createEngine,
  type GitEngine,
  MAX_LOG_COMMITS,
  MAX_DIFF_LINES,
  MAX_DIFF_FILE_BYTES,
} from './engine';
export { parseStatusV2 } from './parsers/statusV2';
export { parseLogOutput, parseRefs, LOG_FORMAT, LOG_UNIT, LOG_RECORD } from './parsers/log';
export { parseUnifiedDiff, clampHunks } from './parsers/diff';
export { buildHunkPatch } from './parsers/hunkPatch';
export { parseBranches } from './parsers/branches';
export { parseCommitFiles } from './parsers/commitFiles';
export { parseStashList, STASH_FORMAT } from './parsers/stashes';
export { parseRebasePlanLog, REBASE_PLAN_FORMAT } from './parsers/rebasePlan';
export { layoutNext, buildGraphCommits, rowLaneCount } from './graphLayout';
export { detectOperationInProgress } from './repoState';
