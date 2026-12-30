import test from 'node:test';
import assert from 'node:assert/strict';
import { attemptState, createState, applyAction, filterJobs, reportFor, reportCsv, resetState, validateState } from '../public/samples/field-kit/model.js';
import * as model from '../public/samples/field-kit/model.js';

const job = 'FK-101';
const at = '2026-12-29T11:00:00.000Z';
const change = (state, action) => applyAction(state, {job, expectedRevision: state.jobs[job].revision, ...action});
const check = (state, checkId, result, note = '') => change(state, {type: 'check', checkId, result, note});

test('only required, explained checks and resolved issues permit acceptance', () => {
  let state = createState();
  assert.throws(() => change(state, {type: 'accept', at}), /checks/);
  assert.throws(() => check(state, 'seal', 'fail'), /note/);
  state = check(state, 'seal', 'fail', 'Seal adjusted.');
  state = check(state, 'power', 'pass');
  state = check(state, 'test', 'pass');
  assert.equal(attemptState(state.jobs[job]), 'active');
  assert.throws(() => change(state, {type: 'accept', at}), /issues/);
  state = change(state, {type: 'issue', issueId: 'seal', severity: 'high', status: 'resolved'});
  state = change(state, {type: 'accept', at});
  assert.equal(attemptState(state.jobs[job]), 'done');
  assert.throws(() => check(state, 'power', 'fail', 'Cannot overwrite.'), /closed/);
  assert.throws(() => change(state, {type: 'accept', at}), /closed/);
  assert.equal(validateState(state), state);
});

test('changes are immutable and constrained to the selected job and allowed codes', () => {
  const original = createState();
  assert.throws(() => check(original, '__proto__', 'pass'), /invalid/);
  assert.throws(() => check(original, 'power', 'other'), /invalid/);
  const saved = check(original, 'power', 'pass');
  assert.equal(original.jobs[job].checks.power, undefined);
  assert.equal(saved.jobs[job].checks.power.result, 'pass');
  assert.deepEqual(filterJobs(saved, 'active', '101', 'en').map(item => item.id), [job]);
  assert.deepEqual(filterJobs(saved, 'ready', '101', 'en'), []);
});

test('protocol exports preserve notes and prevent formula interpretation in CSV', () => {
  let state = createState();
  assert.throws(() => reportFor(state, job, 'en'), /checks/);
  state = check(state, 'seal', 'pass', '=1+2, "record"');
  state = check(state, 'power', 'pass');
  state = check(state, 'test', 'pass');
  state = change(state, {type: 'accept', at});
  const report = reportFor(state, job, 'en');
  assert.equal(report.demo, true);
  assert.equal(report.acceptedAt, at);
  assert.equal(report.checks[0].note, '=1+2, "record"');
  assert.match(reportCsv(report), /"'=1\+2, ""record"""/);
  assert.equal(report.checks.length, 3);
});

test('validation rejects poisoned local shapes and incomplete accepted records', () => {
  for (const poison of [
    value => { value.jobs[job].checks.seal = {result: 'fail', note: ''}; },
    value => { value.jobs[job].issues.seal = {severity: '"><svg>', note: 'orphan', status: 'open'}; },
    value => { value.jobs[job].acceptedAt = at; },
    value => { value.jobs[job].checks.seal = {result: '"><img>', note: ''}; },
  ]) {
    const state = createState();
    poison(state);
    assert.throws(() => validateState(state), /storage/);
  }
});

test('stale acceptance and writes after reset cannot reuse a revision', () => {
  let state = createState();
  for (const item of ['seal', 'power', 'test']) state = check(state, item, 'pass');
  const expectedRevision = state.jobs[job].revision;
  const latest = check(state, 'test', 'fail', 'New fail before handover');
  assert.throws(() => change(latest, {type: 'accept', at, expectedRevision}), /conflict/);
  const reset = resetState(latest);
  assert.equal(reset.jobs[job].revision, latest.jobs[job].revision + 1);
  assert.throws(() => change(reset, {type: 'check', checkId: 'test', result: 'pass', expectedRevision}), /conflict/);
});

const backupFixture = {
  format: 'field-kit-demo-backup', schemaVersion: 1, demo: true,
  jobs: {
    'FK-101': {
      acceptedAt: at,
      checks: {seal: {result: 'fail', note: 'Seal adjusted.'}, power: {result: 'pass', note: ''}, test: {result: 'pass', note: ''}},
      issues: {seal: {note: 'Seal adjusted.', severity: 'high', status: 'resolved'}},
    },
    'FK-102': {acceptedAt: null, checks: {test: {result: 'pass', note: 'Próba ✓'}}, issues: {}},
    'FK-103': {acceptedAt: null, checks: {}, issues: {}},
  },
};

