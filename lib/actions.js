import { query, tx } from './db.js';
import { computeLoan, schedule, rateFor, today, toDay } from './calc.js';
import { same, sign, encrypt, decrypt, newPassword } from './auth.js';

export class ApiError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const fail = (m, s) => { throw new ApiError(m, s); };

const text = (v, label) => {
  const s = String(v ?? '').trim();
  if (!s) fail(`${label} is required`);
  if (s.length > 500) fail(`${label} is too long`);
  return s;
};
const int = (v, label, min = 1, max = 100000000) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) fail(`${label} must be a whole number from ${min} to ${max}`);
  return n;
};
const date = (v, label) => {
  const s = String(v ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s)) ||
      new Date(s).toISOString().slice(0, 10) !== s) fail(`${label} is not a valid date`);
  return s;
};
const mobile = (v, label) => {
  const s = String(v ?? '').replace(/[\s-]/g, '').replace(/^\+91/, '');
  if (!/^\d{10}$/.test(s)) fail(`${label} must be a 10-digit number`);
  return s;
};
const payDate = (v, loan) => {
  const d = date(v ?? today(), 'Payment date');
  if (toDay(d) > toDay(today())) fail('Payment date cannot be in the future');
  if (toDay(d) < toDay(loan.issue_date)) fail('Payment date cannot be before the issue date');
  return d;
};

async function loadEmis(q, loanIds) {
  const emis = await q('select * from emis where loan_id = any($1) order by seq', [loanIds]);
  const pays = await q(
    `select p.* from payments p join emis e on e.id = p.emi_id
     where e.loan_id = any($1) order by p.id`, [loanIds]);
  const byEmi = Map.groupBy(pays, (p) => p.emi_id);
  for (const e of emis)
    e.payments = (byEmi.get(e.id) ?? []).map((p) => ({ id: p.id, amount: p.amount, paidOn: p.paid_on }));
  return Map.groupBy(emis, (e) => e.loan_id);
}

const CARD_COLUMNS = 'id, borrower_id, license_no, name, principal, emi_amount, issue_date, last_date, penalty_per_day, closed_on';

async function cards(where = '', params = []) {
  const loans = await query(`select ${CARD_COLUMNS} from loans ${where} order by id desc`, params);
  const emis = await loadEmis(query, loans.map((l) => l.id));
  return loans.map((l) => ({
    id: l.id, licenseNo: l.license_no, name: l.name, principal: l.principal,
    emiAmount: l.emi_amount, issueDate: l.issue_date, lastDate: l.last_date,
    ...computeLoan(l, emis.get(l.id) ?? []).summary,
  }));
}

/** Every open loan with its EMI figures, for the reminder job. */
export async function allLoans(asOf) {
  const loans = await query('select * from loans where closed_on is null order by id');
  const emis = await loadEmis(query, loans.map((l) => l.id));
  return loans.map((l) => ({
    id: l.id, borrowerId: l.borrower_id, name: l.name, licenseNo: l.license_no,
    ...computeLoan(l, emis.get(l.id) ?? [], asOf),
  }));
}

async function loanFor(user, loanId, q = query, lock = false) {
  const [loan] = await q(`select * from loans where id = $1 ${lock ? 'for update' : ''}`,
    [int(loanId, 'Loan')]);
  if (!loan || (user.role === 'borrower' && loan.borrower_id !== user.id)) fail('Loan not found', 404);
  return loan;
}

async function detail(user, loanId) {
  const loan = await loanFor(user, loanId);
  const emis = (await loadEmis(query, [loan.id])).get(loan.id) ?? [];
  const out = { loan: { ...loan }, ...computeLoan(loan, emis) };
  if (user.role === 'admin') {
    const [b] = await query('select username, password_enc from borrowers where id = $1', [loan.borrower_id]);
    out.credentials = { username: b.username, password: decrypt(b.password_enc) };
  } else {
    // Borrowers see their repayments, not the guarantor/cheque/witness records.
    const { id, license_no, name, principal, emi_amount, issue_date, last_date, penalty_per_day } = loan;
    out.loan = { id, license_no, name, principal, emi_amount, issue_date, last_date, penalty_per_day };
  }
  return out;
}

/** Runs an EMI change with the loan row locked, then returns the fresh loan. */
async function changeEmi(user, emiId, change) {
  const loanId = await tx(async (q) => {
    const [ref] = await q('select loan_id from emis where id = $1', [int(emiId, 'EMI')]);
    if (!ref) fail('EMI not found', 404);
    const loan = await loanFor(user, ref.loan_id, q, true);
    if (loan.closed_on) fail('This loan is completed. Reopen it to make changes.');
    const emis = (await loadEmis(q, [loan.id])).get(loan.id);
    const computed = computeLoan(loan, emis);
    await change(q, loan, emis.find((e) => e.id === Number(emiId)), computed);
    return loan.id;
  });
  return detail(user, loanId);
}

