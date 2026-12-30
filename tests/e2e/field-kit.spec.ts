import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { chromium, expect, test, type Page } from '@playwright/test';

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
    await caches.open('field-kit:/samples/field-kit/:v2');
    await caches.open('other-app-evidence');
  });
  const response = await page.goto(sample + '?lang=en');
  expect(response?.headers()['x-robots-tag']).toContain('noindex');
  expect(response?.headers()['x-frame-options']).toBe('DENY');
  await expect(page.getByText('Offline ready · v3')).toBeVisible();
  await expect(page.getByRole('heading', {name: 'Field jobs'})).toBeVisible();
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).map(registration => registration.scope)))
    .toEqual([baseURL + sample]);
  expect(await page.evaluate(async () => (await caches.keys()).sort())).toEqual([
    'field-kit:/samples/field-kit/:v3', 'other-app-evidence',
  ]);
  const keys = await page.evaluate(async () => (await (await caches.open('field-kit:/samples/field-kit/:v3')).keys()).map(request => request.url));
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
  await page.getByText('Wyczyść dane demo', {exact: true}).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', {name: 'Zresetuj demo'}).click();
  await expect(page.getByText('Zresetowano zapisy demo.')).toBeVisible();
  await expect(initialCheck.getByLabel('Status')).toHaveValue('');
  await expect(page.getByText('Gotowe offline · v3')).toBeVisible();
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

test('one tab keeps an unfinished observation through offline navigation, reload and language switching', async ({page, context}, testInfo) => {
  const observation = 'Draft: inspect the replacement seal after the break';
  await page.setViewportSize({width: 390, height: 844});
  await page.goto(sample + '?lang=en#checks/FK-101');
  await expect(page.getByText(/^Offline ready/)).toBeVisible();
  await context.setOffline(true);
  const seal = page.locator('.check-card').first();
  await seal.getByLabel('Status').selectOption('fail');
  await seal.getByLabel('Observation').fill(observation);
  await page.getByRole('link', {name: 'Issues', exact: true}).click();
  await expect(page.getByText('No issues recorded for this job.')).toBeVisible();
  await page.getByRole('link', {name: 'Checks', exact: true}).click();
  await expect(seal.getByLabel('Observation')).toHaveValue(observation, {timeout: 2000});
  expect((await page.reload())?.fromServiceWorker()).toBe(true);
  await expect(seal.getByLabel('Observation')).toHaveValue(observation);
  const label = page.locator('.check-card').nth(1);
  await label.getByLabel('Status').selectOption('pass');
  await label.getByRole('button', {name: 'Save check'}).click();
  await expect(label.locator('.check-result')).toHaveText('Pass');
  await expect(seal.getByLabel('Observation')).toHaveValue(observation);
  await page.getByRole('link', {name: 'PL', exact: true}).click();
  await expect(seal.getByLabel('Obserwacja')).toHaveValue(observation);
  await expect(seal.getByLabel('Status')).toHaveValue('fail');
  await assertWidth(page, 390);
  await page.screenshot({path: testInfo.outputPath('draft-polish-mobile.png'), fullPage: true});

  await page.getByRole('link', {name: 'Zadania', exact: true}).click();
  await page.getByRole('link', {name: /Serwis monitora pokojowego/}).click();
  await page.getByRole('link', {name: 'Kontrole', exact: true}).click();
  await expect(seal.getByLabel('Obserwacja')).toHaveValue('');
  const other = await context.newPage();
  await other.goto(sample + '?lang=en#checks/FK-101');
  await expect(other.locator('.check-card').first().getByLabel('Observation')).toHaveValue('');
  await other.close();

  await page.goto(sample + '?lang=pl#checks/FK-101');
  await page.getByRole('button', {name: 'Odrzuć szkic'}).click();
  await expect(seal.getByLabel('Obserwacja')).toHaveValue('');
  await page.reload();
  await expect(seal.getByLabel('Obserwacja')).toHaveValue('');
});

