import { copy } from './copy.js';
import { acceptanceBlock, applyAction, attemptState, CHECKS, createBackup, filterJobs, JOBS, MAX_BACKUP_BYTES, MAX_NOTE,
  parseBackup, replaceWithBackup, reportCsv, reportFor, resetState, SEVERITIES } from './model.js';
import { DRAFT_STAGES, openFieldDrafts, openFieldStore, stageHash as link } from './storage.js';

const byId = id => document.getElementById(id);
const app = byId('app');
const nav = byId('app-nav');
const settings = byId('settings');
const recovery = byId('recovery');
const stages = ['jobs', 'brief', 'checks', 'issues', 'handover'];
const marks = ['▤', '◇', '✓', '!', '▱'];
const allowed = new URLSearchParams(location.search).get('lang');
const locale = ['en', 'pl'].includes(allowed) ? allowed : navigator.language.startsWith('pl') ? 'pl' : 'en';
const c = copy[locale];
const esc = value => String(value).replace(/[&<>"']/g, sign => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[sign]));
const selected = (value, actual) => value === actual ? ' selected' : '';
const getOption = (code, text, value) => '<option value="' + code + '"' + selected(value, code) + '>' + esc(text) + '</option>';
const datetime = new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeStyle: 'short'});
const plural = new Intl.PluralRules(locale);

let store;
let state;
let saving = false;
let statusFilter = 'all';
let search = '';
let appVersion;
let registration;
let offlineFailed = false;
let applyingUpdate = false;
let installPrompt;
let conflict;
let submitting;
let backupPreview;
const tabDrafts = openFieldDrafts();
const drafts = tabDrafts.entries;
const draftStagesFor = job => DRAFT_STAGES.filter(stage => drafts[link(stage, job)]);
const draftAtRisk = () => !tabDrafts.persisted && Object.keys(drafts).length > 0;

function route() {
  const [stage, id] = location.hash.slice(1).split('/');
  return {
    stage: stages.includes(stage) ? stage : 'jobs',
    fixture: JOBS.find(job => job.id === id) ?? JOBS[0],
  };
}

function badge(status) {
  return '<span class="badge" data-status="' + status + '">' + c.statuses[status] + '</span>';
}

function heading(kicker, title, lead, aside = '') {
  return '<header class="view-head"><div><p class="eyebrow">' + esc(kicker) + '</p><h1 tabindex="-1">' + esc(title) +
    '</h1><p class="lead">' + esc(lead) + '</p></div>' + aside + '</header>';
}

function renderJobs() {
  const jobs = filterJobs(state, statusFilter, search, locale);
  const counts = Object.keys(c.statuses).map(status => {
    const count = filterJobs(state, status, '', locale).length;
    return '<div><dt>' + c.statuses[status] + '</dt><dd>' + count + '</dd></div>';
  }).join('');
  const rows = jobs.map(item => {
    const [title, site] = item[locale];
    return '<li><a href="' + link('brief', item.id) + '" class="job-row"><span class="job-identity"><small>' + item.id + ' · ' + item.asset +
      '</small><strong>' + esc(title) + '</strong><span>' + esc(site) + '</span></span><time>' + item.time + '</time>' +
      badge(attemptState(state.jobs[item.id])) + '<span class="arrow" aria-hidden="true">→</span></a></li>';
  }).join('');
  return heading(c.name, c.readyTitle, c.readySummary) +
    '<dl class="overview">' + counts + '</dl><section class="list-panel"><form id="filters" class="filters">' +
    '<label>' + c.search + '<input type="search" name="search" maxlength="80" value="' + esc(search) + '"></label>' +
    '<label>' + c.status + '<select name="state">' + Object.entries(c.statuses).map(([code, value]) => getOption(code, value, statusFilter)).join('') +
    '</select></label><button type="submit">' + c.apply + '</button></form><p class="search-count" role="status">' + jobs.length + ' ' +
      (c.count[plural.select(jobs.length)] ?? c.count.other) + '</p>' +
    (rows ? '<ul class="job-list">' + rows + '</ul>' : '<p class="empty">' + c.noJobs + '</p>') + '</section>';
}

