import { expect, test } from '@playwright/test';
import path from 'node:path';
import { cleanup, createRepo, launchApp, seedRecents, tempDir } from './helpers';

test('opens the Git command cheat sheet, searches, filters, copies and closes it', async () => {
  const repo = createRepo();
  const userData = tempDir('gitdesk-cheatsheet-');
  seedRecents(userData, [repo]);
  const { app, page, pageErrors } = await launchApp(userData);
  try {
    await expect(page.locator('.welcome')).toBeVisible();

    // The cheat sheet is reachable from the welcome screen too.
    await page.getByRole('button', { name: 'Git 命令速查', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Git 命令速查' });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('.cheatsheet-item')).toHaveCount(42);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    await page.locator('.recent-item').first().click();
    await expect(page.locator('.repo-name')).toHaveText(path.basename(repo));
    await expect(page.locator('.branch-pill')).toContainText('main');

    await page.getByRole('button', { name: 'Git 速查', exact: true }).click();
    await expect(dialog).toBeVisible();

    const search = dialog.getByLabel('搜索 Git 命令');
    await search.fill('rebase');
    await expect(dialog).toContainText('git pull --rebase');
    await expect(dialog).toContainText('git rebase <分支>');
    await expect(dialog).not.toContainText('git stash list');

    await search.fill('');
    await dialog.getByRole('button', { name: 'Stash', exact: true }).click();
    await expect(dialog.locator('.cheatsheet-item')).toHaveCount(5);
    await expect(dialog.locator('.cheatsheet-category-title')).toHaveCount(1);

    await dialog.getByRole('button', { name: '复制 git stash list', exact: true }).click();
    await expect(
      dialog.getByRole('button', { name: '复制 git stash list', exact: true })
    ).toHaveText('已复制');

    await dialog.getByRole('button', { name: '关闭 Git 命令速查', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // Ctrl+/ opens the same reference from the repository shell.
    await page.keyboard.press('Control+/');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
    cleanup(userData, repo);
  }
});
