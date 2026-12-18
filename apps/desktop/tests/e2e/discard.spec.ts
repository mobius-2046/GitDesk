import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, createRepo, git, launchApp, seedRecents, tempDir, writeFile } from './helpers';

test('restores a tracked unstaged change but keeps the staged content', async () => {
  const repo = createRepo();
  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);
  writeFile(repo, 'a.txt', 'one\nstaged\nthree\n');
  git(['add', 'a.txt'], repo);
  writeFile(repo, 'a.txt', 'one\nworking\nthree\n');
  const launched = await launchApp(userData);
  try {
    const { page, pageErrors } = launched;
    await page.locator('.recent-item').first().click();
    await page.getByRole('tab', { name: /^更改/ }).click();
    await expect(page.locator('.file-row', { hasText: 'a.txt' })).toHaveCount(2);

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByLabel('还原未暂存改动 a.txt', { exact: true }).click();

    await expect
      .poll(() => fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'))
      .toBe('one\nstaged\nthree\n');
    await expect.poll(() => git(['show', ':a.txt'], repo)).toBe('one\nstaged\nthree');
    expect(git(['diff'], repo)).toBe('');
    await expect(page.getByLabel('取消暂存 a.txt', { exact: true })).toBeVisible();
    await expect(page.getByLabel('暂存 a.txt', { exact: true })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    await launched.app.close();
    cleanup(repo, userData);
  }
});

test('deletes an untracked file only after confirmation', async () => {
  const repo = createRepo();
  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);
  writeFile(repo, 'new file.txt', 'hello\n');
  const launched = await launchApp(userData);
  try {
    const { page, pageErrors } = launched;
    await page.locator('.recent-item').first().click();
    await page.getByRole('tab', { name: /^更改/ }).click();
    const discard = page.getByLabel('删除未跟踪文件 new file.txt', { exact: true });
    await expect(discard).toBeVisible();

    page.once('dialog', (dialog) => dialog.dismiss());
    await discard.click();
    expect(fs.existsSync(path.join(repo, 'new file.txt'))).toBe(true);

    page.once('dialog', (dialog) => dialog.accept());
    await discard.click();
    await expect.poll(() => fs.existsSync(path.join(repo, 'new file.txt'))).toBe(false);
    await expect(page.locator('.file-row', { hasText: 'new file.txt' })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    await launched.app.close();
    cleanup(repo, userData);
  }
});