function renderBrief(fixture, job) {
  const [title, site, brief, materials] = fixture[locale];
  return heading(fixture.id + ' · ' + c.brief, title, brief, badge(attemptState(job))) +
    '<div class="brief-grid"><section class="panel asset-panel"><h2>' + c.scope + '</h2><dl class="asset-facts">' +
    [[c.asset, fixture.asset], [c.location, site], [c.time, fixture.time], [c.severity, c.priority[fixture.severity]]]
      .map(([label, value]) => '<div><dt>' + label + '</dt><dd>' + esc(value) + '</dd></div>').join('') +
    '</dl><a class="button primary" href="' + link('checks', fixture.id) + '">' + c.start + ' →</a></section>' +
    '<section class="panel materials"><h2>' + c.materials + '</h2><p>' + c.kit + '</p><ul>' +
    materials.map(item => '<li>' + esc(item) + '</li>').join('') + '</ul></section></div>';
}

function renderChecks(fixture, job) {
  return heading(fixture.id + ' · ' + fixture.asset, c.checksTitle, c.checksIntro, badge(attemptState(job))) +
    (job.acceptedAt ? '<p class="notice">' + c.closed + '</p>' : '') + '<div class="check-list">' + CHECKS.map(check => {
      const current = job.checks[check.id];
      const note = current?.note ?? '';
      const summary = current ? c[current.result] : c.unmarked;
      return '<article class="check-card" data-result="' + esc(current?.result ?? 'none') + '"><header><div><p class="eyebrow">' + c.required +
        '</p><h2>' + check[locale] + '</h2></div><strong class="check-result">' + summary + '</strong></header>' +
        (job.acceptedAt ? (note ? '<p class="record-note">' + esc(note) + '</p>' : '') :
          '<form class="check-form" data-action="check" data-item="' + check.id + '"><label>' + c.status +
          '<select name="result" required><option value=""' + selected('', current?.result ?? '') + ' disabled>' + c.unmarked + '</option>' +
          getOption('pass', c.pass, current?.result) + getOption('fail', c.fail, current?.result) +
          '</select></label><label>' + c.noteLabel + '<input name="note" maxlength="' + MAX_NOTE + '" value="' + esc(note) +
          '" aria-describedby="hint-' + check.id + '"><small id="hint-' + check.id + '">' + c.noteHint + '</small></label>' +
          '<button type="submit">' + c.saveCheck + '</button></form>') + '</article>';
    }).join('') + '</div>';
}

function renderIssues(fixture, job) {
  const issues = CHECKS.filter(check => Object.hasOwn(job.issues, check.id));
  const rows = issues.map(check => {
    const issue = job.issues[check.id];
    return '<article class="issue-card" data-severity="' + esc(issue.severity) + '"><div><h2>' + check[locale] + '</h2><p class="record-note">' +
      esc(issue.note) + '</p><span class="badge">' + c[issue.status] + ' · ' + c.priority[issue.severity] + '</span></div>' +
      (job.acceptedAt ? '' : '<form class="issue-form" data-action="issue" data-item="' + check.id + '"><label>' + c.severity +
        '<select name="severity">' + SEVERITIES.map(severity => getOption(severity, c.priority[severity], issue.severity)).join('') +
        '</select></label><label>' + c.status + '<select name="status">' + getOption('open', c.open, issue.status) +
        getOption('resolved', c.resolved, issue.status) + '</select></label><button type="submit">' + c.saveIssue + '</button></form>') + '</article>';
  }).join('');
  return heading(fixture.id + ' · ' + fixture.asset, c.issuesTitle, c.issuesIntro, badge(attemptState(job))) +
    (rows ? '<div class="issue-list">' + rows + '</div>' : '<p class="panel empty">' + c.emptyIssues + '</p>');
}

