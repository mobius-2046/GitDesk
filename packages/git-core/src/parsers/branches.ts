/**
 * Parser for local branches:
 *   git for-each-ref --format=%(refname:short)\t%(refname)\t%(objectname)\t%(upstream:short)\t%(HEAD)
 *     refs/heads
 * Branch names cannot contain tabs or newlines (git check-ref-format), so a
 * tab-separated line format is safe here.
 */
import type { BranchInfo } from '../types';

export function parseBranches(output: string, currentBranch: string | null): BranchInfo[] {
  const branches: BranchInfo[] = [];
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const f = line.split('\t');
    const name = f[0];
    if (!name) continue;
    const fullName = f[1] ?? `refs/heads/${name}`;
    const oid = f[2] ?? '';
    const upstream = f[3] ?? '';
    const headMark = (f[4] ?? '').trim();
    const branch: BranchInfo = {
      name,
      fullName,
      oid,
      current: headMark === '*' || (currentBranch !== null && name === currentBranch),
    };
    if (upstream) branch.upstream = upstream;
    branches.push(branch);
  }
  // Current branch first, then alphabetical for a stable UI order.
  branches.sort((a, b) => {
    if (a.current !== b.current) return a.current ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return branches;
}
