import test from 'node:test';
import assert from 'node:assert/strict';
import { attemptState, createState, applyAction, filterJobs, reportFor, reportCsv, resetState, validateState } from '../public/samples/field-kit/model.js';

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
