import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { cleanup, createRepo, git, launchApp, seedRecents, tempDir, writeFile } from './helpers';

function repoLabel(repo: string): string {
  return path.basename(repo);
}

async function openFirstRecent(page: Page, repo: string): Promise<void> {
  await expect(page.locator('.welcome')).toBeVisible();
  const recent = page.locator('.recent-item').first();
  await expect(recent).toContainText(repoLabel(repo));
  await recent.click();
  await expect(page.locator('.repo-name')).toHaveText(repoLabel(repo));
  await expect(page.locator('.branch-pill')).toContainText('main');
}

async function stageAndCommit(page: Page, file: string, message: string): Promise<void> {
  await page.getByRole('tab', { name: /^更改/ }).click();
  await page.getByLabel(`暂存 ${file}`).click();
  await expect(page.getByLabel(`取消暂存 ${file}`)).toBeVisible();
  await page.getByPlaceholder(/提交信息/).fill(message);
  await page.getByRole('button', { name: /^提交/ }).click();
  await page.getByRole('tab', { name: /^历史/ }).click();
  await expect(page.locator('.commit-row', { hasText: message })).toBeVisible();
}

test('opens a recent repo, shows diffs, commits, amends and remembers the repo', async () => {
  const repo = createRepo();
  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);
  writeFile(repo, 'a.txt', 'one\nTWO\nthree\n');
  writeFile(repo, 'new file.txt', 'hello\nworld\n');

  let launched = await launchApp(userData);
  try {
    const { page, pageErrors } = launched;
    await openFirstRecent(page, repo);

    // Changes view lists the modified and untracked files.
    await page.getByRole('tab', { name: /^更改/ }).click();
    await expect(page.getByLabel('暂存 a.txt')).toBeVisible();
    await expect(page.getByLabel('暂存 new file.txt')).toBeVisible();

    // Working-tree diff is rendered for the selected file.
    await page.locator('.file-row', { hasText: 'a.txt' }).locator('.file-name').click();
    await expect(page.locator('.diff-body')).toContainText('TWO');
    await expect(page.locator('.diff-body')).toContainText('one');
    await expect(page.locator('.diff-tag')).toHaveText('未暂存');

    // Stage a.txt, then commit it.
    await page.getByLabel('暂存 a.txt').click();
    await expect(page.getByLabel('取消暂存 a.txt')).toBeVisible();
    await page.getByPlaceholder(/提交信息/).fill('second commit');
    await page.getByRole('button', { name: '提交 (1)' }).click();

    // History shows the new commit on top of the initial one.
    await page.getByRole('tab', { name: /^历史/ }).click();
    await expect(page.locator('.commit-row', { hasText: 'second commit' })).toBeVisible();
    await expect(page.locator('.commit-row', { hasText: 'initial commit' })).toBeVisible();

    // Selecting a commit shows its metadata, files and diff.
    await page.locator('.commit-row', { hasText: 'second commit' }).click();
    await expect(page.locator('.commit-title')).toHaveText('second commit');
    await expect(page.locator('.commit-file')).toContainText('a.txt');
    await page.locator('.commit-file').first().click();
    await expect(page.locator('.diff-body')).toContainText('TWO');
    expect(git(['log', '-1', '--pretty=%s'], repo)).toBe('second commit');

    // Amend the last commit with a new message.
    await page.getByRole('tab', { name: /^更改/ }).click();
    await page.locator('.amend-label input').click();
    await page.getByPlaceholder(/提交信息/).fill('second commit amended');
    // Amending asks for confirmation (it rewrites history).
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: /^提交/ }).click();
    await page.getByRole('tab', { name: /^历史/ }).click();
    await expect(page.locator('.commit-row', { hasText: 'second commit amended' })).toBeVisible();
    expect(git(['log', '-1', '--pretty=%s'], repo)).toBe('second commit amended');
    expect(git(['rev-list', '--count', 'HEAD'], repo)).toBe('2');

    // The pull strategy is a remembered preference, shared across restarts.
    await page.getByLabel('拉取方式').selectOption('merge');
    await expect(page.getByLabel('拉取方式')).toHaveValue('merge');

    expect(pageErrors).toEqual([]);
  } finally {
    await launched.app.close();
  }

  // A fresh launch restores the open tab, the remembered pull preference and
  // the latest commit from the saved repository.
  launched = await launchApp(userData);
  try {
    await expect(launched.page.locator('.repo-name')).toHaveText(repoLabel(repo));
    await expect(launched.page.getByLabel('拉取方式')).toHaveValue('merge');
    await expect(launched.page.locator('.commit-row', { hasText: 'second commit amended' })).toBeVisible();
    expect(launched.pageErrors).toEqual([]);
  } finally {
    await launched.app.close();
    cleanup(repo, userData);
  }
});

