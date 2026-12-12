import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLoan } from '../lib/calc.js';
import { alertFor, buildMessages } from '../lib/reminders.js';

const loan = (asOf, paid = null, id = 1) => ({
  id, borrowerId: id, name: 'R', licenseNo: 'AF-' + id,
  ...computeLoan({ emi_amount: 500, penalty_per_day: 50, last_date: '2026-01-22', closed_on: null }, [
    { id: 1, seq: 1, due_date: '2026-01-15', paid_on: paid, payments: [] },
    { id: 2, seq: 2, due_date: '2026-01-22', paid_on: null, payments: [] },
  ], asOf),
});

test('reminds from two days before the due date, not earlier', () => {
  assert.equal(alertFor(loan('2026-01-12'), '2026-01-12'), null);
  for (const [day, word] of [['13', 'in 2 days'], ['14', 'tomorrow'], ['15', 'today']])
    assert.match(alertFor(loan(`2026-01-${day}`), `2026-01-${day}`).text, new RegExp(word));
});

test('overdue reminder includes penalty, and stops once paid', () => {
  const a = alertFor(loan('2026-01-17'), '2026-01-17');
  assert.equal(a.overdue, true);
  assert.match(a.text, /₹600/);
  assert.equal(alertFor(loan('2026-01-17', '2026-01-17'), '2026-01-17'), null);
});

test('borrower sees only their loan; admin gets a summary when there are many', () => {
  const loans = [1, 2, 3, 4, 5, 6].map((id) => loan('2026-01-17', null, id));
  const m = buildMessages(loans, [{ token: 'a', role: 'admin' }, { token: 'b', role: 'borrower', borrower_id: 2 }], '2026-01-17');
  assert.equal(m.filter((x) => x.to === 'a').length, 1);
  assert.deepEqual(m.filter((x) => x.to === 'b').map((x) => x.key), ['loan-2']);
});
