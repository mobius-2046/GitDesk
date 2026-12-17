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
}

test('stages and unstages a selected line inside a hunk', async () => {
  const repo = createRepo();
  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);
  writeFile(repo, 'a.txt', 'one\ntwo\nTWO\nthree\n');

  const { app, page, pageErrors } = await launchApp(userData);
  try {
    await openFirstRecent(page, repo);
    await page.getByRole('tab', { name: /^更改/ }).click();
    await page.locator('.file-row', { hasText: 'a.txt' }).locator('.file-name').click();
    await expect(page.locator('.diff-body')).toContainText('TWO');
    await expect(page.locator('.diff-view')).toHaveCount(1);

    await expect(page.getByRole('button', { name: '暂存所选行' })).toBeDisabled();
    await page.getByLabel('选择 hunk 1 行 3', { exact: true }).check();
    await expect(page.getByRole('button', { name: '暂存所选行' })).toBeEnabled();
    await page.getByRole('button', { name: '暂存所选行' }).click();
    await expect(page.getByLabel('取消暂存 a.txt', { exact: true })).toBeVisible();
    expect(git(['show', ':a.txt'], repo)).toBe('one\ntwo\nTWO\nthree');
    expect(git(['show', 'HEAD:a.txt'], repo)).toBe('one\ntwo\nthree');

    // Open the staged diff and unstage only the selected line again.
    await page.locator('.file-row', { hasText: 'a.txt' }).locator('.file-name').click();
    await expect(page.locator('.diff-tag')).toHaveText('已暂存');
    await page.getByLabel('选择 hunk 1 行 3', { exact: true }).check();
    await page.getByRole('button', { name: '取消暂存所选行' }).click();
    await expect(page.getByLabel('暂存 a.txt', { exact: true })).toBeVisible();
    await expect(page.getByLabel('取消暂存 a.txt', { exact: true })).toHaveCount(0);
    expect(git(['show', ':a.txt'], repo)).toBe('one\ntwo\nthree');
    expect(git(['diff', '--name-only'], repo)).toContain('a.txt');
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
    cleanup(repo, userData);
  }
});

test('stages and unstages a whole hunk', async () => {
  const repo = createRepo();
  const userData = tempDir('gitdesk-profile-');
  seedRecents(userData, [repo]);
  const base = Array.from({ length: 12 }, (_, i) => `line${i + 1}`).join('\n') + '\n';
  writeFile(repo, 'a.txt', base);
  git(['add', 'a.txt'], repo);
  git(['commit', '-q', '-m', 'expand'], repo);
  writeFile(repo, 'a.txt', base.replace('line2', 'LINE TWO').replace('line11', 'LINE ELEVEN'));

  const { app, page, pageErrors } = await launchApp(userData);
  try {
    await openFirstRecent(page, repo);
    await page.getByRole('tab', { name: /^更改/ }).click();
    await page.locator('.file-row', { hasText: 'a.txt' }).locator('.file-name').click();
    await expect(page.locator('.diff-body')).toContainText('LINE ELEVEN');

    await expect(page.getByLabel('选择 hunk 1', { exact: true })).toBeVisible();
    await expect(page.getByLabel('选择 hunk 2', { exact: true })).toBeVisible();
    await page.getByLabel('选择 hunk 2', { exact: true }).check();
    await page.getByRole('button', { name: '暂存所选行' }).click();
    await expect(page.getByLabel('取消暂存 a.txt', { exact: true })).toBeVisible();
    const staged = git(['show', ':a.txt'], repo);
    expect(staged).toContain('LINE ELEVEN');
    expect(staged).toContain('line2');
    expect(staged).not.toContain('LINE TWO');

    // The staged section is rendered before the unstaged section.
    await page.locator('.file-row', { hasText: 'a.txt' }).first().locator('.file-name').click();
    await expect(page.locator('.diff-tag')).toHaveText('已暂存');
    await page.getByLabel('选择 hunk 1', { exact: true }).check();
    await page.getByRole('button', { name: '取消暂存所选行' }).click();
    await expect(page.getByLabel('暂存 a.txt', { exact: true })).toBeVisible();
    await expect(page.getByLabel('取消暂存 a.txt', { exact: true })).toHaveCount(0);
    expect(git(['show', ':a.txt'], repo)).toBe(base.trim());
    expect(git(['diff', '--name-only'], repo)).toContain('a.txt');
    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
    cleanup(repo, userData);
  }
});
