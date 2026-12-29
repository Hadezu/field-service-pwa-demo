import { copy } from './copy.js';
import { acceptanceBlock, applyAction, attemptState, CHECKS, filterJobs, JOBS, MAX_NOTE, reportCsv, reportFor, resetState, SEVERITIES } from './model.js';
import { openFieldStore } from './storage.js';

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
const link = (stage, id) => '#' + stage + '/' + id;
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
let conflictDraft;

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
      '<p class="notice">' + (blocked ? c[blocked] : c.notAccepted) + '</p><form data-action="accept"><button class="primary" type="submit"' +
      (blocked ? ' disabled' : '') + '>' + c.accept + '</button></form>') + '</aside></div>';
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

async function write(change, message = c.saved, onConflict) {
  if (saving || !store) return false;
  saving = true;
  feedback(c.saving);
  try {
    state = await store.update(change);
    feedback(message);
    return true;
  } catch (error) {
    if (error?.message === 'conflict') onConflict?.();
    feedback(['checks', 'issues', 'closed', 'note', 'invalid', 'conflict'].includes(error?.message) ? c[error.message] : c.storage, true);
    return false;
  } finally {
    saving = false;
  }
}

function renderRecovery() {
  const draft = conflictDraft;
  const visible = draft?.job === app.dataset.job && draft?.stage === app.dataset.view;
  const canRestore = visible && draft.loaded && draft.forms.length > 0 && !state.jobs[draft.job].acceptedAt;
  recovery.hidden = !visible || (draft.loaded && !canRestore);
  recovery.innerHTML = recovery.hidden ? '' : '<button type="button" data-loaded="' + String(draft.loaded) + '">' +
    (draft.loaded ? c.restoreDraft : c.reloadRecord) + '</button>';
}

function collectDrafts() {
  return [...app.querySelectorAll('form[data-item]')].flatMap(form => {
    const changed = [...form.elements].filter(control => {
      if (control instanceof HTMLInputElement) return control.value !== control.defaultValue;
      if (control instanceof HTMLSelectElement) {
        const original = [...control.options].find(option => option.defaultSelected) ?? control.options[0];
        return control.value !== original?.value;
      }
      return false;
    }).map(control => [control.name, control.value]);
    return changed.length ? [[form.dataset.item, changed]] : [];
  });
}

function fillDrafts(drafts) {
  for (const [draftId, fields] of drafts) {
    const form = app.querySelector('form[data-item="' + draftId + '"]');
    for (const [name, value] of fields) if (form?.elements.namedItem(name)) form.elements.namedItem(name).value = value;
  }
}

recovery.addEventListener('click', async event => {
  if (!event.target.closest('button') || saving || !conflictDraft) return;
  const draft = conflictDraft;
  if (draft.loaded) {
    fillDrafts(draft.forms);
    conflictDraft = undefined;
    feedback(c.draftReady);
    renderRecovery();
    app.querySelector('h1')?.focus();
    return;
  }
  saving = true;
  try {
    state = await store.load();
    draft.loaded = true;
    feedback(c.loadedRecord);
    renderView();
    (recovery.querySelector('button') ?? app.querySelector('h1'))?.focus();
  } catch {
    feedback(c.storageRead, true);
  } finally {
    saving = false;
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
  const button = form.querySelector('button');
  button.disabled = true;
  const saved = await write(current => applyAction(current, {
    ...values, type, job, expectedRevision: Number(revision), checkId: item, issueId: item, at: new Date().toISOString(),
  }), c.saved, () => {
    conflictDraft = {job, stage, loaded: false, forms: form.isConnected ? collectDrafts() : []};
    renderRecovery();
  });
  if (!saved) {
    button.disabled = false;
    if (form.isConnected) button.focus();
    return;
  }
  const unchangedView = form.isConnected && app.dataset.view === stage && app.dataset.job === job;
  const drafts = unchangedView ? collectDrafts().filter(([draftId]) => draftId !== item) : [];
  if (conflictDraft?.job === job) conflictDraft = undefined;
  renderView();
  fillDrafts(drafts);
  if (unchangedView) (app.querySelector('form[data-item="' + item + '"] button') ?? app.querySelector('h1')).focus();
});

app.addEventListener('click', event => {
  const format = event.target.closest('button[data-export]')?.dataset.export;
  if (!format) return;
  try {
    const report = reportFor(state, app.dataset.job, locale);
    if (format === 'print') return window.print();
    const csv = format === 'csv';
    const file = new Blob([csv ? '\uFEFF' + reportCsv(report) : JSON.stringify(report, null, 2)], {
      type: csv ? 'text/csv;charset=utf-8' : 'application/json',
    });
    const url = URL.createObjectURL(file);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = report.jobId + '-demo.' + format;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  } catch {
    feedback(c.notAccepted, true);
  }
});

function refreshChrome() {
  byId('network').textContent = navigator.onLine ? c.online : c.offline;
  byId('network').dataset.online = String(navigator.onLine);
  byId('update').hidden = !registration?.waiting;
  byId('update').disabled = saving;
  byId('cache-state').textContent = registration?.waiting ? c.updateReady :
    appVersion ? c.cacheReady + appVersion : offlineFailed ? c.cacheFailed : c.cacheWait;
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
  if (!saving && registration?.waiting) {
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
window.addEventListener('beforeunload', event => { if (saving) event.preventDefault(); });
byId('language').addEventListener('click', event => {
  const anchor = event.target.closest('a');
  if (anchor) anchor.hash = location.hash;
});

byId('local-info').addEventListener('click', () => {
  settings.innerHTML = '<div class="dialog-body"><h2 id="local-title">' + c.settingsTitle + '</h2><p>' + c.settingsBody +
    '</p><p>' + c.resetIntro + '</p><form><label class="confirm"><input type="checkbox" required>' + c.resetCheck +
    '</label><div class="dialog-actions"><button type="button" data-close>' + c.close + '</button><button type="submit">' + c.reset +
    '</button></div><p role="status" id="reset-status"></p></form></div>';
  settings.setAttribute('aria-labelledby', 'local-title');
  settings.showModal();
  settings.querySelector('[data-close]').focus();
});
settings.addEventListener('click', event => { if (event.target.closest('[data-close]')) settings.close(); });
settings.addEventListener('submit', async event => {
  event.preventDefault();
  if (await write(resetState, c.resetDone)) {
    conflictDraft = undefined;
    settings.close();
    renderView();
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
