import { once } from 'node:events';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { chromium, expect, test, type Page } from '@playwright/test';
import { createFieldKitServer } from '../../server.mjs';

const sample = '/samples/field-kit/';
const checkedOnDevice = 'Saved on this device';

async function assertWidth(page: Page, width: number) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}

test('real service worker reloads offline, commits five views and exports the accepted result', async ({page, context, baseURL}, testInfo) => {
  await page.setViewportSize({width: 1440, height: 920});
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/robots.txt');
  await page.evaluate(async () => {
    await caches.open('field-kit:/samples/field-kit/:v0');
    await caches.open('other-app-evidence');
  });
  const response = await page.goto(sample + '?lang=en');
  expect(response?.headers()['x-robots-tag']).toContain('noindex');
  expect(response?.headers()['x-frame-options']).toBe('DENY');
  await expect(page.getByText('Offline ready · v1')).toBeVisible();
  await expect(page.getByRole('heading', {name: 'Field jobs'})).toBeVisible();
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(registration => registration.scope)))
    .toEqual([baseURL + sample]);
  expect(await page.evaluate(async () => (await caches.keys()).sort())).toEqual([
    'field-kit:/samples/field-kit/:v1', 'other-app-evidence',
  ]);
  const keys = await page.evaluate(async () => (await (await caches.open('field-kit:/samples/field-kit/:v1')).keys()).map(request => request.url));
  expect(keys).toHaveLength(9);
  expect(keys.every(key => key.startsWith(baseURL + sample))).toBe(true);

  const manifest = await page.request.get(sample + 'manifest.webmanifest');
  expect(manifest.ok()).toBe(true);
  const descriptor = await manifest.json();
  expect(new URL(descriptor.start_url, baseURL + sample).pathname).toBe(sample);
  expect(new URL(descriptor.scope, baseURL + sample).pathname).toBe(sample);
  for (const icon of descriptor.icons) {
    const body = await (await page.request.get(sample + icon.src)).body();
    const size = Number(icon.sizes.split('x')[0]);
    expect(body.readUInt32BE(16)).toBe(size);
    expect(body.readUInt32BE(20)).toBe(size);
  }

  await context.setOffline(true);
  const offline = await page.reload();
  expect(offline?.fromServiceWorker()).toBe(true);
  await expect(page.getByText('Offline', {exact: true})).toBeVisible();
  await expect(page.getByRole('heading', {name: 'Field jobs'})).toBeVisible();
  expect(await page.evaluate(async () => {
    try { await fetch('/contact'); return true; } catch { return false; }
  })).toBe(false);
  await page.getByRole('searchbox').fill('AHU-07');
  await page.getByRole('button', {name: 'Apply filters'}).click();
  await expect(page.locator('.job-list li')).toHaveCount(1);
  await page.screenshot({path: testInfo.outputPath('01-jobs-desktop.png'), fullPage: true});
  const job = page.getByRole('link', {name: /Air handling unit inspection/});
  await job.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', {name: 'Air handling unit inspection'})).toBeFocused();
  await expect(page.getByText('Replacement seal')).toBeVisible();
  await page.screenshot({path: testInfo.outputPath('02-brief-desktop.png'), fullPage: true});
  await page.getByRole('link', {name: /open checklist/i}).click();

  const seal = page.locator('.check-card').filter({hasText: 'Check the housing and seal'});
  await seal.getByLabel('Status').selectOption('fail');
  await seal.getByRole('button', {name: 'Save check'}).click();
  await expect(page.getByText('Enter an observation for a failed check', {exact: false})).toBeVisible();
  await seal.getByLabel('Observation').fill('Demo seal reseated, visual check repeated.');
  await seal.getByRole('button', {name: 'Save check'}).click();
  await expect(page.getByText(checkedOnDevice)).toBeVisible();
  for (const title of ['Confirm the device label', 'Record the test run']) {
    const card = page.locator('.check-card').filter({hasText: title});
    await card.getByLabel('Status').selectOption('pass');
    await card.getByRole('button', {name: 'Save check'}).click();
    await expect(card.getByText('Pass', {exact: true}).first()).toBeVisible();
  }
  await page.reload();
  await expect(seal.getByLabel('Observation')).toHaveValue('Demo seal reseated, visual check repeated.');
  await page.screenshot({path: testInfo.outputPath('03-checks-desktop.png'), fullPage: true});

  await page.getByRole('link', {name: 'Handover', exact: true}).click();
  await expect(page.getByRole('button', {name: 'Accept work'})).toBeDisabled();
  await expect(page.getByText('Resolve all open issues before accepting.')).toBeVisible();
  await page.getByRole('link', {name: 'Issues', exact: true}).click();
  const issue = page.locator('.issue-card');
  await expect(issue).toContainText('Demo seal reseated');
  await issue.getByLabel('Severity').selectOption('high');
  await issue.getByLabel('Status').selectOption('resolved');
  await issue.getByRole('button', {name: 'Save issue'}).click();
  await expect(issue).toContainText('Resolved · High');
  await page.screenshot({path: testInfo.outputPath('04-issues-desktop.png'), fullPage: true});
  await page.getByRole('link', {name: 'Handover', exact: true}).click();
  await page.getByRole('button', {name: 'Accept work'}).click();
  await expect(page.getByRole('button', {name: 'Export CSV'})).toBeVisible();
  await page.screenshot({path: testInfo.outputPath('05-handover-desktop.png'), fullPage: true});
  await assertWidth(page, 1440);

  for (const format of ['CSV', 'JSON']) {
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', {name: 'Export ' + format}).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('FK-101-demo.' + format.toLowerCase());
    const content = await readFile(await download.path(), 'utf8');
    expect(content).toContain('Demo seal reseated, visual check repeated.');
    expect(content).toContain('resolved');
    if (format === 'JSON') expect(JSON.parse(content).demo).toBe(true);
  }
  await page.evaluate(() => { window.print = () => { document.documentElement.dataset.printRequested = 'true'; }; });
  await page.getByRole('button', {name: 'Print protocol'}).click();
  await expect(page.locator('html')).toHaveAttribute('data-print-requested', 'true');
  await page.emulateMedia({media: 'print'});
  await expect(page.getByRole('navigation')).toBeHidden();
  await expect(page.getByRole('heading', {name: 'Handover protocol'})).toBeVisible();
  await page.emulateMedia({media: 'screen'});

  await page.close();
  await context.setOffline(false);
  const reopened = await context.newPage();
  await reopened.goto(sample + '?lang=en#handover/FK-101');
  await expect(reopened.getByRole('button', {name: 'Export CSV'})).toBeVisible();
  await expect(reopened.getByText('Online', {exact: true})).toBeVisible();
  await expect(reopened.getByText('Resolved · High')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Polish 320 and 390 widths expose five keyboard-operated views and a scoped reset', async ({page}, testInfo) => {
  await page.setViewportSize({width: 320, height: 740});
  await page.goto(sample + '?lang=pl');
  await expect(page.getByRole('heading', {name: 'Zadania terenowe'})).toBeVisible();
  await assertWidth(page, 320);
  await expect(page.getByRole('link', {name: 'Zadania', exact: true})).toHaveAttribute('aria-current', 'page');
  for (const [index, stage] of ['Zadania', 'Brief', 'Kontrole', 'Usterki', 'Odbiór'].entries()) {
    const link = page.getByRole('link', {name: stage, exact: true});
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(link).toHaveAttribute('aria-current', 'page');
    await assertWidth(page, 320);
    await page.screenshot({path: testInfo.outputPath('0' + (index + 1) + '-mobile-pl.png'), fullPage: true});
  }
  await page.setViewportSize({width: 390, height: 840});
  await assertWidth(page, 390);
  await page.getByRole('link', {name: 'Kontrole', exact: true}).click();
  const initialCheck = page.locator('.check-card').first();
  await initialCheck.getByLabel('Status').selectOption('pass');
  await initialCheck.getByRole('button', {name: 'Zapisz kontrolę'}).click();
  await expect(page.getByText('Zapisano na tym urządzeniu')).toBeVisible();
  await page.getByRole('button', {name: 'Dane lokalne'}).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', {name: 'Zresetuj demo'}).click();
  await expect(page.getByText('Zresetowano zapisy demo.')).toBeVisible();
  await expect(initialCheck.getByLabel('Status')).toHaveValue('');
  await expect(page.getByText('Gotowe offline · v1')).toBeVisible();
});

