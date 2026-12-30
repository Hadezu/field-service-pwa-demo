export const MAX_NOTE = 240;
export const MAX_BACKUP_BYTES = 32 * 1024;
export const CHECKS = [
  {id: 'seal', en: 'Check the housing and seal', pl: 'Sprawdź obudowę i uszczelnienie'},
  {id: 'power', en: 'Confirm the device label', pl: 'Potwierdź oznaczenie urządzenia'},
  {id: 'test', en: 'Record the test run', pl: 'Zapisz wynik testu'},
];
export const JOBS = [
  {id: 'FK-101', asset: 'AHU-07', time: '09:00', severity: 'high',
    en: ['Air handling unit inspection', 'Building A · Zone 2', 'Review the condition of the unit and record any discrepancy for handover.', ['Replacement seal', 'Inspection sheet', 'Asset tag']],
    pl: ['Przegląd centrali wentylacyjnej', 'Budynek A · Strefa 2', 'Sprawdź stan centrali i odnotuj rozbieżności do odbioru.', ['Uszczelka zapasowa', 'Karta przeglądu', 'Etykieta urządzenia']]},
  {id: 'FK-102', asset: 'MON-03', time: '11:30', severity: 'normal',
    en: ['Room monitor service', 'Building B · Zone 1', 'Confirm the monitor label and document the result of the sample test.', ['Asset tag', 'Test sheet', 'Case fasteners']],
    pl: ['Serwis monitora pokojowego', 'Budynek B · Strefa 1', 'Potwierdź oznaczenie monitora i zapisz wynik próbnego testu.', ['Etykieta urządzenia', 'Arkusz testu', 'Mocowania obudowy']]},
  {id: 'FK-103', asset: 'CAB-12', time: '14:00', severity: 'normal',
    en: ['Control cabinet handover', 'Building C · Zone 4', 'Prepare a condition record and check whether any handover issue remains open.', ['Identification labels', 'Handover sheet', 'Housing screws']],
    pl: ['Odbiór szafy sterowniczej', 'Budynek C · Strefa 4', 'Przygotuj zapis stanu i sprawdź, czy są otwarte usterki do odbioru.', ['Etykiety identyfikacyjne', 'Arkusz odbioru', 'Śruby obudowy']]},
];
export const SEVERITIES = ['normal', 'high'];
const issueStatuses = ['open', 'resolved'];

export function createState() {
  return {
    version: 1,
    jobs: Object.fromEntries(JOBS.map(job => [job.id, {revision: 0, checks: {}, issues: {}, acceptedAt: null}])),
  };
}

export function resetState(current) {
  const reset = createState();
  for (const {id} of JOBS) reset.jobs[id].revision = current.jobs[id].revision + 1;
  return reset;
}