test('creates, switches and deletes branches, refusing unmerged deletes', async () => {
  const repo = createRepo();
  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);

  const { app, page, pageErrors } = await launchApp(userData);
  try {
    await openFirstRecent(page, repo);

    writeFile(repo, 'a.txt', 'one\ntwo\nthree\nmain advance\n');
    await stageAndCommit(page, 'a.txt', 'main advance');

    // Create a branch and switch to it.
    await page.getByLabel('新分支名称').fill('feature/login');
    await page.getByRole('button', { name: '新建' }).click();
    await expect(page.locator('.branch-pill')).toContainText('feature/login');
    await expect(
      page.locator('.branch-row.current', { hasText: 'feature/login' })
    ).toBeVisible();

    // Make a commit on the feature branch (not merged into main).
    writeFile(repo, 'login.txt', 'login feature\n');
    await stageAndCommit(page, 'login.txt', 'feature work');

    // Switch back to main by clicking the branch entry.
    await page.locator('.branch-row', { hasText: 'main' }).locator('.branch-main').first().click();
    await expect(page.locator('.branch-pill')).toContainText('main');
    await expect(page.locator('.branch-row.current')).toContainText('main');

    // Deleting an unmerged branch is refused and surfaced in the error banner.
    page.once('dialog', (dialog) => {
      void dialog.accept();
    });
    await page.getByLabel('删除分支 feature/login').click();
    const banner = page.locator('.error-banner');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(/not fully merged|未完全合并/i);
    await expect(page.locator('.branch-row', { hasText: 'feature/login' })).toBeVisible();
    await page.getByLabel('关闭错误提示').click();
    await expect(banner).toHaveCount(0);

    // A fully merged branch (no unique commits) deletes cleanly.
    await page.getByLabel('新分支名称').fill('temp');
    await page.getByRole('button', { name: '新建' }).click();
    await expect(page.locator('.branch-pill')).toContainText('temp');
    await page.locator('.branch-row', { hasText: 'main' }).locator('.branch-main').first().click();
    await expect(page.locator('.branch-pill')).toContainText('main');
    page.once('dialog', (dialog) => {
      void dialog.accept();
    });
    await page.getByLabel('删除分支 temp').click();
    await expect(page.locator('.branch-row', { hasText: 'temp' })).toHaveCount(0);
    expect(git(['branch', '--list'], repo)).toContain('feature/login');
    expect(git(['branch', '--list'], repo)).not.toContain('temp');
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
    cleanup(repo, userData);
  }
});

test('recovers when the git worker process is killed', async () => {
  const repo = createRepo();
  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);

  const { app, page, pageErrors } = await launchApp(userData);
  try {
    await openFirstRecent(page, repo);
    await expect(page.locator('.commit-row', { hasText: 'initial commit' })).toBeVisible();

    // Kill the utilityProcess hosting git-core from the main process.
    const killed = await app.evaluate(({ app: electronApp }) => {
      const metrics = electronApp.getAppMetrics();
      const describe = (m: (typeof metrics)[number]): string =>
        `${m.type}:${m.serviceName ?? m.name ?? ''}`;
      // Electron reports a utilityProcess by its mojo service name
      // (node.mojom.NodeService), not by the fork option serviceName.
      const worker = metrics.find(
        (m) =>
          m.serviceName === 'gitdesk-git-worker' ||
          m.name === 'gitdesk-git-worker' ||
          m.serviceName === 'GitDesk Git Worker' ||
          m.name === 'GitDesk Git Worker' ||
          m.serviceName === 'node.mojom.NodeService' ||
          m.name === 'node.mojom.NodeService'
      );
      if (!worker) return { pid: 0, services: metrics.map(describe) };
      process.kill(worker.pid, 'SIGKILL');
      return { pid: worker.pid, services: metrics.map(describe) };
    });
    expect(killed.pid, `utility processes: ${killed.services.join(',')}`).toBeGreaterThan(0);

    // The restarted worker re-opens the repository and the UI works again.
    writeFile(repo, 'after-crash.txt', 'hello\n');
    await page.getByRole('tab', { name: /^更改/ }).click();
    await page.getByLabel('暂存 after-crash.txt').click();
    await expect(page.getByLabel('取消暂存 after-crash.txt')).toBeVisible({ timeout: 30_000 });
    await page.getByPlaceholder(/提交信息/).fill('after worker restart');
    await page.getByRole('button', { name: /^提交/ }).click();
    await page.getByRole('tab', { name: /^历史/ }).click();
    await expect(page.locator('.commit-row', { hasText: 'after worker restart' })).toBeVisible({
      timeout: 30_000,
    });
    expect(git(['log', '-1', '--pretty=%s'], repo)).toBe('after worker restart');
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
    cleanup(repo, userData);
  }
});
