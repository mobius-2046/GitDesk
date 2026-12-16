import path from 'node:path';
import { expect, test } from '@playwright/test';
import { cleanup, createRepo, launchApp, seedRecents, tempDir, writeFile } from './helpers';

/**
 * End-to-end coverage for the multi-repository tab strip:
 * - opening a second repository adds a tab and focuses it
 * - background tabs keep watching their repository (badge count)
 * - view selection and commit drafts are kept per tab
 * - opening an already open repository focuses its tab
 * - closing tabs falls back to the neighbour, then back to the welcome screen
 */
test('manages several repositories in tabs and keeps per-tab state', async () => {
  const repoA = createRepo();
  const repoB = createRepo();
  const userData = tempDir('gitdesk-tabs-');
  seedRecents(userData, [repoA, repoB]);

  const repoAName = path.basename(repoA);
  const repoBName = path.basename(repoB);
  const { app, page, pageErrors } = await launchApp(userData);

  /** Replaces the native folder picker in the main process with a fixed path. */
  async function chooseRepo(repoPath: string): Promise<void> {
    await app.evaluate(({ dialog }, target) => {
      const mutable = dialog as unknown as {
        showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }>;
      };
      mutable.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, repoPath);
  }

  try {
    // 1. First repository: one tab, active, reflected in the window title.
    await page.locator('.recent-item').first().click();
    await expect(page.locator('.repo-tab')).toHaveCount(1);
    await expect(page.locator('.repo-tab.active')).toContainText(repoAName);
    await expect(page.locator('.repo-name')).toHaveText(repoAName);
    await expect(page).toHaveTitle(`${repoAName} — GitDesk`);

    // 2. "+" opens another repository in a new tab, which becomes active.
    await chooseRepo(repoB);
    await page.getByLabel('在新标签页中打开仓库').click();
    await expect(page.locator('.repo-tab')).toHaveCount(2);
    await expect(page.locator('.repo-tab.active')).toContainText(repoBName);
    await expect(page.locator('.repo-name')).toHaveText(repoBName);
    await expect(page).toHaveTitle(`${repoBName} — GitDesk`);

    // 3. Background tabs still refresh: editing A shows a badge on A's tab.
    writeFile(repoA, 'a.txt', 'one\ntwo\nthree\nchanged in background\n');
    const tabA = page.locator('.repo-tab', { hasText: repoAName });
    await expect(tabA.locator('.repo-tab-badge')).toHaveText('1');

    // 4. Switching tabs restores per-tab UI state (view + commit draft).
    await tabA.locator('.repo-tab-main').click();
    await expect(page.locator('.repo-name')).toHaveText(repoAName);
    await page.getByRole('tab', { name: /^更改/ }).click();
    await expect(page.getByLabel('暂存 a.txt')).toBeVisible();
    const draftA = page.getByPlaceholder('提交信息（第一行作为摘要，Ctrl+Enter 提交）');
    await draftA.fill('draft for A');

    const tabB = page.locator('.repo-tab', { hasText: repoBName });
    await tabB.locator('.repo-tab-main').click();
    await expect(page.locator('.repo-name')).toHaveText(repoBName);
    await expect(page.locator('.commit-row', { hasText: 'initial commit' })).toBeVisible();
    await page.getByRole('tab', { name: /^更改/ }).click();
    const draftB = page.getByPlaceholder('提交信息（第一行作为摘要，Ctrl+Enter 提交）');
    await expect(draftB).toHaveValue('');
    await draftB.fill('draft for B');

    await tabA.locator('.repo-tab-main').click();
    await expect(draftA).toHaveValue('draft for A');
    await expect(page.locator('.error-banner')).toHaveCount(0);

    // 5. Opening a repository that is already open focuses its tab instead of duplicating it.
    await chooseRepo(repoA);
    await page.getByLabel('在新标签页中打开仓库').click();
    await expect(page.locator('.repo-tab')).toHaveCount(2);
    await expect(page.locator('.repo-tab.active')).toContainText(repoAName);

    // 6. Closing the active tab activates the remaining one...
    await page.locator('.repo-tab.active .repo-tab-close').click();
    await expect(page.locator('.repo-tab')).toHaveCount(1);
    await expect(page.locator('.repo-tab.active')).toContainText(repoBName);
    await expect(page.locator('.repo-name')).toHaveText(repoBName);
    await expect(page).toHaveTitle(`${repoBName} — GitDesk`);

    // ...and closing the last tab returns to the welcome screen.
    await page.locator('.repo-tab.active .repo-tab-close').click();
    await expect(page.locator('.repo-tab')).toHaveCount(0);
    await expect(page.locator('.welcome')).toBeVisible();
    await expect(page).toHaveTitle('GitDesk');

    // 7. A previously closed repository can be opened again.
    await page.locator('.recent-item', { hasText: repoAName }).click();
    await expect(page.locator('.repo-tab')).toHaveCount(1);
    await expect(page.locator('.repo-name')).toHaveText(repoAName);

    expect(pageErrors).toEqual([]);
  } finally {
    await app.close();
    cleanup(repoA, repoB, userData);
  }
});
