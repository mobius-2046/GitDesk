import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { ElectronApplication } from 'playwright';
import { cleanup, createRepo, launchApp, seedRecents, tempDir } from './helpers';
import type { LaunchedApp } from './helpers';

async function stubChooseRepo(app: ElectronApplication, repoPath: string): Promise<void> {
  await app.evaluate(({ dialog }, target) => {
    const mutable = dialog as unknown as {
      showOpenDialog: () => Promise<{ canceled: boolean; filePaths: string[] }>;
    };
    mutable.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
  }, repoPath);
}

/**
 * The tab strip is a workspace: after a restart, the same repositories come
 * back in the same order, the last active tab is focused, and closed tabs
 * stay closed.
 */
test('restores open repository tabs and the active tab after a restart', async () => {
  const repoA = createRepo();
  const repoB = createRepo();
  const userData = tempDir('gitdesk-session-');
  seedRecents(userData, [repoA, repoB]);
  const repoAName = path.basename(repoA);
  const repoBName = path.basename(repoB);

  let current: LaunchedApp | null = null;
  try {
    current = await launchApp(userData);
    await current.page.locator('.recent-item').first().click();
    await expect(current.page.locator('.repo-tab')).toHaveCount(1);
    await stubChooseRepo(current.app, repoB);
    await current.page.getByLabel('在新标签页中打开仓库').click();
    await expect(current.page.locator('.repo-tab')).toHaveCount(2);
    await current.page
      .locator('.repo-tab', { hasText: repoAName })
      .locator('.repo-tab-main')
      .click();
    await expect(current.page.locator('.repo-tab.active')).toContainText(repoAName);
    const stored = (await current.page.evaluate(
      "window.localStorage.getItem('gitdesk.session')"
    )) as string | null;
    expect(JSON.parse(stored ?? 'null')).toEqual({
      version: 1,
      tabs: [repoA, repoB],
      active: repoA,
    });
    expect(current.pageErrors).toEqual([]);
    await current.app.close();
    current = null;

    // First restart: both tabs are back in saved order with A active.
    current = await launchApp(userData);
    await expect(current.page.locator('.repo-tab')).toHaveCount(2);
    await expect(current.page.locator('.repo-tab').nth(0)).toContainText(repoAName);
    await expect(current.page.locator('.repo-tab').nth(1)).toContainText(repoBName);
    await expect(current.page.locator('.repo-tab.active')).toContainText(repoAName);
    await expect(current.page.locator('.repo-name')).toHaveText(repoAName);
    await expect(current.page.locator('.error-banner')).toHaveCount(0);

    // Change the active tab, then quit: the next launch must focus B.
    await current.page
      .locator('.repo-tab', { hasText: repoBName })
      .locator('.repo-tab-main')
      .click();
    await expect(current.page.locator('.repo-tab.active')).toContainText(repoBName);
    const storedActiveB = (await current.page.evaluate(
      "window.localStorage.getItem('gitdesk.session')"
    )) as string | null;
    expect(JSON.parse(storedActiveB ?? 'null')).toEqual({
      version: 1,
      tabs: [repoA, repoB],
      active: repoB,
    });
    expect(current.pageErrors).toEqual([]);
    await current.app.close();
    current = null;

    // Second restart: B is active; closing every tab clears the saved session.
    current = await launchApp(userData);
    await expect(current.page.locator('.repo-tab')).toHaveCount(2);
    await expect(current.page.locator('.repo-tab.active')).toContainText(repoBName);
    await current.page.locator('.repo-tab.active .repo-tab-close').click();
    await expect(current.page.locator('.repo-tab')).toHaveCount(1);
    await current.page.locator('.repo-tab.active .repo-tab-close').click();
    await expect(current.page.locator('.repo-tab')).toHaveCount(0);
    await expect(current.page.locator('.welcome')).toBeVisible();
    const cleared = (await current.page.evaluate(
      "window.localStorage.getItem('gitdesk.session')"
    )) as string | null;
    expect(cleared).toBeNull();
    expect(current.pageErrors).toEqual([]);
  } finally {
    if (current) await current.app.close().catch(() => undefined);
    cleanup(repoA, repoB, userData);
  }
});
