// Pure loan arithmetic. Dates are 'YYYY-MM-DD' strings; money is whole rupees.
const DAY = 86400000;
export const toDay = (s) => Math.round(Date.parse(s + 'T00:00:00Z') / DAY);
export const fromDay = (n) => new Date(n * DAY).toISOString().slice(0, 10);
export const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export const emiCount = (duration, interval) => Math.max(1, Math.floor(duration / interval));

/** Due dates every `interval` days; the final EMI falls on the loan's last date. */
export function schedule(issueDate, lastDate, duration, interval) {
  const count = emiCount(duration, interval);
  const issue = toDay(issueDate);
  const dues = Array.from({ length: count }, (_, i) => issue + (i + 1) * interval);
  dues[count - 1] = toDay(lastDate);
  if (count > 1 && dues[count - 1] <= dues[count - 2])
    throw new Error(`Last repayment date must be after ${fromDay(dues[count - 2])}`);
  if (dues[0] <= issue) throw new Error('Last repayment date must be after the issue date');
  return dues.map(fromDay);
}

/**
 * One penalty per calendar day, however many EMIs are overdue.
 * Each penalty day is counted on the oldest EMI still unpaid that day.
 */
export function computeLoan(loan, emis, asOf = today()) {
  const now = toDay(asOf);
  const closed = loan.closed_on ? toDay(loan.closed_on) : null;
  const end = closed === null ? now : Math.min(now, closed);
  const sorted = [...emis].sort((a, b) => a.seq - b.seq);
  const days = new Array(sorted.length).fill(0);

  if (sorted.length) {
    for (let d = Math.min(...sorted.map((e) => toDay(e.due_date))) + 1; d <= end; d++) {
      const i = sorted.findIndex(
        (e) => toDay(e.due_date) < d && (!e.paid_on || toDay(e.paid_on) >= d));
      if (i >= 0) days[i]++;
    }
  }

  const rate = loan.penalty_per_day;
  const rows = sorted.map((e, i) => {
    const partial = e.payments.reduce((s, p) => s + p.amount, 0);
    const penalty = days[i] * rate;
    const total = loan.emi_amount + penalty;
    const completed = !!e.paid_on;
    return {
      id: e.id, seq: e.seq, dueDate: e.due_date, paidOn: e.paid_on,
      amount: loan.emi_amount, penaltyDays: days[i], penalty, total,
      partialPaid: partial, payments: e.payments,
      balance: completed || closed !== null ? 0 : Math.max(0, total - partial),
      completed,
      overdue: !completed && closed === null && toDay(e.due_date) < now,
    };
  });

  const count = rows.length;
  const repayable = loan.emi_amount * count;
  const emiPaid = rows.reduce(
    (s, r) => s + (r.completed ? loan.emi_amount : Math.min(r.partialPaid, loan.emi_amount)), 0);
  const collected = rows.reduce(
    (s, r) => s + (r.completed ? Math.max(r.total, r.partialPaid) : r.partialPaid), 0);
  const next = closed === null ? rows.find((r) => !r.completed) : undefined;
  const penaltyDays = days.reduce((a, b) => a + b, 0);

  return {
    emis: rows,
    summary: {
      emiCount: count,
      repayable,
      remaining: closed === null ? repayable - emiPaid : 0,
      paid: collected,
      penaltyDays,
      penaltyTotal: penaltyDays * rate,
      penaltyDue: closed === null
        ? rows.filter((r) => !r.completed)
            .reduce((s, r) => s + Math.max(0, r.penalty - Math.max(0, r.partialPaid - r.amount)), 0)
        : 0,
      daysLeft: toDay(loan.last_date) - now,
      nextDueDate: next?.dueDate ?? null,
      nextDueInDays: next ? toDay(next.dueDate) - now : null,
      nextAmount: next?.balance ?? 0,
      nextPenalty: next?.penalty ?? 0,
      completed: closed !== null,
    },
  };
}

export const rateFor = (ranges, amount) =>
  ranges.find((r) => amount >= r.min_amount && amount <= r.max_amount)?.per_day ?? 0;
