import { expect, test } from '@playwright/test';
import path from 'node:path';
import { cleanup, createRepo, git, launchApp, seedRecents, tempDir, writeFile } from './helpers';

/**
 * Creates a repository whose main and feature branches both change the last
 * line of a.txt, then leaves `git merge feature` stopped on that conflict.
 */
function createConflictRepo(): string {
  const repo = createRepo();
  git(['checkout', '-q', '-b', 'feature'], repo);
  writeFile(repo, 'a.txt', 'one\ntwo\nfeature\n');
  git(['commit', '-qam', 'feature change'], repo);
  git(['checkout', '-q', 'main'], repo);
  writeFile(repo, 'a.txt', 'one\ntwo\nmain\n');
  git(['commit', '-qam', 'main change'], repo);
  expect(() => git(['merge', 'feature'], repo)).toThrow();
  return repo;
}

test('resolves a merge conflict by keeping ours and continues the merge', async () => {
  const repo = createConflictRepo();
  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);
  const launched = await launchApp(userData);
  try {
    const { page, pageErrors } = launched;
    await expect(page.locator('.recent-item').first()).toContainText(path.basename(repo));
    await page.locator('.recent-item').first().click();
    await expect(page.locator('.repo-name')).toHaveText(path.basename(repo));

    // The banner shows the in-progress merge and blocks continuing until resolved.
    await expect(page.locator('.blocked-banner')).toContainText('还有 1 个冲突未解决');
    await expect(page.getByRole('button', { name: '继续合并' })).toBeDisabled();

    await page.getByRole('tab', { name: /^更改/ }).click();
    await expect(page.locator('.conflict-file-row')).toContainText('a.txt');
    await expect(page.locator('.file-row', { hasText: 'a.txt' })).toHaveCount(1);

    await page.locator('.conflict-file-row .file-name').click();
    await expect(page.locator('.diff-tag.conflict')).toHaveText('冲突');
    await expect(page.locator('.conflict-pane')).toContainText('<<<<<<<');
    await expect(page.locator('.conflict-pane')).toContainText('>>>>>>>');
    await expect(page.getByRole('button', { name: '保留双方' })).toBeEnabled();

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '采用 Ours' }).click();

    // Resolution refreshes status, the conflict group, the banner and the pane.
    await expect(page.locator('.conflict-file-row')).toHaveCount(0);
    await expect(page.locator('.blocked-banner')).toContainText('冲突已全部解决');
    await expect(page.getByRole('button', { name: '继续合并' })).toBeEnabled();
    await expect(page.locator('.conflict-pane')).toContainText('该文件的冲突已标记为已解决');

    await page.getByRole('button', { name: '继续合并' }).click();
    await expect(page.locator('.blocked-banner')).toHaveCount(0);
    await expect
      .poll(() => git(['log', '-1', '--pretty=%P'], repo).split(' '))
      .toHaveLength(2);
    await expect.poll(() => git(['show', 'HEAD:a.txt'], repo)).toBe('one\ntwo\nmain');
    await page.getByRole('tab', { name: /^历史/ }).click();
    await expect(page.locator('.commit-row').first()).toContainText('Merge branch');
    expect(pageErrors).toEqual([]);
  } finally {
    await launched.app.close();
    cleanup(repo, userData);
  }
});

test('aborts an in-progress merge from the banner', async () => {
  const repo = createConflictRepo();
  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);
  const launched = await launchApp(userData);
  try {
    const { page, pageErrors } = launched;
    await page.locator('.recent-item').first().click();
    await expect(page.locator('.blocked-banner')).toContainText('还有 1 个冲突未解决');

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '中止合并' }).click();

    await expect(page.locator('.blocked-banner')).toHaveCount(0);
    await expect
      .poll(() => git(['status', '--porcelain'], repo))
      .toBe('');
    expect(git(['show', 'HEAD:a.txt'], repo)).toBe('one\ntwo\nmain');
    expect(pageErrors).toEqual([]);
  } finally {
    await launched.app.close();
    cleanup(repo, userData);
  }
});