function renderHandover(fixture, job) {
  const blocked = acceptanceBlock(job);
  const pending = draftStagesFor(fixture.id);
  const draftReview = pending.length ? '<div class="notice"><p>' + c.draftBeforeHandover + '</p><ul>' + pending.map(stage =>
    '<li><a href="' + link(stage, fixture.id) + '">' + c.draftReview[stage] + '</a></li>').join('') + '</ul></div>' : '';
  const rows = CHECKS.map(check => {
    const recorded = job.checks[check.id];
    return '<li><strong>' + check[locale] + '</strong><span>' + (recorded ? c[recorded.result] : c.unmarked) + '</span>' +
      (recorded?.note ? '<p class="record-note">' + esc(recorded.note) + '</p>' : '') + '</li>';
  }).join('');
  const issues = CHECKS.filter(check => Object.hasOwn(job.issues, check.id)).map(check => {
    const issue = job.issues[check.id];
    return '<li><strong>' + check[locale] + '</strong><span>' + c[issue.status] + ' · ' + c.priority[issue.severity] +
      '</span><p class="record-note">' + esc(issue.note) + '</p></li>';
  }).join('');
  return heading(fixture.id + ' · ' + fixture.asset, c.handover, fixture[locale][0], badge(attemptState(job))) +
    '<div class="handover-grid"><section class="panel protocol"><p class="eyebrow">' + c.disclaimer + '</p><h2>' + c.both +
    '</h2><ul>' + rows + '</ul>' + (issues ? '<h2>' + c.issuesTitle + '</h2><ul>' + issues + '</ul>' : '') +
    '</section><aside class="panel decision"><h2>' + c.nav[4] + '</h2><p>' + (job.acceptedAt ? c.acceptedIntro : c.handoverIntro) +
    '</p><dl class="asset-facts"><div><dt>' + c.checkCount +
    '</dt><dd>' + Object.keys(job.checks).length + ' / ' + CHECKS.length + '</dd></div><div><dt>' + c.issueCount +
    '</dt><dd>' + Object.values(job.issues).filter(issue => issue.status === 'open').length + '</dd></div></dl>' +
    (job.acceptedAt ? '<p>' + c.acceptedAt + ' <time datetime="' + esc(job.acceptedAt) + '">' + datetime.format(new Date(job.acceptedAt)) +
      '</time></p><div class="exports"><button type="button" class="primary" data-export="csv">' + c.csv + '</button><button type="button" data-export="json">' +
      c.json + '</button><button type="button" data-export="print">' + c.print + '</button></div>' :
      (blocked || !pending.length ? '<p class="notice">' + (blocked ? c[blocked] : c.notAccepted) + '</p>' : '') + draftReview +
      '<form data-action="accept"><button class="primary" type="submit"' +
      (blocked || pending.length ? ' disabled' : '') + '>' + c.accept + '</button></form>') + '</aside></div>';
}

const renderers = {jobs: renderJobs, brief: renderBrief, checks: renderChecks, issues: renderIssues, handover: renderHandover};

function renderView(moveFocus = false) {
  if (!state) return;
  const {stage, fixture} = route();
  const job = state.jobs[fixture.id];
  nav.innerHTML = stages.map((candidate, index) => '<a href="' + link(candidate, fixture.id) + '"' +
    (stage === candidate ? ' aria-current="page"' : '') + '><span aria-hidden="true">' + marks[index] + '</span>' + c.nav[index] + '</a>').join('');
  app.dataset.view = stage;
  app.dataset.job = fixture.id;
  app.dataset.revision = String(job.revision);
  app.innerHTML = renderers[stage](fixture, job);
  const path = link(stage, fixture.id);
  const draft = drafts[path];
  if (draft?.revision === job.revision) fillDrafts(draft.forms);
  for (const form of app.querySelectorAll('form[data-item]')) {
    if ((draft && draft.revision !== job.revision) ||
        (submitting?.path === path && submitting.item === form.dataset.item)) setFormDisabled(form, true);
  }
  renderRecovery();
  if (moveFocus) {
    app.querySelector('h1').focus({preventScroll: true});
    window.scrollTo(0, 0);
  }
}

function feedback(message, error = false) {
  const element = byId('save-status');
  element.textContent = message;
  element.dataset.error = String(error);
}

async function write(change, message = c.saved, onConflict, showStatus = feedback) {
  if (saving || !store) return false;
  saving = true;
  refreshChrome();
  showStatus(c.saving);
  try {
    state = await store.update(change);
    if (message) showStatus(message);
    return true;
  } catch (error) {
    if (error?.message === 'conflict') onConflict?.();
    const knownError = ['checks', 'issues', 'closed', 'note', 'invalid', 'conflict', 'backupConflict', 'backupInvalid', 'backupNote'].includes(error?.message);
    showStatus(knownError ? c[error.message] : c.storage, true);
    return false;
  } finally {
    saving = false;
    refreshChrome();
  }
}

