-- Run once in Supabase: SQL Editor -> paste -> Run.
create table if not exists borrowers (
  id serial primary key,
  username text not null unique,          -- borrower's mobile number
  password_enc text not null,             -- AES-256-GCM, so the admin can view it again
  created_at timestamptz not null default now()
);

create table if not exists loans (
  id serial primary key,
  borrower_id integer not null references borrowers(id),
  license_no text not null unique,
  name text not null,
  father_name text not null,
  address text not null,
  principal integer not null check (principal > 0),
  emi_amount integer not null check (emi_amount > 0),
  duration_days integer not null check (duration_days > 0),
  interval_days integer not null check (interval_days > 0),
  issue_date date not null,
  last_date date not null,
  penalty_per_day integer not null,       -- fixed when the loan is created
  guarantor_name text not null,
  guarantor_shop_address text not null,
  guarantor_home_address text not null,
  guarantor_mobile text not null,
  borrower_shop_address text not null,
  borrower_home_address text not null,
  borrower_mobile text not null,
  cheque_no text not null,
  cheque_branch text not null,
  cheque_bank text not null,
  witness1 text not null,
  witness2 text not null,
  signature text,                          -- data:image/... base64
  closed_on date,
  created_at timestamptz not null default now()
);

create table if not exists emis (
  id serial primary key,
  loan_id integer not null references loans(id) on delete cascade,
  seq integer not null,
  due_date date not null,
  paid_on date,                            -- set by "mark as completed"
  unique (loan_id, seq)
);

create table if not exists payments (      -- part payments
  id serial primary key,
  emi_id integer not null references emis(id) on delete cascade,
  amount integer not null check (amount > 0),
  paid_on date not null
);

create table if not exists penalty_ranges (
  id serial primary key,
  min_amount integer not null,
  max_amount integer not null,
  per_day integer not null
);

insert into penalty_ranges (min_amount, max_amount, per_day)
select * from (values
  (500, 4999, 20), (5000, 9999, 50), (10000, 19999, 100), (20000, 29999, 200),
  (30000, 39999, 300), (40000, 49999, 400), (50000, 59999, 500)
) v
where not exists (select 1 from penalty_ranges);

create table if not exists login_failures (
  key text not null,
  at timestamptz not null default now()
);

-- Block Supabase's public REST API; only the Vercel server reads these tables.
alter table borrowers enable row level security;
alter table loans enable row level security;
alter table emis enable row level security;
alter table payments enable row level security;
alter table penalty_ranges enable row level security;
alter table login_failures enable row level security;

-- Phone notifications
create table if not exists push_tokens (
  token text primary key,                  -- one per phone
  role text not null,
  borrower_id integer references borrowers(id) on delete cascade
);
create table if not exists reminder_log (  -- stops the same reminder going twice in a day
  token text not null,
  key text not null,
  sent_on date not null,
  primary key (token, key, sent_on)
);
alter table push_tokens enable row level security;
alter table reminder_log enable row level security;
