import { expect, test } from '@playwright/test';
import path from 'node:path';
import { cleanup, createRepo, git, launchApp, seedRecents, tempDir, writeFile } from './helpers';

async function openRepo(page: import('@playwright/test').Page, repo: string): Promise<void> {
  await expect(page.locator('.recent-item').first()).toContainText(path.basename(repo));
  await page.locator('.recent-item').first().click();
  await expect(page.locator('.repo-name')).toHaveText(path.basename(repo));
  await expect(page.locator('.commit-row').first()).toBeVisible();
}

async function commitFiles(repo: string, message: string): Promise<void> {
  git(['add', '-A'], repo);
  git(['commit', '-qm', message], repo);
}

test('reorders and rewords commits through the interactive rebase dialog', async () => {
  const repo = createRepo();
  const base = git(['rev-parse', 'HEAD'], repo);
  writeFile(repo, 'b.txt', 'b\n');
  commitFiles(repo, 'add b');
  writeFile(repo, 'c.txt', 'c\n');
  commitFiles(repo, 'add c');
  writeFile(repo, 'd.txt', 'd\n');
  commitFiles(repo, 'add d');

  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);
  const launched = await launchApp(userData);
  try {
    const { page, pageErrors } = launched;
    await openRepo(page, repo);

    await page.locator('.commit-row', { hasText: 'add b' }).click();
    await page.getByRole('button', { name: '交互式变基…' }).click();
    await expect(page.locator('.rebase-dialog')).toBeVisible();
    await expect(page.locator('.rebase-row')).toHaveCount(3);

    await page.getByLabel('操作 add b').selectOption('reword');
    await page.getByLabel('新提交信息 add b').fill('add b rewritten');
    await page.getByRole('button', { name: '上移 add c' }).click();
    // Moving add c up swaps it with add b; add b is now second in the plan.
    await expect(page.locator('.rebase-row').first()).toContainText('add c');

    await page.getByRole('button', { name: '开始变基' }).click();
    await expect(page.locator('.rebase-dialog')).toHaveCount(0);
    await expect
      .poll(() => git(['log', '--reverse', '--format=%s', `${base}..HEAD`], repo))
      .toBe('add c\nadd b rewritten\nadd d');
    await expect(page.locator('.commit-row', { hasText: 'add b rewritten' })).toBeVisible();
    await expect(page.locator('.error-banner')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    await launched.app.close();
    cleanup(repo, userData);
  }
});

test('resolves a reorder conflict in the changes view and continues the rebase', async () => {
  const repo = createRepo();
  writeFile(repo, 'a.txt', 'one\n');
  writeFile(repo, 'base.txt', 'base\n');
  commitFiles(repo, 'base commit');
  const base = git(['rev-parse', 'HEAD'], repo);
  writeFile(repo, 'a.txt', 'two\n');
  writeFile(repo, 'b.txt', 'b\n');
  commitFiles(repo, 'add two');
  writeFile(repo, 'a.txt', 'three\n');
  writeFile(repo, 'c.txt', 'c\n');
  commitFiles(repo, 'add three');

  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);
  const launched = await launchApp(userData);
  try {
    const { page, pageErrors } = launched;
    await openRepo(page, repo);

    await page.locator('.commit-row', { hasText: 'add two' }).click();
    await page.getByRole('button', { name: '交互式变基…' }).click();
    await expect(page.locator('.rebase-row')).toHaveCount(2);
    await page.getByRole('button', { name: '上移 add three' }).click();
    await page.getByRole('button', { name: '开始变基' }).click();

    await expect(page.locator('.rebase-dialog')).toHaveCount(0);
    await expect(page.locator('.blocked-banner')).toContainText('还有 1 个冲突未解决');
    await page.getByRole('tab', { name: /^更改/ }).click();
    await expect(page.locator('.conflict-file-row')).toContainText('a.txt');
    await page.locator('.conflict-file-row .file-name').click();
    await expect(page.locator('.conflict-pane')).toContainText('<<<<<<<');

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '采用 Ours' }).click();
    await expect(page.locator('.blocked-banner')).toContainText('冲突已全部解决');
    await expect(page.getByRole('button', { name: '继续变基' })).toBeEnabled();
    await page.getByRole('button', { name: '继续变基' }).click();

    await expect(page.locator('.blocked-banner')).toHaveCount(0);
    await expect
      .poll(() => git(['log', '--reverse', '--format=%s', `${base}..HEAD`], repo))
      .toBe('add three\nadd two');
    expect(git(['show', 'HEAD:a.txt'], repo)).toBe('two');
    expect(git(['status', '--porcelain'], repo)).toBe('');
    await expect(page.locator('.error-banner')).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    await launched.app.close();
    cleanup(repo, userData);
  }
});