function renderRecovery() {
  const {job, view, revision} = app.dataset;
  const path = link(view, job);
  const draft = drafts[path];
  const stale = draft && draft.revision !== Number(revision);
  const canRestore = stale && Object.keys(draft.forms).every(item => app.querySelector('form[data-item="' + item + '"]'));
  const reload = conflict === path;
  const button = (action, label) => '<button type="button" data-draft="' + action + '">' + label + '</button>';
  const atRisk = draftAtRisk();
  const warning = atRisk ? '<p role="status">' + c.draftStorage + '</p>' : '';
  const draftMessage = stale ? (canRestore ? c.draftStale : c.draftLocked) : draft && !atRisk ? c.draftHeld : '';
  const actions = (reload ? button('reload', c.reloadRecord) : canRestore ? button('restore', c.restoreDraft) : '') +
    (draft ? button('discard', c.discardDraft) : '');
  const markup = warning + (draftMessage ? '<p>' + draftMessage + '</p>' : '') +
    (actions ? '<div class="draft-actions">' + actions + '</div>' : '');
  recovery.hidden = !markup;
  if (recovery.innerHTML !== markup) recovery.innerHTML = markup;
}

function collectDrafts() {
  return Object.fromEntries([...app.querySelectorAll('form[data-item]')].flatMap(form => {
    const changed = [...form.elements].filter(control => {
      if (control instanceof HTMLInputElement) return control.value !== control.defaultValue;
      if (control instanceof HTMLSelectElement) {
        const original = [...control.options].find(option => option.defaultSelected) ?? control.options[0];
        return control.value !== original?.value;
      }
      return false;
    }).map(control => [control.name, control.value]);
    return changed.length ? [[form.dataset.item, Object.fromEntries(changed)]] : [];
  }));
}

function fillDrafts(drafts) {
  for (const [draftId, fields] of Object.entries(drafts)) {
    const form = app.querySelector('form[data-item="' + draftId + '"]');
    for (const [name, value] of Object.entries(fields)) if (form?.elements.namedItem(name)) form.elements.namedItem(name).value = value;
  }
}

function setFormDisabled(form, disabled) {
  for (const element of form.elements) element.disabled = disabled;
}

function rememberVisibleDraft() {
  const {job, view, revision} = app.dataset;
  if (!DRAFT_STAGES.includes(view) || state.jobs[job].acceptedAt) return;
  const path = link(view, job);
  const base = Number(revision);
  if (drafts[path] && drafts[path].revision !== base) return;
  const forms = collectDrafts();
  if (Object.keys(forms).length) drafts[path] = {revision: base, forms};
  else delete drafts[path];
  tabDrafts.persist();
  renderRecovery();
  refreshChrome();
}

app.addEventListener('input', event => {
  if (event.target.closest('form[data-item]')) rememberVisibleDraft();
});

recovery.addEventListener('click', async event => {
  const action = event.target.closest('button')?.dataset.draft;
  if (!action || saving) return;
  const path = link(app.dataset.view, app.dataset.job);
  if (action === 'restore' || action === 'discard') {
    if (action === 'restore') {
      drafts[path].revision = Number(app.dataset.revision);
      renderView();
      rememberVisibleDraft();
      feedback(c.draftReady);
    } else {
      delete drafts[path];
      tabDrafts.persist();
      renderView();
      refreshChrome();
      feedback(c.draftDiscarded);
    }
    app.querySelector('h1')?.focus();
    return;
  }
  saving = true;
  refreshChrome();
  try {
    state = await store.load();
    conflict = undefined;
    feedback(c.loadedRecord);
    renderView();
    (recovery.querySelector('button') ?? app.querySelector('h1'))?.focus();
  } catch {
    feedback(c.storageRead, true);
  } finally {
    saving = false;
    refreshChrome();
  }
});

