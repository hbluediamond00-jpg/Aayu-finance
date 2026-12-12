import { query } from './db.js';
import { today, toDay } from './calc.js';
import { allLoans } from './actions.js';

const money = (n) => '₹' + n.toLocaleString('en-IN');
const showDate = (s) => s.split('-').reverse().join('-');
const ADMIN_LIMIT = 5; // above this the admin gets one summary instead of many notifications

/** What needs a reminder for one loan today, or null. Overdue wins over upcoming. */
export function alertFor(loan, asOf) {
  if (loan.summary.completed) return null;
  const overdue = loan.emis.filter((e) => !e.completed && toDay(e.dueDate) < toDay(asOf));
  if (overdue.length) {
    const amount = overdue.reduce((s, e) => s + e.balance, 0);
    const text = `${overdue.length} EMI${overdue.length > 1 ? 's' : ''} overdue since ${showDate(overdue[0].dueDate)}. ` +
      `${money(amount)} to pay, including penalty.`;
    return { overdue: true, text };
  }
  const next = loan.emis.find((e) => !e.completed);
  const inDays = next ? toDay(next.dueDate) - toDay(asOf) : null;
  if (inDays === null || inDays > 2) return null;
  const when = inDays === 0 ? 'today' : inDays === 1 ? 'tomorrow' : `in ${inDays} days`;
  return { overdue: false, text: `EMI of ${money(next.balance)} is due ${when} (${showDate(next.dueDate)}).` };
}

export function buildMessages(loans, tokens, asOf) {
  const alerts = loans.map((loan) => ({ loan, alert: alertFor(loan, asOf) })).filter((x) => x.alert);
  const message = (to, key, title, body) =>
    ({ to, key, title, body, sound: 'default', priority: 'high', channelId: 'emi-reminders' });
  const out = [];
  for (const t of tokens) {
    const mine = t.role === 'admin' ? alerts : alerts.filter((a) => a.loan.borrowerId === t.borrower_id);
    if (t.role === 'admin' && mine.length > ADMIN_LIMIT) {
      const late = mine.filter((a) => a.alert.overdue).length;
      out.push(message(t.token, 'summary', 'EMI reminders',
        `${late} loans overdue, ${mine.length - late} due within 2 days.`));
      continue;
    }
    for (const { loan, alert } of mine) {
      const title = alert.overdue ? 'EMI overdue' : 'EMI due soon';
      out.push(message(t.token, `loan-${loan.id}`,
        t.role === 'admin' ? `${title}: ${loan.name}` : title,
        t.role === 'admin' ? `${loan.licenseNo}. ${alert.text}` : alert.text));
    }
  }
  return out;
}

export async function expoSend(messages) {
  const res = await fetch('https://exp.host/--/api/v2/push/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(messages),
  });
  if (!res.ok) throw new Error(`Expo push failed: ${res.status} ${await res.text()}`);
  return (await res.json()).data;
}

export async function runReminders(send = expoSend, asOf = today()) {
  const tokens = await query('select token, role, borrower_id from push_tokens');
  const messages = buildMessages(await allLoans(asOf), tokens, asOf);
  await query('delete from reminder_log where sent_on < $1::date - 7', [asOf]);

  const pending = [];
  for (const m of messages) {
    const claimed = await query(
      'insert into reminder_log (token, key, sent_on) values ($1,$2,$3) on conflict do nothing returning 1',
      [m.to, m.key, asOf]);
    if (claimed.length) pending.push(m);
  }

  let sent = 0;
  const errors = [];
  for (let i = 0; i < pending.length; i += 100) {
    const batch = pending.slice(i, i + 100);
    let tickets;
    try {
      tickets = await send(batch.map(({ key, ...m }) => m));
    } catch (e) {
      // Release the claim so running the job again retries these.
      for (const m of batch)
        await query('delete from reminder_log where token = $1 and key = $2 and sent_on = $3', [m.to, m.key, asOf]);
      errors.push(e.message);
      continue;
    }
    for (const [j, ticket] of tickets.entries()) {
      if (ticket.status === 'ok') sent++;
      else if (ticket.details?.error === 'DeviceNotRegistered')
        await query('delete from push_tokens where token = $1', [batch[j].to]);
      else errors.push(ticket.message);
    }
  }
  if (errors.length) console.error('Reminder errors:', errors);
  return { sent, failed: errors.length, errors: errors.slice(0, 3) };
}
