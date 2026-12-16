import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, createRepo, git, launchApp, seedRecents, tempDir, writeFile } from './helpers';

test('creates, pops, applies and drops stashes', async () => {
  const repo = createRepo();
  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);
  writeFile(repo, 'a.txt', 'stashed change\n');
  writeFile(repo, 'new.txt', 'untracked content\n');

  const launched = await launchApp(userData);
  try {
    const { page, pageErrors } = launched;
    await expect(page.locator('.welcome')).toBeVisible();
    const recent = page.locator('.recent-item').first();
    await expect(recent).toContainText(path.basename(repo));
    await recent.click();
    await expect(page.locator('.repo-name')).toHaveText(path.basename(repo));

    // Save a stash including the untracked file.
    await page.getByRole('tab', { name: /^Stash/ }).click();
    await expect(page.locator('.stash-view')).toContainText('没有 Stash 记录');
    await page.getByLabel('Stash 说明').fill('first stash');
    await page.getByLabel('包含未跟踪文件').check();
    await page.getByRole('button', { name: '保存 Stash' }).click();
    await expect(page.locator('.stash-row')).toHaveCount(1);
    await expect(page.locator('.stash-row')).toContainText('first stash');
    await expect(page.locator('.stash-row')).toContainText('stash@{0}');
    await expect(page.locator('.stash-row')).toContainText('main');
    await expect(page.getByRole('tab', { name: 'Stash (1)' })).toBeVisible();
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(fs.existsSync(path.join(repo, 'new.txt'))).toBe(false);
    expect(git(['stash', 'list'], repo)).toContain('first stash');

    // Pop restores both tracked and untracked changes and removes the entry.
    await page.locator('.stash-row').getByRole('button', { name: '弹出' }).click();
    await expect(page.locator('.stash-row')).toHaveCount(0);
    await expect(page.locator('.stash-view')).toContainText('没有 Stash 记录');
    await expect(page.getByRole('tab', { name: 'Stash' })).toBeVisible();
    await expect
      .poll(() => fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'))
      .toBe('stashed change\n');
    await expect.poll(() => fs.readFileSync(path.join(repo, 'new.txt'), 'utf8')).toBe(
      'untracked content\n'
    );
    expect(git(['stash', 'list'], repo)).toBe('');

    // Save only tracked changes (untracked file stays in the worktree).
    await page.getByLabel('Stash 说明').fill('second stash');
    await page.getByRole('button', { name: '保存 Stash' }).click();
    await expect(page.locator('.stash-row')).toHaveCount(1);
    await expect(page.locator('.stash-row')).toContainText('second stash');
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(fs.readFileSync(path.join(repo, 'new.txt'), 'utf8')).toBe('untracked content\n');

    // Apply keeps the stash entry; the modified tracked file comes back.
    await page.locator('.stash-row').getByRole('button', { name: '应用' }).click();
    await expect.poll(() => fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe(
      'stashed change\n'
    );
    await expect(page.locator('.stash-row')).toHaveCount(1);
    expect(git(['stash', 'list'], repo)).toContain('second stash');

    // Drop asks for confirmation and leaves the worktree untouched.
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('.stash-row').getByRole('button', { name: '删除' }).click();
    await expect(page.locator('.stash-row')).toHaveCount(0);
    expect(git(['stash', 'list'], repo)).toBe('');
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8')).toBe('stashed change\n');
    expect(pageErrors).toEqual([]);
  } finally {
    await launched.app.close();
    cleanup(repo, userData);
  }
});

test('shows conflicts caused by applying a stash in the changes tab', async () => {
  const repo = createRepo();
  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);
  writeFile(repo, 'a.txt', 'stash side\n');
  git(['stash', 'push', '-m', 'conflicting stash'], repo);
  writeFile(repo, 'a.txt', 'main side\n');
  git(['add', '-A'], repo);
  git(['commit', '-q', '-m', 'main change'], repo);

  const launched = await launchApp(userData);
  try {
    const { page, pageErrors } = launched;
    await page.locator('.recent-item').first().click();
    await expect(page.locator('.repo-name')).toHaveText(path.basename(repo));
    await page.getByRole('tab', { name: /^Stash/ }).click();
    await expect(page.locator('.stash-row')).toHaveCount(1);
    await expect(page.locator('.stash-row')).toContainText('conflicting stash');

    // The stash is applied but conflicts; it stays in the list either way.
    await page.locator('.stash-row').getByRole('button', { name: '应用' }).click();
    await expect(page.locator('.stash-conflict-note')).toContainText('还有 1 个冲突未解决');
    await expect(page.locator('.stash-row')).toHaveCount(1);
    await expect(page.getByRole('tab', { name: '更改 (1)' })).toBeVisible();

    await page.getByRole('button', { name: '前往更改' }).click();
    await expect(page.locator('.conflict-file-row')).toContainText('a.txt');
    await page.locator('.conflict-file-row .file-name').click();
    await expect(page.locator('.conflict-pane')).toContainText('<<<<<<<');
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '采用 Ours' }).click();
    await expect(page.locator('.conflict-file-row')).toHaveCount(0);

    await page.getByRole('tab', { name: /^Stash/ }).click();
    await expect(page.locator('.stash-row')).toHaveCount(1);
    await expect(page.locator('.stash-conflict-note')).toHaveCount(0);
    // "ours" is the committed main version, so the resolved file matches HEAD.
    expect(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8').trim()).toBe('main side');
    expect(git(['status', '--porcelain'], repo)).toBe('');
    expect(pageErrors).toEqual([]);
  } finally {
    await launched.app.close();
    cleanup(repo, userData);
  }
});
