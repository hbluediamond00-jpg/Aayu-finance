import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLoan, schedule, emiCount } from '../lib/calc.js';

const loan = { emi_amount: 500, penalty_per_day: 50, last_date: '2026-03-12', issue_date: '2026-01-01', closed_on: null };
const emi = (seq, due_date, paid_on = null, payments = []) => ({ id: seq, seq, due_date, paid_on, payments });
const weekly = () => [emi(1, '2026-01-08'), emi(2, '2026-01-15'), emi(3, '2026-01-22')];

test('no penalty on the due date; one day from the next day', () => {
  assert.equal(computeLoan(loan, weekly(), '2026-01-08').summary.penaltyTotal, 0);
  assert.equal(computeLoan(loan, weekly(), '2026-01-09').summary.penaltyTotal, 50);
});

test('two missed EMIs still cost one penalty per day', () => {
  const r = computeLoan(loan, weekly(), '2026-01-18');
  assert.equal(r.summary.penaltyDays, 10);
  assert.equal(r.summary.penaltyTotal, 500);
  assert.deepEqual(r.emis.map((e) => e.penaltyDays), [10, 0, 0]);
});

test('paying the oldest moves later days to the next overdue EMI', () => {
  const emis = weekly();
  emis[0].paid_on = '2026-01-17';
  const r = computeLoan(loan, emis, '2026-01-20');
  assert.deepEqual(r.emis.map((e) => e.penaltyDays), [9, 3, 0]);
});

test('penalty stops once everything overdue is paid and restarts on the next miss', () => {
  const emis = weekly();
  emis[0].paid_on = '2026-01-10';
  const r = computeLoan(loan, emis, '2026-01-17');
  assert.deepEqual(r.emis.map((e) => e.penaltyDays), [2, 2, 0]);
});

test('part payment keeps the penalty running', () => {
  const emis = weekly();
  emis[0].payments = [{ id: 1, amount: 300, paidOn: '2026-01-09' }];
  const r = computeLoan(loan, emis, '2026-01-11');
  assert.equal(r.summary.penaltyTotal, 150);
  assert.equal(r.summary.nextAmount, 500 + 150 - 300);
  assert.equal(r.summary.remaining, 1500 - 300);
});

test('completed loan freezes penalty and owes nothing', () => {
  const r = computeLoan({ ...loan, closed_on: '2026-01-10' }, weekly(), '2026-05-01');
  assert.equal(r.summary.penaltyTotal, 100);
  assert.equal(r.summary.remaining, 0);
  assert.equal(r.summary.nextDueDate, null);
});

test('schedule', () => {
  assert.equal(emiCount(100, 7), 14);
  const s = schedule('2026-01-01', '2026-04-11', 100, 7);
  assert.equal(s.length, 14);
  assert.equal(s[0], '2026-01-08');
  assert.equal(s.at(-1), '2026-04-11');
  assert.throws(() => schedule('2026-01-01', '2026-01-05', 14, 7));
});