const isRecord = value => Boolean(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype);
const hasKeys = (value, keys) => isRecord(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const knownCheck = id => CHECKS.some(check => check.id === id);
const isNote = value => typeof value === 'string' && value === value.trim() && value.length <= MAX_NOTE;
const isTimestamp = value => typeof value === 'string' && new Date(value).toJSON() === value;

function isValidJob(job) {
  if (!hasKeys(job, ['revision', 'checks', 'issues', 'acceptedAt']) ||
      !Number.isSafeInteger(job.revision) || job.revision < 0 ||
      !isRecord(job.checks) || !isRecord(job.issues)) return false;
  for (const [id, check] of Object.entries(job.checks)) {
    if (!knownCheck(id) || !hasKeys(check, ['result', 'note']) ||
        !['pass', 'fail'].includes(check.result) || !isNote(check.note)) return false;
    if (check.result === 'fail' && (!check.note || !Object.hasOwn(job.issues, id) || job.issues[id]?.note !== check.note)) return false;
  }
  for (const [id, issue] of Object.entries(job.issues)) {
    if (!Object.hasOwn(job.checks, id) || !hasKeys(issue, ['note', 'severity', 'status']) ||
        !isNote(issue.note) || !issue.note || !SEVERITIES.includes(issue.severity) || !issueStatuses.includes(issue.status)) return false;
  }
  return job.acceptedAt === null || (isTimestamp(job.acceptedAt) && acceptanceBlock(job) === null);
}

export function validateState(state) {
  if (!hasKeys(state, ['version', 'jobs']) || state.version !== 1 ||
      !hasKeys(state.jobs, JOBS.map(job => job.id)) ||
      !Object.values(state.jobs).every(isValidJob)) throw new Error('storage');
  return state;
}

const backupFormat = 'field-kit-demo-backup';

function assertBackupNotes(jobs) {
  for (const {checks, issues} of Object.values(jobs)) {
    // The single-line inputs remove line breaks and the HTML parser replaces NUL.
    const records = [...Object.values(checks), ...Object.values(issues)];
    if (records.some(({note}) => /[\u0000\r\n]/u.test(note))) throw new Error('backupNote');
  }
}

export function createBackup(state) {
  validateState(state);
  assertBackupNotes(state.jobs);
  const jobs = Object.fromEntries(JOBS.map(({id}) => {
    const {checks, issues, acceptedAt} = state.jobs[id];
    return [id, {checks, issues, acceptedAt}];
  }));
  return JSON.stringify({format: backupFormat, schemaVersion: 1, demo: true, jobs}, null, 2);
}

function stateFromBackup(backup, revisionFor) {
  if (!hasKeys(backup, ['format', 'schemaVersion', 'demo', 'jobs']) ||
      backup.format !== backupFormat || backup.schemaVersion !== 1 || backup.demo !== true ||
      !hasKeys(backup.jobs, JOBS.map(job => job.id))) throw new Error('backupInvalid');

  const jobs = Object.fromEntries(JOBS.map(({id}) => {
    const job = backup.jobs[id];
    if (!hasKeys(job, ['checks', 'issues', 'acceptedAt'])) throw new Error('backupInvalid');
    return [id, {...job, revision: revisionFor(id)}];
  }));
  if (!Object.values(jobs).every(isValidJob)) throw new Error('backupInvalid');
  assertBackupNotes(jobs);
  return {version: 1, jobs};
}

export function parseBackup(text) {
  if (text.length > MAX_BACKUP_BYTES || new TextEncoder().encode(text).byteLength > MAX_BACKUP_BYTES) {
    throw new Error('backupTooLarge');
  }
  let backup;
  try {
    backup = JSON.parse(text);
  } catch {
    throw new Error('backupInvalid');
  }
  stateFromBackup(backup, () => 0);
  return backup;
}

export function replaceWithBackup(current, backup, previewState) {
  if (JOBS.some(({id}) => current.jobs[id].revision !== previewState.jobs[id].revision)) {
    throw new Error('backupConflict');
  }
  if (JOBS.some(({id}) => current.jobs[id].revision === Number.MAX_SAFE_INTEGER)) throw new Error('storage');
  // Every job gets a fresh local revision, including jobs with unchanged data.
  // Forms and drafts that predate a workspace replacement must be reviewed.
  return stateFromBackup(backup, id => current.jobs[id].revision + 1);
}

export function attemptState(job) {
  if (job.acceptedAt) return 'done';
  return Object.keys(job.checks).length ? 'active' : 'ready';
}

export function filterJobs(state, status, search, locale) {
  const term = search.trim().toLocaleLowerCase(locale);
  return JOBS.filter(job => (status === 'all' || attemptState(state.jobs[job.id]) === status) &&
    (job.id + ' ' + job.asset + ' ' + job[locale].slice(0, 2).join(' ')).toLocaleLowerCase(locale).includes(term));
}

export function acceptanceBlock(job) {
  if (CHECKS.some(check => !Object.hasOwn(job.checks, check.id))) return 'checks';
  if (Object.values(job.issues).some(issue => issue.status === 'open')) return 'issues';
  return null;
}

export function applyAction(state, action) {
  if (!JOBS.some(job => job.id === action.job)) throw new Error('invalid');
  const current = state.jobs[action.job];
  if (action.expectedRevision !== current.revision) throw new Error('conflict');
  if (current.acceptedAt) throw new Error('closed');
  const next = structuredClone(state);
  const job = next.jobs[action.job];

  if (action.type === 'check') {
    if (!knownCheck(action.checkId) || !['pass', 'fail'].includes(action.result)) throw new Error('invalid');
    const note = typeof action.note === 'string' ? action.note.trim() : '';
    if (note.length > MAX_NOTE || (action.result === 'fail' && !note)) throw new Error('note');
    const {checkId, result} = action;
    job.checks[checkId] = {result, note};
    if (result === 'fail') {
      const currentIssue = job.issues[checkId];
      // Editing the observation preserves its priority. A new failure reopens
      // the issue if this check was previously restored to a pass.
      const status = current.checks[checkId]?.result === 'fail' && currentIssue?.note === note ? currentIssue.status : 'open';
      job.issues[checkId] = {note, severity: currentIssue?.severity ?? 'normal', status};
    }
  } else if (action.type === 'issue') {
    if (!Object.hasOwn(job.issues, action.issueId) || !SEVERITIES.includes(action.severity) || !issueStatuses.includes(action.status)) throw new Error('invalid');
    job.issues[action.issueId] = {...job.issues[action.issueId], severity: action.severity, status: action.status};
  } else if (action.type === 'accept') {
    const blocked = acceptanceBlock(job);
    if (blocked) throw new Error(blocked);
    if (!isTimestamp(action.at)) throw new Error('invalid');
    job.acceptedAt = action.at;
  } else {
    throw new Error('invalid');
  }
  job.revision += 1;
  return next;
}

export function reportFor(state, id, locale) {
  const fixture = JOBS.find(job => job.id === id);
  const job = state.jobs[id];
  if (!fixture || !job) throw new Error('invalid');
  if (!job.acceptedAt) throw new Error(acceptanceBlock(job) ?? 'notAccepted');
  return {
    schemaVersion: 1, demo: true, jobId: id, asset: fixture.asset, title: fixture[locale][0], acceptedAt: job.acceptedAt,
    checks: CHECKS.map(check => ({id: check.id, label: check[locale], ...job.checks[check.id]})),
    issues: CHECKS.filter(check => Object.hasOwn(job.issues, check.id))
      .map(check => ({id: check.id, label: check[locale], ...job.issues[check.id]})),
  };
}

function csvCell(value) {
  const text = String(value).replaceAll('\0', '');
  const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function reportCsv(report) {
  const common = [report.jobId, report.asset, report.acceptedAt, 'DEMO'];
  return [
    ['job_id', 'asset', 'accepted_at', 'record_kind', 'item_kind', 'item_id', 'label', 'result', 'severity', 'note'],
    ...report.checks.map(check => [...common, 'check', check.id, check.label, check.result, '', check.note]),
    ...report.issues.map(issue => [...common, 'issue', issue.id, issue.label, issue.status, issue.severity, issue.note]),
  ].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