app.addEventListener('submit', async event => {
  event.preventDefault();
  if (!state || saving) return;
  const form = event.target;
  const values = Object.fromEntries(new FormData(form));
  if (form.id === 'filters') {
    search = values.search;
    statusFilter = values.state;
    renderView();
    byId('filters').querySelector('button').focus();
    return;
  }
  const {view: stage, job, revision} = app.dataset;
  const type = form.dataset.action;
  const item = form.dataset.item;
  const path = link(stage, job);
  if (type === 'accept' && draftStagesFor(job).length) {
    feedback(c.draftBeforeHandover, true);
    return;
  }
  if (item) rememberVisibleDraft();
  submitting = {path, item};
  setFormDisabled(form, true);
  const saved = await write(current => applyAction(current, {
    ...values, type, job, expectedRevision: Number(revision), checkId: item, issueId: item, at: new Date().toISOString(),
  }), c.saved, () => {
    conflict = path;
    renderRecovery();
  });
  submitting = undefined;
  if (!saved) {
    if (form.isConnected) {
      setFormDisabled(form, false);
      form.querySelector('button').focus();
    } else renderView();
    return;
  }
  const unchangedView = form.isConnected && app.dataset.view === stage && app.dataset.job === job;
  const draft = drafts[path];
  if (draft) {
    delete draft.forms[item];
    if (Object.keys(draft.forms).length) draft.revision = state.jobs[job].revision;
    else delete drafts[path];
    tabDrafts.persist();
  }
  if (conflict === path) conflict = undefined;
  renderView();
  refreshChrome();
  if (unchangedView) (app.querySelector('form[data-item="' + item + '"] button') ?? app.querySelector('h1')).focus();
});

function downloadFile(contents, type, filename) {
  const url = URL.createObjectURL(new Blob([contents], {type}));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

app.addEventListener('click', event => {
  const format = event.target.closest('button[data-export]')?.dataset.export;
  if (!format) return;
  try {
    const report = reportFor(state, app.dataset.job, locale);
    if (format === 'print') return window.print();
    const csv = format === 'csv';
    downloadFile(csv ? '\uFEFF' + reportCsv(report) : JSON.stringify(report, null, 2),
      csv ? 'text/csv;charset=utf-8' : 'application/json', report.jobId + '-demo.' + format);
  } catch {
    feedback(c.notAccepted, true);
  }
});

function refreshChrome() {
  const online = String(navigator.onLine);
  const network = byId('network');
  if (network.dataset.online !== online) {
    network.textContent = navigator.onLine ? c.online : c.offline;
    network.dataset.online = online;
  }
  byId('update').hidden = !registration?.waiting;
  byId('update').disabled = saving || draftAtRisk();
  byId('local-info').disabled = saving;
  const cacheState = byId('cache-state');
  const cacheMessage = registration?.waiting ? c.updateReady :
    appVersion ? c.cacheReady + appVersion : offlineFailed ? c.cacheFailed : c.cacheWait;
  if (cacheState.textContent !== cacheMessage) cacheState.textContent = cacheMessage;
}

function readCacheVersion() {
  if (!navigator.serviceWorker.controller) return;
  const channel = new MessageChannel();
  channel.port1.onmessage = event => {
    appVersion = event.data;
    offlineFailed = appVersion === null;
    channel.port1.close();
    refreshChrome();
  };
  navigator.serviceWorker.controller.postMessage('field-kit-version', [channel.port2]);
}

async function setupOffline() {
  if (!('serviceWorker' in navigator)) {
    offlineFailed = true;
    refreshChrome();
    return;
  }
  try {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (applyingUpdate) location.reload();
      else readCacheVersion();
    });
    registration = await navigator.serviceWorker.register('./sw.js', {scope: './', updateViaCache: 'none'});
    const watch = worker => worker?.addEventListener('statechange', () => {
      if (worker.state === 'redundant' && !appVersion) offlineFailed = true;
      refreshChrome();
    });
    watch(registration.installing);
    registration.addEventListener('updatefound', () => watch(registration.installing));
    refreshChrome();
    readCacheVersion();
  } catch {
    offlineFailed = true;
    refreshChrome();
  }
}