test('a pending issue edit stays a draft and blocks an otherwise available handover', async ({page}, testInfo) => {
  await page.goto(sample + '?lang=en#checks/FK-101');
  for (const [index, card] of (await page.locator('.check-card').all()).entries()) {
    await card.getByLabel('Status').selectOption(index === 0 ? 'fail' : 'pass');
    if (index === 0) await card.getByLabel('Observation').fill('Synthetic seal discrepancy');
    await card.getByRole('button', {name: 'Save check'}).click();
    await expect(card.locator('.check-result')).toHaveText(index === 0 ? 'Fail' : 'Pass');
  }
  await page.getByRole('link', {name: 'Issues', exact: true}).click();
  const issue = page.locator('.issue-card');
  await issue.getByLabel('Status').selectOption('resolved');
  await issue.getByRole('button', {name: 'Save issue'}).click();
  await expect(issue).toContainText('Resolved · Normal');
  await issue.getByLabel('Severity').selectOption('high');

  await page.getByRole('link', {name: 'Handover', exact: true}).click();
  await expect(page.getByText('Resolved · Normal')).toBeVisible();
  await expect(page.getByRole('button', {name: 'Accept work'})).toBeDisabled({timeout: 2000});
  await page.screenshot({path: testInfo.outputPath('draft-handover-blocked.png'), fullPage: true});
  await page.getByRole('link', {name: 'Review issue drafts'}).click();
  await expect(issue.getByLabel('Severity')).toHaveValue('high');
  await issue.getByRole('button', {name: 'Save issue'}).click();
  await expect(issue).toContainText('Resolved · High');
  await page.getByRole('link', {name: 'Handover', exact: true}).click();
  await page.getByRole('button', {name: 'Accept work'}).click();
  await expect(page.getByRole('button', {name: 'Export JSON'})).toBeVisible();
});

test('unavailable tab storage warns the technician and keeps drafts while navigating in the app', async ({page}) => {
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (this === window.sessionStorage) throw new DOMException('Test quota reached', 'QuotaExceededError');
      setItem.call(this, key, value);
    };
  });
  await page.goto(sample + '?lang=en#checks/FK-101');
  const check = page.locator('.check-card').first();
  await check.getByLabel('Status').selectOption('pass');
  await check.getByLabel('Observation').fill('Held until saved');
  const warning = page.getByText('This tab cannot store drafts.', {exact: false});
  await expect(warning).toBeVisible();
  await page.getByRole('link', {name: 'Issues', exact: true}).click();
  await expect(warning).toBeVisible();
  await page.getByRole('link', {name: 'Checks', exact: true}).click();
  await expect(check.getByLabel('Observation')).toHaveValue('Held until saved');
  await check.getByRole('button', {name: 'Save check'}).click();
  await expect(warning).toBeHidden();
  await page.reload();
  await expect(check.getByLabel('Observation')).toHaveValue('Held until saved');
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
  await other.reload();
  await expect(second.getByLabel('Observation')).toHaveValue('Defect observed in tab A');
  await other.getByRole('button', {name: 'Restore draft'}).click();
  await expect(second.getByLabel('Observation')).toHaveValue('Different observation in tab B');
  await page.reload();
  await expect(first.getByLabel('Observation')).toHaveValue('Defect observed in tab A');
});

test('a different tab’s acceptance leaves its finished record read-only when a draft exists', async ({page, context}) => {
  const path = sample + '?lang=en#checks/FK-101';
  await page.goto(path);
  for (const card of await page.locator('.check-card').all()) {
    await card.getByLabel('Status').selectOption('pass');
    await card.getByRole('button', {name: 'Save check'}).click();
    await expect(card.locator('.check-result')).toHaveText('Pass');
  }
  const other = await context.newPage();
  await other.goto(path);
  await other.locator('.check-card').first().getByLabel('Observation').fill('Uncommitted in a different tab');
  await page.getByRole('link', {name: 'Handover', exact: true}).click();
  await page.getByRole('button', {name: 'Accept work'}).click();
  await expect(page.getByRole('button', {name: 'Export JSON'})).toBeVisible();
  await other.reload();
  await expect(other.getByText('The record is read-only.', {exact: false})).toBeVisible();
  await expect(other.getByLabel('Observation')).toHaveCount(0);
  await expect(other.getByRole('button', {name: 'Restore draft'})).toHaveCount(0);
  await other.getByRole('button', {name: 'Discard draft'}).click();
  await other.getByRole('link', {name: 'Handover', exact: true}).click();
  await expect(other.getByRole('button', {name: 'Export JSON'})).toBeVisible();
  await expect(other.getByText('Uncommitted in a different tab')).toHaveCount(0);
});

