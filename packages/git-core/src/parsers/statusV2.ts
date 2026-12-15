/**
 * Parser for `git status --porcelain=v2 --branch -z`.
 *
 * Record formats (git-status(1)):
 *   1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
 *   2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
 *   u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
 *   ? <path>
 *   # branch.oid/.head/.upstream/.ab ...
 *
 * With -z, records are NUL-terminated, rename records carry the original path
 * as the NEXT NUL-separated token, and paths are never quoted.
 */
import type { FileStatus, InProgressOperation, StatusReport, UpstreamInfo } from '../types';

function makeFile(path: string, index: string, worktree: string): FileStatus {
  return {
    path,
    index,
    worktree,
    staged: index !== '.',
    unstaged: worktree !== '.',
    untracked: false,
    conflicted: false,
  };
}

export function parseStatusV2(
  raw: string,
  operationInProgress?: InProgressOperation
): StatusReport {
  const tokens = raw.split('\0');
  let branch: string | null = null;
  let oid: string | null = null;
  let detached = false;
  let upstreamName: string | undefined;
  let ahead = 0;
  let behind = 0;
  let hasAb = false;
  const files: FileStatus[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const rec = tokens[i];
    if (!rec) continue;

    if (rec.startsWith('# branch.oid ')) {
      const v = rec.slice('# branch.oid '.length);
      oid = v === '(initial)' ? null : v;
      continue;
    }
    if (rec.startsWith('# branch.head ')) {
      const v = rec.slice('# branch.head '.length);
      if (v === '(detached)') {
        detached = true;
        branch = null;
      } else {
        branch = v;
      }
      continue;
    }
    if (rec.startsWith('# branch.upstream ')) {
      upstreamName = rec.slice('# branch.upstream '.length);
      continue;
    }
    if (rec.startsWith('# branch.ab ')) {
      const m = /\+(\d+)\s+-(\d+)/.exec(rec);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
        hasAb = true;
      }
      continue;
    }
    if (rec.startsWith('# ')) continue;

    if (rec.startsWith('1 ')) {
      // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      const parts = rec.split(' ');
      const xy = parts[1] ?? '..';
      const path = parts.slice(8).join(' ');
      files.push(makeFile(path, xy.charAt(0) || '.', xy.charAt(1) || '.'));
      continue;
    }
    if (rec.startsWith('2 ')) {
      // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
      const parts = rec.split(' ');
      const xy = parts[1] ?? '..';
      const path = parts.slice(9).join(' ');
      const origPath = tokens[i + 1];
      if (origPath !== undefined) i++;
      const file = makeFile(path, xy.charAt(0) || '.', xy.charAt(1) || '.');
      if (origPath) file.origPath = origPath;
      files.push(file);
      continue;
    }
    if (rec.startsWith('u ')) {
      // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
      const parts = rec.split(' ');
      const xy = parts[1] ?? 'UU';
      const path = parts.slice(10).join(' ');
      files.push({
        path,
        index: xy.charAt(0) || 'U',
        worktree: xy.charAt(1) || 'U',
        staged: false,
        unstaged: true,
        untracked: false,
        conflicted: true,
      });
      continue;
    }
    if (rec.startsWith('? ')) {
      files.push({
        path: rec.slice(2),
        index: '?',
        worktree: '?',
        staged: false,
        unstaged: true,
        untracked: true,
        conflicted: false,
      });
      continue;
    }
    // '!' ignored records and anything unknown are skipped.
  }

  const report: StatusReport = {
    head: { branch, oid, detached },
    files,
  };
  if (upstreamName) {
    const upstream: UpstreamInfo = {
      name: upstreamName,
      ahead: hasAb ? ahead : 0,
      behind: hasAb ? behind : 0,
    };
    report.upstream = upstream;
  }
  if (operationInProgress) report.operationInProgress = operationInProgress;
  return report;
}