test('a portable backup round-trips complete saved jobs without local revision counters', () => {
  const present = check(createState(), 'test', 'pass', 'Replaced note');
  const snapshot = model.parseBackup(JSON.stringify(backupFixture));
  const recovered = model.replaceWithBackup(present, snapshot, present);
  assert.deepEqual(JSON.parse(model.createBackup(recovered)), backupFixture);
  assert.equal(recovered.jobs[job].revision, 2);
  assert.equal(recovered.jobs['FK-102'].revision, 1);
  assert.equal(reportFor(recovered, job, 'en').acceptedAt, at);
  assert.equal(present.jobs[job].checks.test.note, 'Replaced note');
  assert.throws(() => change(recovered, {type: 'check', checkId: 'test', result: 'pass'}), /closed/);
  assert.throws(() => change(recovered, {type: 'check', job: 'FK-102', checkId: 'test', result: 'pass', expectedRevision: 0}), /conflict/);
});

test('foreign, oversized and inconsistent backup data cannot pass validation', () => {
  assert.throws(() => model.parseBackup('{'), /backupInvalid/);
  assert.throws(() => model.parseBackup(' '.repeat(33_000)), /backupTooLarge/);
  for (const invalidate of [
    value => { value.format = 'foreign'; },
    value => { value.schemaVersion = 2; },
    value => { value.demo = false; },
    value => { delete value.jobs['FK-103']; },
    value => { value.jobs['FK-104'] = value.jobs['FK-103']; },
    value => { value.jobs['FK-101'].revision = 0; },
    value => { delete value.jobs['FK-101'].issues.seal; },
    value => { value.jobs['FK-101'].issues.seal.note = 'Different observation.'; },
    value => { value.jobs['FK-101'].issues.seal.status = 'open'; },
    value => { value.jobs['FK-102'].checks.test.note = 'a'.repeat(241); },
    value => { value.jobs['FK-103'].issues.power = value.jobs['FK-101'].issues.seal; },
  ]) {
    const invalid = structuredClone(backupFixture);
    invalidate(invalid);
    assert.throws(() => model.parseBackup(JSON.stringify(invalid)), /backupInvalid/);
  }
});

test('restoring against a stale preview checks every job, including jobs outside the current view', () => {
  const baseline = createState();
  const latest = change(baseline, {type: 'check', job: 'FK-103', checkId: 'test', result: 'pass', note: 'Other tab won'});
  const snapshot = model.parseBackup(JSON.stringify(backupFixture));
  assert.throws(() => model.replaceWithBackup(latest, snapshot, baseline), /backupConflict/);
  assert.equal(latest.jobs['FK-103'].checks.test.note, 'Other tab won');
  assert.equal(latest.jobs[job].acceptedAt, null);
});

test('a full workspace with 240-character UTF-8 and JSON-escaped notes fits the file limit', () => {
  let state = createState();
  const maximumNote = 'Ż' + '\u0001'.repeat(238) + '✓';
  for (const id of ['FK-101', 'FK-102', 'FK-103']) {
    for (const checkId of ['seal', 'power', 'test']) {
      state = applyAction(state, {type: 'check', job: id, expectedRevision: state.jobs[id].revision, checkId, result: 'fail', note: maximumNote});
    }
  }
  const json = model.createBackup(state);
  assert.ok(Buffer.byteLength(json) <= 32 * 1024);
  const snapshot = model.parseBackup(json);
  const empty = createState();
  const restored = model.replaceWithBackup(empty, snapshot, empty);
  assert.equal(model.createBackup(restored), json);
  assert.equal(restored.jobs['FK-103'].issues.test.note, maximumNote);
});

test('backup notes round-trip through the one-line editor without silently changing old records', () => {
  for (const character of ['\r', '\n', '\u0000']) {
    const note = 'First' + character + 'second';
    const invalid = structuredClone(backupFixture);
    invalid.jobs[job].checks.seal.note = note;
    invalid.jobs[job].issues.seal.note = note;
    assert.throws(() => model.parseBackup(JSON.stringify(invalid)), /backupNote/);

    const saved = check(createState(), 'seal', 'fail', note);
    assert.equal(validateState(saved).jobs[job].checks.seal.note, note);
    assert.throws(() => model.createBackup(saved), /backupNote/);
  }
});

test('a local revision that cannot advance rejects the whole replacement', () => {
  const present = createState();
  present.jobs['FK-102'].revision = Number.MAX_SAFE_INTEGER;
  const snapshot = model.parseBackup(JSON.stringify(backupFixture));
  assert.throws(() => model.replaceWithBackup(present, snapshot, present), /storage/);
  assert.deepEqual(present.jobs['FK-101'].checks, {});
});