document.documentElement.lang = locale;
document.title = 'Field Kit · ' + c.name;
byId('brand-note').textContent = c.name;
byId('rail-foot').textContent = c.rail;
byId('skip').textContent = c.skip;
byId('skip').hidden = false;
byId('skip').addEventListener('click', event => { event.preventDefault(); app.focus(); });
nav.setAttribute('aria-label', c.navLabel);
byId('language').setAttribute('aria-label', c.language);
byId('language').innerHTML = ['pl', 'en'].map(lang =>
  '<a href="?lang=' + lang + '" hreflang="' + lang + '"' + (locale === lang ? ' aria-current="true"' : '') + '>' + lang.toUpperCase() + '</a>').join('');
byId('language').hidden = false;
byId('update').textContent = c.update;
byId('install').textContent = c.install;
byId('local-info').textContent = c.local;

byId('update').addEventListener('click', () => {
  if (!saving && !draftAtRisk() && registration?.waiting) {
    applyingUpdate = true;
    registration.waiting.postMessage('field-kit-activate');
  }
});
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  installPrompt = event;
  byId('install').hidden = false;
});
byId('install').addEventListener('click', async () => {
  const prompt = installPrompt;
  installPrompt = undefined;
  byId('install').hidden = true;
  await prompt?.prompt();
});
window.addEventListener('appinstalled', () => { byId('install').hidden = true; });
window.addEventListener('online', refreshChrome);
window.addEventListener('offline', refreshChrome);
window.addEventListener('hashchange', () => {
  feedback('');
  renderView(true);
});
window.addEventListener('beforeunload', event => {
  if (saving || draftAtRisk()) {
    event.preventDefault();
    event.returnValue = true;
  }
});
byId('language').addEventListener('click', event => {
  const anchor = event.target.closest('a');
  if (anchor) anchor.hash = location.hash;
});

function reviewDraftLinks() {
  return JOBS.flatMap(({id}) => draftStagesFor(id).map(stage =>
    '<li><a href="' + link(stage, id) + '" data-close>' + id + ' · ' + c.draftReview[stage] + '</a></li>')).join('');
}

byId('local-info').addEventListener('click', () => {
  if (saving || settings.open) return;
  rememberVisibleDraft();
  backupPreview = undefined;
  const review = reviewDraftLinks();
  settings.innerHTML = `<div class="dialog-body">
    <header class="dialog-heading"><h2 id="local-title">${c.settingsTitle}</h2><button type="button" data-close>${c.close}</button></header>
    <p>${c.settingsBody}</p>
    <section class="settings-section" aria-labelledby="backup-title">
      <h3 id="backup-title">${c.backupTitle}</h3><p>${c.backupBody}</p>
      <button type="button" id="backup-download">${c.backupDownload}</button>
      <form id="restore-form">
        <label for="backup-file">${c.backupFile}</label>
        <input id="backup-file" type="file" accept=".json,application/json"${review ? ' disabled aria-describedby="backup-drafts"' : ''}>
        ${review ? `<p id="backup-drafts">${c.backupDrafts}</p><ul class="draft-links">${review}</ul>` : ''}
        <fieldset id="restore-preview" hidden disabled>
          <legend>${c.backupReview}</legend>
          <table id="backup-jobs"></table>
          <p>${c.backupWarning}</p>
          <label class="confirm"><input id="backup-confirm" type="checkbox" required>${c.backupConfirm}</label>
          <button type="submit" id="backup-restore" disabled>${c.backupRestore}</button>
        </fieldset>
      </form>
      <p class="save-status" id="backup-status" role="status"></p>
    </section>
    <details class="settings-section"><summary>${c.resetTitle}</summary><p>${c.resetIntro}</p>
      <form id="reset-form"><label class="confirm"><input type="checkbox" required>${c.resetCheck}</label>
        <div class="dialog-actions"><button type="submit">${c.reset}</button></div>
        <p role="status" id="reset-status"></p>
      </form>
    </details>
  </div>`;
  settings.setAttribute('aria-labelledby', 'local-title');
  settings.showModal();
  settings.querySelector('[data-close]').focus();
});

function backupStatus(message, error = false) {
  const status = byId('backup-status');
  status.textContent = message;
  status.dataset.error = String(error);
}

function clearBackupPreview() {
  backupPreview = undefined;
  byId('restore-preview').hidden = true;
  byId('restore-preview').disabled = true;
  byId('backup-confirm').checked = false;
  byId('backup-restore').disabled = true;
  byId('backup-jobs').replaceChildren();
}