const backupPayload = (buffer: Buffer) => ({name: 'field-kit-demo-backup.json', mimeType: 'application/json', buffer});

async function downloadBackup(page: Page) {
  const [backup] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', {name: 'Download backup'}).click(),
  ]);
  expect(backup.suggestedFilename()).toBe('field-kit-demo-backup.json');
  return readFile(await backup.path());
}

test('an offline backup restores saved checks, issues and acceptance in a fresh browser context', async ({page, context, browser}, testInfo) => {
  const en = sample + '?lang=en';
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(en + '#checks/FK-101');
  await expect(page.getByText(/Offline ready · v\d/)).toBeVisible();
  await context.setOffline(true);
  const cards = page.locator('.check-card');
  for (const [index, result] of ['fail', 'pass', 'pass'].entries()) {
    const card = cards.nth(index);
    await card.getByLabel('Status').selectOption(result);
    if (result === 'fail') await card.getByLabel('Observation').fill('Replaced seal · próba ✓');
    await card.getByRole('button', {name: 'Save check'}).click();
    await expect(card.locator('.check-result')).toHaveText(index === 0 ? 'Fail' : 'Pass');
  }
  await page.getByRole('link', {name: 'Issues', exact: true}).click();
  await page.getByLabel('Severity').selectOption('high');
  await page.getByLabel('Status').selectOption('resolved');
  await page.getByRole('button', {name: 'Save issue'}).click();
  await expect(page.getByText(checkedOnDevice)).toBeVisible();
  await page.getByRole('link', {name: 'Handover', exact: true}).click();
  await page.getByRole('button', {name: 'Accept work'}).click();
  await expect(page.getByRole('button', {name: 'Export JSON'})).toBeVisible();
  const acceptedAt = await page.locator('time[datetime]').getAttribute('datetime');

  await page.goto(en + '#checks/FK-102');
  await expect(cards.first().getByLabel('Observation')).toHaveValue('');
  await cards.first().getByLabel('Status').selectOption('pass');
  await cards.first().getByLabel('Observation').fill('Saved monitor check');
  await cards.first().getByRole('button', {name: 'Save check'}).click();
  await expect(cards.first().locator('.check-result')).toHaveText('Pass');
  await cards.first().getByLabel('Observation').fill('Do not copy this draft');
  await page.getByRole('button', {name: 'Local data'}).click();
  await expect(page.getByText('Save or discard this tab’s drafts before restoring.')).toBeVisible();
  await expect(page.getByLabel('Choose backup file')).toBeDisabled();
  const backup = await downloadBackup(page);
  const snapshot = JSON.parse(backup.toString('utf8'));
  expect(snapshot).toMatchObject({demo: true, jobs: {
    'FK-101': {acceptedAt, issues: {seal: {severity: 'high', status: 'resolved'}}},
    'FK-102': {checks: {seal: {note: 'Saved monitor check'}}},
    'FK-103': {checks: {}},
  }});
  expect(backup.toString('utf8')).not.toContain('Do not copy this draft');
  await page.getByRole('link', {name: 'FK-102 · Review checklist drafts'}).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(cards.first().getByLabel('Observation')).toHaveValue('Do not copy this draft');

  const restored = await browser.newContext({baseURL: new URL(page.url()).origin, viewport: {width: 1440, height: 900}});
  try {
    const receiving = await restored.newPage();
    receiving.on('pageerror', error => errors.push(error.message));
    await receiving.goto(en);
    await expect(receiving.getByText(/Offline ready · v\d/)).toBeVisible();
    await restored.setOffline(true);
    await receiving.getByRole('button', {name: 'Local data'}).click();
    const picker = receiving.getByLabel('Choose backup file');
    const confirm = receiving.getByRole('checkbox', {name: 'Replace all saved demo jobs on this device.'});
    const restore = receiving.getByRole('button', {name: 'Restore backup'});
    await picker.setInputFiles(backupPayload(backup));
    await expect(receiving.getByRole('row', {name: /FK-101.*Ready.*Accepted/})).toBeVisible();
    await expect(restore).toBeDisabled();
    await confirm.check();
    await receiving.keyboard.press('Escape');
    await expect(receiving.getByRole('dialog')).not.toBeVisible();

    await receiving.getByRole('button', {name: 'Local data'}).click();
    await picker.setInputFiles(backupPayload(backup));
    await expect(confirm).not.toBeChecked();
    await expect(restore).toBeDisabled();
    await receiving.screenshot({path: testInfo.outputPath('offline-backup-preview-en.png')});
    await confirm.check();
    await restore.click();
    await expect(receiving.getByText('Saved demo jobs restored.')).toBeVisible();
    await expect(receiving.getByRole('dialog')).not.toBeVisible();
    expect((await receiving.reload())?.fromServiceWorker()).toBe(true);
    await receiving.goto(en + '#handover/FK-101');
    await expect(receiving.getByRole('button', {name: 'Export JSON'})).toBeVisible();
    await expect(receiving.getByText('Replaced seal · próba ✓', {exact: true}).first()).toBeVisible();
    await expect(receiving.locator('time[datetime]')).toHaveAttribute('datetime', acceptedAt!);
    await receiving.goto(en + '#checks/FK-102');
    await expect(receiving.locator('.check-card').first().getByLabel('Observation')).toHaveValue('Saved monitor check');
    expect(errors).toEqual([]);
  } finally {
    await restored.close();
  }
});

