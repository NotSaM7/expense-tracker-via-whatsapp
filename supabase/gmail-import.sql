-- Apply after schema.sql. Keep the receipt even if a transaction is deleted.
create table if not exists public.gmail_import_receipts (
  message_id text primary key
);
alter table public.gmail_import_receipts enable row level security;
revoke all on public.gmail_import_receipts from public, anon, authenticated;
grant select, insert on public.gmail_import_receipts to service_role;

create or replace function public.import_bank_email(
  p_message text, p_received timestamptz, p_account text, p_amount numeric, p_type text, p_category text
) returns boolean language plpgsql security invoker set search_path = public as $$
declare
  bank_id uuid;
  budget_id uuid;
  month_key text := to_char(now() at time zone 'UTC', 'YYYY-MM');
  delta numeric := case when p_type = 'credit' then p_amount else -p_amount end;
begin
  insert into gmail_import_receipts values (p_message) on conflict do nothing;
  if not found then return false; end if;
  select id into strict bank_id from accounts where name = p_account;
  insert into transactions(account_id, amount, type, category, message_raw, created_at)
    values (bank_id, p_amount, p_type, p_category, 'Gmail bank alert', p_received);
  update accounts set balance = balance + delta where id = bank_id;
  if to_char(p_received at time zone 'UTC', 'YYYY-MM') = month_key then
    lock table budget in share row exclusive mode;
    select id into budget_id from budget limit 1;
    if budget_id is null then
      insert into budget(monthly_limit, spent, current_month) values (10000, greatest(0, -delta), month_key);
    else
      update budget set spent = greatest(0, (case when current_month = month_key then spent else 0 end) - delta),
        current_month = month_key, updated_at = now() where id = budget_id;
    end if;
  end if;
  return true;
end;
$$;
revoke all on function public.import_bank_email(text,timestamptz,text,numeric,text,text) from public, anon, authenticated;
grant execute on function public.import_bank_email(text,timestamptz,text,numeric,text,text) to service_role;

-- Keep the five-argument entry point for importers running during rollout.
create or replace function public.import_bank_email(
  p_message text, p_received timestamptz, p_account text, p_amount numeric, p_type text
) returns boolean language sql security invoker set search_path = public as $$
  select public.import_bank_email(p_message,p_received,p_account,p_amount,p_type,null);
$$;
revoke all on function public.import_bank_email(text,timestamptz,text,numeric,text) from public, anon, authenticated;
grant execute on function public.import_bank_email(text,timestamptz,text,numeric,text) to service_role;

-- Serialize the credit card limit check with the debit on the same account.
create or replace function public.import_card_purchase(
  p_message text, p_received timestamptz, p_account text, p_amount numeric, p_type text, p_category text
) returns boolean language plpgsql security invoker set search_path = public as $$
declare
  available numeric;
begin
  if p_type is distinct from 'debit' or p_amount is null or p_amount <= 0 then
    raise exception 'Invalid card purchase';
  end if;
  select balance into strict available from accounts where name = p_account for update;
  if p_amount > available then
    insert into gmail_import_receipts values (p_message) on conflict do nothing;
    return false;
  end if;
  return public.import_bank_email(p_message,p_received,p_account,p_amount,p_type,p_category);
end;
$$;
revoke all on function public.import_card_purchase(text,timestamptz,text,numeric,text,text) from public, anon, authenticated;
grant execute on function public.import_card_purchase(text,timestamptz,text,numeric,text,text) to service_role;