function jobPreview(job) {
  return badge(attemptState(job)) + (job.acceptedAt ?
    '<time datetime="' + esc(job.acceptedAt) + '">' + esc(datetime.format(new Date(job.acceptedAt))) + '</time>' : '');
}

async function previewBackup(input) {
  clearBackupPreview();
  backupStatus('');
  const file = input.files[0];
  if (!file) return;
  const stillSelected = () => settings.open && input.isConnected && input.files[0] === file;
  const reject = message => {
    if (!stillSelected()) return;
    input.value = '';
    backupStatus(message, true);
  };
  if (file.size > MAX_BACKUP_BYTES) return reject(c.backupTooLarge);
  backupStatus(c.backupLoading);
  let backup;
  try {
    backup = parseBackup(new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer()));
  } catch (error) {
    const knownError = ['backupTooLarge', 'backupNote'].includes(error?.message);
    return reject(knownError ? c[error.message] : c.backupInvalid);
  }
  if (!stillSelected()) return;
  let current;
  try {
    current = await store.load();
  } catch {
    return reject(c.storageRead);
  }
  if (!stillSelected()) return;
  backupPreview = {backup, current};
  byId('backup-jobs').innerHTML = `<thead><tr><th scope="col">${c.backupJob}</th><th scope="col">${c.backupCurrent}</th>
    <th scope="col">${c.backupIncoming}</th></tr></thead><tbody>${JOBS.map(({id}) =>
      `<tr><th scope="row">${id}</th><td>${jobPreview(current.jobs[id])}</td><td>${jobPreview(backup.jobs[id])}</td></tr>`).join('')}</tbody>`;
  byId('restore-preview').hidden = false;
  byId('restore-preview').disabled = false;
  backupStatus(c.backupReady);
}

settings.addEventListener('change', event => {
  if (event.target.id === 'backup-file' && !saving) void previewBackup(event.target);
  if (event.target.id === 'backup-confirm') byId('backup-restore').disabled = !event.target.checked;
});

settings.addEventListener('click', async event => {
  const close = event.target.closest('[data-close]');
  if (close && !saving) {
    settings.close();
    if (close.hash === location.hash) app.querySelector('h1').focus();
    return;
  }
  if (event.target.id !== 'backup-download' || saving) return;
  const button = event.target;
  button.disabled = true;
  try {
    const current = await store.load();
    if (!settings.open || !button.isConnected) return;
    downloadFile(createBackup(current), 'application/json', 'field-kit-demo-backup.json');
    backupStatus(c.backupDownloaded);
  } catch (error) {
    if (settings.open && button.isConnected) backupStatus(error?.message === 'backupNote' ? c.backupNote : c.storageRead, true);
  } finally {
    button.disabled = false;
  }
});

settings.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
settings.addEventListener('close', () => { backupPreview = undefined; });
settings.addEventListener('submit', async event => {
  event.preventDefault();
  if (!settings.open || saving) return;
  if (event.target.id === 'restore-form') {
    if (!backupPreview || !byId('backup-confirm').checked) return;
    if (Object.keys(drafts).length) return backupStatus(c.backupDrafts, true);
    const {backup, current} = backupPreview;
    const input = byId('backup-file');
    clearBackupPreview();
    input.disabled = true;
    input.value = '';
    const restored = await write(latest => replaceWithBackup(latest, backup, current), '', undefined, backupStatus);
    input.disabled = false;
    if (!restored) {
      input.focus();
      return;
    }
    backupStatus('');
    conflict = undefined;
    settings.close();
    renderView();
    feedback(c.backupRestored);
    return;
  }
  if (event.target.id !== 'reset-form') return;
  if (await write(resetState, c.resetDone)) {
    conflict = undefined;
    for (const path of Object.keys(drafts)) delete drafts[path];
    tabDrafts.persist();
    settings.close();
    renderView();
    refreshChrome();
  } else {
    byId('reset-status').textContent = c.storage;
  }
});

refreshChrome();
void setupOffline();
try {
  store = await openFieldStore();
  state = await store.load();
  nav.hidden = false;
  byId('local-info').hidden = false;
  renderView();
} catch {
  app.querySelector('p').textContent = c.storageRead;
}