test('an invalid or stale restore leaves every saved job intact', async ({page, context}) => {
  const en = sample + '?lang=en';
  await page.goto(en + '#checks/FK-103');
  const first = page.locator('.check-card').first();
  await first.getByLabel('Status').selectOption('pass');
  await first.getByLabel('Observation').fill('Unrelated saved job');
  await first.getByRole('button', {name: 'Save check'}).click();
  await expect(first.locator('.check-result')).toHaveText('Pass');
  await page.getByRole('button', {name: 'Local data'}).click();
  const valid = await downloadBackup(page);
  const picker = page.getByLabel('Choose backup file');
  const restore = page.getByRole('button', {name: 'Restore backup'});
  const confirm = page.getByRole('checkbox', {name: 'Replace all saved demo jobs on this device.'});
  await picker.setInputFiles(backupPayload(valid));
  await confirm.check();
  const bad = JSON.parse(valid.toString());
  delete bad.jobs['FK-102'];
  bad.jobs['FK-103'].checks.seal.note = 'Must never reach IndexedDB';
  await picker.setInputFiles(backupPayload(Buffer.from(JSON.stringify(bad))));
  await expect(page.getByText('Choose a valid Field Kit demo backup.')).toBeVisible();
  await expect(restore).not.toBeVisible();
  await picker.setInputFiles(backupPayload(Buffer.alloc(32769, ' ')));
  await expect(page.getByText('The backup file exceeds 32 KB.')).toBeVisible();
  await expect(restore).not.toBeVisible();
  for (const character of ['\r', '\n', '\u0000']) {
    const incompatible = JSON.parse(valid.toString());
    incompatible.jobs['FK-103'].checks.seal.note = 'First' + character + 'second';
    await picker.setInputFiles(backupPayload(Buffer.from(JSON.stringify(incompatible))));
    await expect(page.getByText('Backup notes must fit on one line and contain no null characters.')).toBeVisible();
    await expect(restore).not.toBeVisible();
  }
  expect(await downloadBackup(page)).toEqual(valid);
  await page.keyboard.press('Escape');

  const other = await context.newPage();
  await other.goto(en + '#checks/FK-101');
  for (const card of await other.locator('.check-card').all()) {
    await card.getByLabel('Status').selectOption('pass');
    await card.getByRole('button', {name: 'Save check'}).click();
    await expect(card.locator('.check-result')).toHaveText('Pass');
  }
  await other.getByRole('link', {name: 'Handover', exact: true}).click();
  await page.getByRole('button', {name: 'Local data'}).click();
  await picker.setInputFiles(backupPayload(valid));
  await expect(page.getByRole('row', {name: /FK-101.*In progress.*Ready/})).toBeVisible();
  await other.getByRole('button', {name: 'Accept work'}).click();
  await expect(other.getByRole('button', {name: 'Export JSON'})).toBeVisible();
  const acceptedAt = await other.locator('time[datetime]').getAttribute('datetime');
  await confirm.check();
  await restore.click();
  await expect(page.getByText('Saved jobs changed in another tab. Choose the backup again to review the latest records.')).toBeVisible();
  await expect(restore).not.toBeVisible();
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(first.getByLabel('Observation')).toHaveValue('Unrelated saved job');
  await page.goto(en + '#handover/FK-101');
  await expect(page.locator('time[datetime]')).toHaveAttribute('datetime', acceptedAt!);
  await expect(page.getByRole('button', {name: 'Export JSON'})).toBeVisible();

  await other.goto(en + '#checks/FK-102');
  const otherNote = other.locator('.check-card').first().getByLabel('Observation');
  await otherNote.fill('Different tab’s pending monitor note');
  await page.getByRole('button', {name: 'Local data'}).click();
  await picker.setInputFiles(backupPayload(valid));
  await expect(page.getByRole('row', {name: /FK-101.*Accepted.*Ready/})).toBeVisible();
  await expect(page.getByText('The file replaces all saved jobs, including accepted handovers.', {exact: false})).toBeVisible();
  await expect(restore).toBeDisabled();
  await confirm.check();
  await restore.click();
  await expect(page.getByText('Saved demo jobs restored.')).toBeVisible();
  await expect(page.getByRole('button', {name: 'Export JSON'})).toHaveCount(0);
  await other.reload();
  await expect(otherNote).toHaveValue('');
  await expect(other.getByText('The saved job changed. Review it before restoring your draft.')).toBeVisible();
  await other.getByRole('button', {name: 'Restore draft'}).click();
  await expect(otherNote).toHaveValue('Different tab’s pending monitor note');
});

