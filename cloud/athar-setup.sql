-- ============================================================
-- أثر NU — إعداد السحابة الآمنة (نفّذه مرة واحدة في Supabase → SQL Editor → Run)
-- الجداول مقفلة تماماً أمام المفتاح العام؛ الوصول فقط عبر الدالة athar-sync
-- ============================================================
create table if not exists public.athar_rows (
  col        text        not null,
  id         text        not null,
  data       jsonb,
  deleted    boolean     not null default false,
  updated_at timestamptz not null default clock_timestamp(),
  updated_by text,
  primary key (col, id)
);
create index if not exists athar_rows_updated on public.athar_rows (updated_at);
create index if not exists athar_rows_user on public.athar_rows (col, lower(data->>'username'));

create table if not exists public.athar_config (
  k text primary key,
  v text not null
);

-- إقفال: تفعيل RLS دون أي سياسة = لا قراءة ولا كتابة بالمفتاح العام
alter table public.athar_rows   enable row level security;
alter table public.athar_config enable row level security;
revoke all on public.athar_rows, public.athar_config from anon, authenticated;

-- سرّ توقيع الجلسات (يُولَّد مرة واحدة) ورمز الإعداد لرفع البيانات أول مرة
insert into public.athar_config (k, v)
  values ('token_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  on conflict (k) do nothing;
insert into public.athar_config (k, v) values ('setup_code', '{{SETUP_CODE}}')
  on conflict (k) do update set v = excluded.v;

select 'تم إعداد سحابة أثر ✓' as result;