test('skip-to-content keeps the visible job bound to its write', async ({page}) => {
  await page.goto(sample + '?lang=en#checks/FK-102');
  await expect(page.getByText('FK-102 · MON-03', {exact: true})).toBeVisible();
  await page.getByRole('link', {name: 'Skip to workspace'}).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  await expect(page).toHaveURL(/#checks\/FK-102$/);
  const check = page.locator('.check-card').first();
  await check.getByLabel('Status').selectOption('pass');
  await check.getByLabel('Observation').fill('Only the room monitor');
  await check.getByRole('button', {name: 'Save check'}).click();
  await expect(page.getByText(checkedOnDevice)).toBeVisible();
  await page.goto(sample + '?lang=en#checks/FK-101');
  await expect(page.locator('.check-card').first().getByLabel('Observation')).toHaveValue('');
  await page.goto(sample + '?lang=en#checks/FK-102');
  await expect(page.locator('.check-card').first().getByLabel('Observation')).toHaveValue('Only the room monitor');
});

test('stale tab stops at a conflict and can recover a synthetic draft after reading the latest job', async ({page, context}) => {
  const path = sample + '?lang=en#checks/FK-101';
  const other = await context.newPage();
  await Promise.all([page.goto(path), other.goto(path)]);
  const first = page.locator('.check-card').nth(1);
  const second = other.locator('.check-card').nth(1);
  await first.getByLabel('Status').selectOption('fail');
  await second.getByLabel('Status').selectOption('fail');
  await first.getByLabel('Observation').fill('Defect observed in tab A');
  await second.getByLabel('Observation').fill('Different observation in tab B');
  await first.getByRole('button', {name: 'Save check'}).click();
  await expect(page.getByText(checkedOnDevice)).toBeVisible();
  await second.getByRole('button', {name: 'Save check'}).click();
  await expect(other.getByText('This job changed in another tab.', {exact: false})).toBeVisible();
  await expect(second.getByLabel('Observation')).toHaveValue('Different observation in tab B');
  await other.getByRole('button', {name: 'Load latest record'}).click();
  await expect(second.getByLabel('Observation')).toHaveValue('Defect observed in tab A');
  await other.getByRole('button', {name: 'Restore draft'}).click();
  await expect(second.getByLabel('Observation')).toHaveValue('Different observation in tab B');
  await page.reload();
  await expect(first.getByLabel('Observation')).toHaveValue('Defect observed in tab A');
});

test('stale handover cannot be accepted after another tab records a failed check', async ({page, context}) => {
  const path = sample + '?lang=en#checks/FK-101';
  await page.goto(path);
  for (const card of await page.locator('.check-card').all()) {
    await card.getByLabel('Status').selectOption('pass');
    await card.getByRole('button', {name: 'Save check'}).click();
    await expect(card.locator('.check-result')).toHaveText('Pass');
  }
  await page.getByRole('link', {name: 'Handover', exact: true}).click();
  await expect(page.getByRole('button', {name: 'Accept work'})).toBeEnabled();

  const other = await context.newPage();
  await other.goto(path);
  const failed = other.locator('.check-card').last();
  await failed.getByLabel('Status').selectOption('fail');
  await failed.getByLabel('Observation').fill('Observed after handover was opened');
  await failed.getByRole('button', {name: 'Save check'}).click();
  await expect(other.getByText(checkedOnDevice)).toBeVisible();

  await page.getByRole('button', {name: 'Accept work'}).click();
  await expect(page.getByText('This job changed in another tab.', {exact: false})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Export CSV'})).toHaveCount(0);
  await page.getByRole('button', {name: 'Load latest record'}).click();
  await expect(page.getByRole('button', {name: 'Accept work'})).toBeDisabled();
  await expect(page.getByText('Resolve all open issues before accepting.')).toBeVisible();
});

test('an inconsistent failed check in local storage cannot be accepted', async ({page}) => {
  await page.goto(sample + '?lang=en#checks/FK-103');
  for (const card of await page.locator('.check-card').all()) {
    await card.getByLabel('Status').selectOption('pass');
    await card.getByRole('button', {name: 'Save check'}).click();
    await expect(card.locator('.check-result')).toHaveText('Pass');
  }
  await page.getByRole('link', {name: 'Handover', exact: true}).click();
  await expect(page.getByRole('button', {name: 'Accept work'})).toBeEnabled();
  await page.evaluate(async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('work-field-kit-demo');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const tx = request.result.transaction('state', 'readwrite');
        const store = tx.objectStore('state');
        const read = store.get('field-kit-demo');
        read.onsuccess = () => {
          const empty = {revision: 0, checks: {}, issues: {}, acceptedAt: null};
          const state = read.result ?? {version: 1, jobs: {'FK-101': empty, 'FK-102': empty, 'FK-103': empty}};
          state.jobs['FK-103'] = {
            ...state.jobs['FK-103'],
            checks: {seal: {result: 'fail', note: ''}, power: {result: 'pass', note: ''}, test: {result: 'pass', note: ''}},
            issues: {},
          };
          store.put(state, 'field-kit-demo');
        };
        tx.oncomplete = () => { request.result.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
  });
  await page.getByRole('button', {name: 'Accept work'}).click();
  await expect(page.getByText('Could not save.', {exact: false})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Export CSV'})).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Local storage is unavailable.', {exact: false})).toBeVisible();
  await expect(page.getByRole('button', {name: 'Accept work'})).toHaveCount(0);
  await expect(page.getByText(checkedOnDevice)).toHaveCount(0);
});

test('stored null and undefined remain corrupt values instead of fresh jobs', async ({page}) => {
  await page.goto(sample + '?lang=en');
  await expect(page.getByRole('heading', {name: 'Field jobs'})).toBeVisible();
  for (const kind of ['null', 'undefined']) {
    await page.evaluate(async kind => new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('work-field-kit-demo');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const tx = request.result.transaction('state', 'readwrite');
        tx.objectStore('state').put(kind === 'null' ? null : undefined, 'field-kit-demo');
        tx.oncomplete = () => { request.result.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    }), kind);
    await page.reload();
    await expect(page.getByText('Local storage is unavailable.', {exact: false})).toBeVisible();
    await expect(page.getByText(checkedOnDevice)).toHaveCount(0);
    await expect(page.getByRole('button', {name: 'Accept work'})).toHaveCount(0);
  }
});

