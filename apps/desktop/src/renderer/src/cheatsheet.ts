/** Curated Git command reference shown in the in-app "Git 速查" dialog. */

export interface CheatSheetCommand {
  id: string;
  command: string;
  description: string;
  keywords?: string[];
  /** Optional safety hint shown under the description. */
  note?: string;
}

export interface CheatSheetCategory {
  id: string;
  title: string;
  commands: CheatSheetCommand[];
}

export const CHEATSHEET_CATEGORIES: CheatSheetCategory[] = [
  {
    id: 'basics',
    title: '基础与状态',
    commands: [
      {
        id: 'status',
        command: 'git status',
        description: '查看工作区与暂存区的当前状态。',
      },
      {
        id: 'status-short',
        command: 'git status -sb',
        description: '用精简格式查看状态、当前分支和上游差异。',
      },
      {
        id: 'log-graph',
        command: 'git log --oneline --graph --decorate -20',
        description: '用分支图查看最近 20 条提交。',
      },
      {
        id: 'diff',
        command: 'git diff',
        description: '查看尚未暂存的改动。',
      },
      {
        id: 'diff-staged',
        command: 'git diff --staged',
        description: '查看已经暂存、等待提交的改动。',
      },
      {
        id: 'show-file',
        command: 'git show <提交>:<文件>',
        description: '查看某次提交中某个文件的内容。',
      },
    ],
  },
  {
    id: 'commit',
    title: '暂存与提交',
    commands: [
      {
        id: 'add-file',
        command: 'git add <文件>',
        description: '把指定文件加入暂存区。',
      },
      {
        id: 'add-all',
        command: 'git add -A',
        description: '暂存全部改动，包括删除与新增的文件。',
      },
      {
        id: 'add-patch',
        command: 'git add -p',
        description: '交互式选择要暂存的 hunk 或行。',
        keywords: ['hunk', '部分暂存', '行级'],
      },
      {
        id: 'restore-staged',
        command: 'git restore --staged <文件>',
        description: '取消暂存指定文件，但保留工作区改动。',
        keywords: ['unstage', '取消暂存'],
      },
      {
        id: 'commit-message',
        command: 'git commit -m "说明"',
        description: '提交暂存区中的改动。',
      },
      {
        id: 'commit-amend',
        command: 'git commit --amend --no-edit',
        description: '把当前改动补进最近一次提交，且不修改提交说明。',
        keywords: ['amend', '修改提交'],
      },
      {
        id: 'restore-worktree',
        command: 'git restore <文件>',
        description: '丢弃指定文件在工作区中的未提交改动。',
        keywords: ['discard', '还原', '撤回'],
        note: '此操作会覆盖未提交的工作区内容，且不可通过 Git 撤销。',
      },
    ],
  },
  {
    id: 'branch',
    title: '分支与合并',
    commands: [
      {
        id: 'branch-list',
        command: 'git branch -vv',
        description: '查看本地分支及其跟踪的远程分支。',
      },
      {
        id: 'switch',
        command: 'git switch <分支>',
        description: '切换到已有分支。',
      },
      {
        id: 'switch-create',
        command: 'git switch -c <分支>',
        description: '新建分支并立即切换过去。',
        keywords: ['checkout -b', '新建分支'],
      },
      {
        id: 'merge',
        command: 'git merge <分支>',
        description: '把指定分支合并进当前分支。',
      },
      {
        id: 'rebase',
        command: 'git rebase <分支>',
        description: '把当前分支的提交变基到指定分支之上。',
      },
      {
        id: 'cherry-pick',
        command: 'git cherry-pick <提交>',
        description: '把指定提交复制并应用到当前分支。',
      },
      {
        id: 'branch-delete',
        command: 'git branch -d <分支>',
        description: '删除已经合并的分支。',
      },
      {
        id: 'branch-force-delete',
        command: 'git branch -D <分支>',
        description: '强制删除分支，即使还有未合并提交。',
        keywords: ['删除分支'],
        note: '强制删除可能丢失尚未合并的提交。',
      },
    ],
  },
  {
    id: 'remote',
    title: '远程协作',
    commands: [
      {
        id: 'fetch',
        command: 'git fetch --all --prune',
        description: '获取所有远程的更新，并清理已经删除的远程分支。',
      },
      {
        id: 'pull-rebase',
        command: 'git pull --rebase',
        description: '拉取当前分支的上游更新，并以变基方式整合本地提交。',
      },
      {
        id: 'push',
        command: 'git push',
        description: '推送当前分支到已配置的上游。',
      },
      {
        id: 'push-upstream',
        command: 'git push -u origin <分支>',
        description: '推送分支，并把它设置为当前分支的上游。',
      },
      {
        id: 'remote-list',
        command: 'git remote -v',
        description: '查看已配置的远程仓库及其地址。',
      },
      {
        id: 'force-with-lease',
        command: 'git push --force-with-lease',
        description: '在远程分支没有被别人更新时，强制推送当前分支。',
        keywords: ['force', '强制推送'],
        note: '会改写远程历史；先确认被覆盖的提交属于自己且没有其他人协作。',
      },
    ],
  },
  {
    id: 'stash',
    title: 'Stash',
    commands: [
      {
        id: 'stash-push',
        command: 'git stash push -u -m "说明"',
        description: '把当前改动放进 stash，包含未跟踪文件，并附上说明。',
        keywords: ['贮藏', '保存现场'],
      },
      {
        id: 'stash-list',
        command: 'git stash list',
        description: '查看所有 stash 记录。',
      },
      {
        id: 'stash-apply',
        command: 'git stash apply stash@{0}',
        description: '应用指定 stash 到工作区，但保留这条 stash 记录。',
      },
      {
        id: 'stash-pop',
        command: 'git stash pop',
        description: '应用最近一条 stash，并在成功应用后删除该记录。',
      },
      {
        id: 'stash-drop',
        command: 'git stash drop stash@{0}',
        description: '删除指定 stash 记录，不应用其中的改动。',
      },
    ],
  },
  {
    id: 'recover',
    title: '撤销与排错',
    commands: [
      {
        id: 'reset-soft',
        command: 'git reset --soft HEAD~1',
        description: '撤销最近一次提交，并把它的改动保留在暂存区。',
        keywords: ['撤回提交', 'undo'],
      },
      {
        id: 'reset-hard',
        command: 'git reset --hard HEAD~1',
        description: '撤销最近一次提交，同时丢弃工作区中的改动。',
        keywords: ['回退', '丢弃'],
        note: '会丢弃未提交的修改，执行前请确认或先创建 stash。',
      },
      {
        id: 'revert',
        command: 'git revert <提交>',
        description: '生成一个新的反向提交，用来撤销已经推送的历史提交。',
        keywords: ['撤销提交'],
      },
      {
        id: 'reflog',
        command: 'git reflog',
        description: '查看 HEAD 的移动历史，找回被重置或变基移走的提交。',
        keywords: ['找回', '恢复'],
      },
      {
        id: 'conflict-ours',
        command: 'git checkout --ours <文件>',
        description: '解决冲突时采用当前分支（ours）版本的文件内容。',
        keywords: ['冲突', 'conflict'],
      },
      {
        id: 'conflict-theirs',
        command: 'git checkout --theirs <文件>',
        description: '解决冲突时采用对方（theirs）版本的文件内容。',
        keywords: ['冲突', 'conflict'],
      },
      {
        id: 'blame',
        command: 'git blame <文件>',
        description: '逐行查看文件的最后修改者、提交与时间。',
      },
      {
        id: 'pickaxe',
        command: 'git log -S"关键字" --oneline',
        description: '查找新增或删除了特定内容的提交。',
        keywords: ['搜索提交', 'pickaxe'],
      },
      {
        id: 'clean-dry-run',
        command: 'git clean -nd',
        description: '预览将被删除的未跟踪文件与目录。',
        keywords: ['清理', '未跟踪'],
      },
      {
        id: 'clean',
        command: 'git clean -fd',
        description: '删除未跟踪的文件与目录。',
        keywords: ['清理', '未跟踪'],
        note: '此操作不可恢复；请先用 git clean -nd 确认范围。',
      },
    ],
  },
];

export const CHEATSHEET_TOTAL = CHEATSHEET_CATEGORIES.reduce(
  (sum, category) => sum + category.commands.length,
  0
);