test('backup review stays usable with keyboard controls at 320, 390 and 1440 pixels in Polish and English', async ({page}, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(sample + '?lang=en');
  await page.getByRole('button', {name: 'Local data'}).click();
  const backup = await downloadBackup(page);
  await page.keyboard.press('Escape');
  const locales = [
    ['pl', 'Dane lokalne', 'Zamknij', 'Wybierz plik kopii zapasowej', 'Zastąp wszystkie zapisane zadania demo na tym urządzeniu.', 'Przywróć kopię zapasową'],
    ['en', 'Local data', 'Close', 'Choose backup file', 'Replace all saved demo jobs on this device.', 'Restore backup'],
  ];
  for (const [locale, open, close, choose, confirm, restore] of locales) {
    await page.goto(sample + '?lang=' + locale);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    for (const width of [320, 390, 1440]) {
      await test.step(locale + ' at ' + width + ' px', async () => {
        await page.setViewportSize({width, height: width === 320 ? 740 : 900});
        const trigger = page.getByRole('button', {name: open});
        await trigger.focus();
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByRole('button', {name: close})).toBeFocused();
        await dialog.getByLabel(choose).setInputFiles(backupPayload(backup));
        const checkbox = dialog.getByRole('checkbox', {name: confirm});
        const action = dialog.getByRole('button', {name: restore});
        await expect(action).toBeDisabled();
        await assertWidth(page, width);
        expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await checkbox.focus();
        await page.keyboard.press('Space');
        await expect(action).toBeEnabled();
        await page.keyboard.press('Tab');
        await expect(action).toBeFocused();
        await page.screenshot({path: testInfo.outputPath('backup-' + locale + '-' + width + '.png')});
        await page.keyboard.press('Escape');
        await expect(dialog).not.toBeVisible();
        await expect(trigger).toBeFocused();
      });
    }
  }
  expect(errors).toEqual([]);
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
  await expect(page.getByText('Offline ready · v3')).toBeVisible();
  const key = baseURL + sample + 'app.js';
  expect(await page.evaluate(async key => (await caches.open('field-kit:/samples/field-kit/:v3')).delete(key), key)).toBe(true);
  await page.reload();
  await expect(page.getByText('Offline ready · v3')).toBeVisible();
  expect(await page.evaluate(async key => Boolean(await (await caches.open('field-kit:/samples/field-kit/:v3')).match(key)), key)).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', {name: 'Field jobs'})).toBeVisible();
  await page.evaluate(async key => (await caches.open('field-kit:/samples/field-kit/:v3')).delete(key), key);
  const missing = await page.reload();
  expect(missing?.status()).toBe(503);
  await expect(page.getByText('offline files are incomplete', {exact: false})).toBeVisible();
});