const MAX_FAILURES = 5;
async function login({ username, password }, ctx) {
  const u = text(username, 'Username');
  const p = text(password, 'Password');
  const key = `${ctx.ip}|${u.toLowerCase()}`;
  const [{ n }] = await query(
    `select count(*)::int as n from login_failures where key = $1 and at > now() - interval '15 minutes'`, [key]);
  if (n >= MAX_FAILURES) fail('Too many wrong attempts. Try again in 15 minutes.', 429);

  const { ADMIN_USERNAME: au, ADMIN_PASSWORD: ap } = process.env;
  if (!au || !ap) throw new Error('ADMIN_USERNAME / ADMIN_PASSWORD not set');
  let user = null;
  if (same(u, au)) {
    if (same(p, ap)) user = { role: 'admin' };
  } else {
    const [b] = await query('select id, password_enc from borrowers where username = $1', [u]);
    if (b && same(p, decrypt(b.password_enc))) user = { role: 'borrower', id: b.id };
  }
  if (!user) {
    await query('insert into login_failures (key) values ($1)', [key]);
    fail('Wrong username or password', 401);
  }
  await query('delete from login_failures where key = $1', [key]);
  return { role: user.role, token: sign(user, user.role === 'admin' ? 12 : 24 * 30) };
}

async function createLoan({ loan: f = {} }) {
  const d = {
    license_no: text(f.licenseNo, 'License number'),
    name: text(f.name, 'Name'),
    father_name: text(f.fatherName, "Father's name"),
    address: text(f.address, 'Address'),
    principal: int(f.principal, 'Total lending amount'),
    emi_amount: int(f.emiAmount, 'EMI amount'),
    duration_days: int(f.durationDays, 'Repayment duration', 1, 3650),
    interval_days: int(f.intervalDays, 'Days between EMIs', 1, 3650),
    issue_date: date(f.issueDate, 'Date of issue'),
    last_date: date(f.lastDate, 'Last repayment date'),
    guarantor_name: text(f.guarantorName, "Guarantor's name"),
    guarantor_shop_address: text(f.guarantorShopAddress, "Guarantor's shop address"),
    guarantor_home_address: text(f.guarantorHomeAddress, "Guarantor's residential address"),
    guarantor_mobile: mobile(f.guarantorMobile, "Guarantor's mobile number"),
    borrower_shop_address: text(f.borrowerShopAddress, "Borrower's shop address"),
    borrower_home_address: text(f.borrowerHomeAddress, "Borrower's residential address"),
    borrower_mobile: mobile(f.borrowerMobile, "Borrower's mobile number"),
    cheque_no: text(f.chequeNo, 'Cheque number'),
    cheque_branch: text(f.chequeBranch, 'Account / branch'),
    cheque_bank: text(f.chequeBank, 'Bank'),
    witness1: text(f.witness1, 'Witness 1'),
    witness2: text(f.witness2, 'Witness 2'),
    signature: null,
  };
  if (d.interval_days > d.duration_days) fail('Days between EMIs cannot exceed the repayment duration');
  if (f.signature) {
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(f.signature)) fail('Signature must be a photo');
    if (f.signature.length > 3000000) fail('Signature photo is too large. Crop it and try again.');
    d.signature = f.signature;
  }
  let dues;
  try { dues = schedule(d.issue_date, d.last_date, d.duration_days, d.interval_days); }
  catch (e) { fail(e.message); }

  return tx(async (q) => {
    const [dup] = await q('select 1 from loans where license_no = $1', [d.license_no]);
    if (dup) fail(`License number ${d.license_no} is already used`);
    d.penalty_per_day = rateFor(await q('select * from penalty_ranges'), d.principal);

    // One login per mobile number, so a repeat borrower sees all loans together.
    const password = newPassword();
    await q('insert into borrowers (username, password_enc) values ($1, $2) on conflict (username) do nothing',
      [d.borrower_mobile, encrypt(password)]);
    const [b] = await q('select id, username, password_enc from borrowers where username = $1', [d.borrower_mobile]);
    d.borrower_id = b.id;

    const cols = Object.keys(d);
    const [{ id }] = await q(
      `insert into loans (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`)}) returning id`,
      Object.values(d));
    await q(`insert into emis (loan_id, seq, due_date)
             select $1, s.seq, s.due from unnest($2::date[]) with ordinality as s(due, seq)`, [id, dues]);
    const stored = decrypt(b.password_enc);
    return { loanId: id, username: b.username, password: stored, existingAccount: stored !== password };
  });
}

async function saveRanges({ ranges }) {
  if (!Array.isArray(ranges) || ranges.length > 100) fail('Invalid penalty ranges');
  const rows = ranges.map((r) => ({
    min: int(r.min, 'Starting amount', 0),
    max: int(r.max, 'Ending amount', 0),
    perDay: int(r.perDay, 'Penalty per day', 0),
  })).sort((a, b) => a.min - b.min);
  rows.forEach((r, i) => {
    if (r.max < r.min) fail(`Range ${r.min}-${r.max}: ending amount is below the starting amount`);
    if (i && r.min <= rows[i - 1].max) fail(`Ranges overlap at ₹${r.min}`);
  });
  await tx(async (q) => {
    await q('delete from penalty_ranges');
    for (const r of rows)
      await q('insert into penalty_ranges (min_amount, max_amount, per_day) values ($1,$2,$3)', [r.min, r.max, r.perDay]);
  });
  return listRanges();
}

async function listRanges() {
  const rows = await query('select * from penalty_ranges order by min_amount');
  return { ranges: rows.map((r) => ({ min: r.min_amount, max: r.max_amount, perDay: r.per_day })) };
}

const pushToken = (v) => {
  const s = String(v ?? '');
  if (!/^Expo(nent)?PushToken\[[^\]\s]{1,200}\]$/.test(s)) fail('Invalid notification token');
  return s;
};

// A phone belongs to whoever logged in on it last.
async function registerPush(b, u) {
  await query(
    `insert into push_tokens (token, role, borrower_id) values ($1,$2,$3)
     on conflict (token) do update set role = excluded.role, borrower_id = excluded.borrower_id`,
    [pushToken(b.pushToken), u.role, u.role === 'borrower' ? u.id : null]);
  return { ok: true };
}

async function unregisterPush(b) {
  await query('delete from push_tokens where token = $1', [pushToken(b.pushToken)]);
  return { ok: true };
}

const ADMIN = ['admin'], ANY = ['admin', 'borrower'];
const actions = {
  listLoans: [ANY, async (_, u) => ({
    loans: u.role === 'admin' ? await cards() : await cards('where borrower_id = $1', [u.id]),
  })],
  getLoan: [ANY, (b, u) => detail(u, b.loanId)],
  createLoan: [ADMIN, createLoan],
  registerPush: [ANY, registerPush],
  unregisterPush: [ANY, unregisterPush],
  getRanges: [ADMIN, listRanges],
  saveRanges: [ADMIN, saveRanges],

  completeEmi: [ADMIN, (b, u) => changeEmi(u, b.emiId, async (q, loan, emi) => {
    if (emi.paid_on) fail('This EMI is already completed');
    const on = payDate(b.date, loan);
    if (emi.payments.some((p) => toDay(p.paidOn) > toDay(on))) fail('Date is before a recorded part payment');
    await q('update emis set paid_on = $2 where id = $1', [emi.id, on]);
  })],

  partialPay: [ADMIN, (b, u) => changeEmi(u, b.emiId, async (q, loan, emi, computed) => {
    if (emi.paid_on) fail('This EMI is already completed');
    const amount = int(b.amount, 'Part payment');
    const { balance } = computed.emis.find((r) => r.id === emi.id);
    if (amount >= balance) fail(`₹${balance} is due. Use "Mark as completed" for full payment.`);
    await q('insert into payments (emi_id, amount, paid_on) values ($1,$2,$3)', [emi.id, amount, payDate(b.date, loan)]);
  })],

  // Reverses the latest entry on an EMI: completion first, then part payments.
  undoEmi: [ADMIN, (b, u) => changeEmi(u, b.emiId, async (q, _loan, emi) => {
    if (emi.paid_on) await q('update emis set paid_on = null where id = $1', [emi.id]);
    else if (emi.payments.length) await q('delete from payments where id = $1', [emi.payments.at(-1).id]);
    else fail('Nothing to undo');
  })],

  setLoanCompleted: [ADMIN, async (b, u) => {
    const loan = await loanFor(u, b.loanId);
    await query('update loans set closed_on = $2 where id = $1',
      [loan.id, b.completed ? (loan.closed_on ?? today()) : null]);
    return detail(u, loan.id);
  }],
};

export async function handle(body, token, ctx, verify) {
  if (body?.action === 'login') return login(body, ctx);
  const entry = Object.hasOwn(actions, body?.action) ? actions[body.action] : null;
  if (!entry) fail('Unknown action', 404);
  const user = verify(token);
  if (!user) fail('Please log in again', 401);
  const [roles, fn] = entry;
  if (!roles.includes(user.role)) fail('Not allowed', 403);
  return fn(body, user);
}