test('a missing offline app asset is repaired online before readiness is shown', async ({page, context, baseURL}) => {
  await page.goto(sample + '?lang=en');
  await expect(page.getByText('Offline ready · v1')).toBeVisible();
  const key = baseURL + sample + 'app.js';
  expect(await page.evaluate(async key => (await caches.open('field-kit:/samples/field-kit/:v1')).delete(key), key)).toBe(true);
  await page.reload();
  await expect(page.getByText('Offline ready · v1')).toBeVisible();
  expect(await page.evaluate(async key => Boolean(await (await caches.open('field-kit:/samples/field-kit/:v1')).match(key)), key)).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', {name: 'Field jobs'})).toBeVisible();
  await page.evaluate(async key => (await caches.open('field-kit:/samples/field-kit/:v1')).delete(key), key);
  const missing = await page.reload();
  expect(missing?.status()).toBe(503);
  await expect(page.getByText('offline files are incomplete', {exact: false})).toBeVisible();
});

test('standalone app installs a waiting update and preserves IndexedDB through a browser restart', async ({}, testInfo) => {
  const fixture = new URL('../../public/samples/field-kit/', import.meta.url);
  const assetCopy = testInfo.outputPath('assets');
  await cp(fixture, assetCopy, {recursive: true});
  const workerPath = join(assetCopy, 'sw.js');
  const initialWorker = await readFile(workerPath, 'utf8');
  const initialVersion = initialWorker.match(/const VERSION = '(\d+)';/)?.[1];
  if (!initialVersion) throw new Error('Field Kit service worker requires a numeric cache version');
  const nextVersion = String(Number(initialVersion) + 1);
  const local = await createFieldKitServer(assetCopy);
  // Chromium nests the IndexedDB and service worker directories under the profile path.
  const temp = await realpath(tmpdir());
  const profile = await realpath(await mkdtemp(join(temp, 'field-kit-profile-')));
  let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  try {
    local.listen(0, '127.0.0.1');
    await once(local, 'listening');
    const address = local.address();
    if (!address || typeof address === 'string') throw new Error('Loopback test server unavailable');
    const entry = 'http://127.0.0.1:' + address.port + sample + '?lang=en#checks/FK-101';
    context = await chromium.launchPersistentContext(profile, {headless: true});
    let page = context.pages()[0];
    await page.goto(entry);
    await expect(page.getByText('Offline ready · v' + initialVersion)).toBeVisible();
    await context.setOffline(true);
    const check = page.locator('.check-card').first();
    await check.getByLabel('Status').selectOption('pass');
    await check.getByLabel('Observation').fill('Persistent profile sample');
    await check.getByRole('button', {name: 'Save check'}).click();
    await expect(page.getByText(checkedOnDevice)).toBeVisible();

    await context.setOffline(false);
    await writeFile(workerPath, initialWorker.replace("const VERSION = '" + initialVersion + "';", "const VERSION = '" + nextVersion + "';"));
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
    await expect(page.getByRole('button', {name: 'Apply update'})).toBeVisible();
    await page.getByRole('button', {name: 'Apply update'}).click();
    await expect(page.getByText('Offline ready · v' + nextVersion)).toBeVisible();
    expect(await page.evaluate(() => caches.keys())).toEqual(['field-kit:' + sample + ':v' + nextVersion]);
    await context.close();
    context = undefined;
    context = await chromium.launchPersistentContext(profile, {headless: true, offline: true});
    page = context.pages()[0];
    const response = await page.goto(entry);
    expect(response?.fromServiceWorker()).toBe(true);
    await expect(page.getByText('Offline', {exact: true})).toBeVisible();
    await expect(page.locator('.check-card').first().getByLabel('Observation')).toHaveValue('Persistent profile sample');
  } finally {
    try {
      await context?.close();
    } finally {
      if (local.listening) await new Promise<void>(resolve => local.close(() => resolve()));
      const currentPath = await realpath(profile);
      if (currentPath === profile && dirname(currentPath) === temp) {
        await rm(currentPath, {recursive: true, maxRetries: 3});
      }
    }
  }
});