test('standalone app installs a waiting update and preserves IndexedDB through a browser restart', async () => {
  const contentTypes = new Map([
    ['index.html', 'text/html'], ['app.js', 'text/javascript'], ['copy.js', 'text/javascript'],
    ['model.js', 'text/javascript'], ['storage.js', 'text/javascript'], ['sw.js', 'text/javascript'],
    ['field-kit.css', 'text/css'], ['manifest.webmanifest', 'application/manifest+json'],
    ['icon-192.png', 'image/png'], ['icon-512.png', 'image/png'],
  ]);
  const fixture = new URL('../../public/samples/field-kit/', import.meta.url);
  let version = '3';
  const local = createServer(async (request, response) => {
    const url = new URL(request.url!, 'http://localhost');
    const filename = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const type = contentTypes.get(filename);
    if (!type) { response.writeHead(404).end(); return; }
    const bytes = await readFile(new URL(filename, fixture));
    response.writeHead(200, {'Content-Type': type, 'Cache-Control': 'no-cache'});
    response.end(filename === 'sw.js' ? bytes.toString().replace(/const VERSION = '\d+';/, "const VERSION = '" + version + "';") : bytes);
  });
  const temp = await realpath(tmpdir());
  const profile = await mkdtemp(join(temp, 'field-kit-profile-'));
  let context: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      local.on('error', reject);
      local.listen(0, '127.0.0.1', resolve);
    });
    const address = local.address();
    if (!address || typeof address === 'string') throw new Error('Loopback test server unavailable');
    const entry = 'http://127.0.0.1:' + address.port + '/?lang=en#checks/FK-101';
    context = await chromium.launchPersistentContext(profile, {headless: true});
    let page = context.pages()[0];
    await page.goto(entry);
    await expect(page.getByText('Offline ready · v3')).toBeVisible();
    await context.setOffline(true);
    const check = page.locator('.check-card').first();
    await check.getByLabel('Status').selectOption('pass');
    await check.getByLabel('Observation').fill('Persistent profile sample');
    await check.getByRole('button', {name: 'Save check'}).click();
    await expect(page.getByText(checkedOnDevice)).toBeVisible();
    await check.getByLabel('Observation').fill('Draft held through update');

    await context.setOffline(false);
    version = '4';
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
    await expect(page.getByRole('button', {name: 'Apply update'})).toBeVisible();
    await page.getByRole('button', {name: 'Apply update'}).click();
    await expect(page.getByText('Offline ready · v4')).toBeVisible();
    await expect(check.getByLabel('Observation')).toHaveValue('Draft held through update');
    expect(await page.evaluate(() => caches.keys())).toEqual(['field-kit:/:v4']);
    await context.close();
    context = await chromium.launchPersistentContext(profile, {headless: true, offline: true});
    page = await context.newPage();
    const response = await page.goto(entry);
    expect(response?.fromServiceWorker()).toBe(true);
    await expect(page.getByText('Offline', {exact: true})).toBeVisible();
    await expect(page.locator('.check-card').first().getByLabel('Observation')).toHaveValue('Persistent profile sample');
  } finally {
    await context?.close();
    await new Promise<void>(resolve => local.close(() => resolve()));
    const resolved = await realpath(profile);
    if (dirname(resolved) === temp && basename(resolved).startsWith('field-kit-profile-')) {
      await rm(resolved, {recursive: true, force: true, maxRetries: 3});
    }
  }
});
