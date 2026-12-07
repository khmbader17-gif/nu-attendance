-- نفّذ بعد سكربت nu_records الأساسي (الموجود في إعدادات النظام)
-- محادثات مساعد واتساب: لا يصل إليها إلا الخادم (لا توجد سياسات للمفتاح العام)
create table if not exists public.nu_wa_chats (
  phone      text primary key,
  chat       jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.nu_wa_chats enable row level security;

-- فهارس لتسريع بحث الخادم داخل بيانات JSON
create index if not exists nu_records_students_phone  on public.nu_records ((data->>'phone'))         where col = 'students';
create index if not exists nu_records_students_gphone on public.nu_records ((data->>'guardianPhone')) where col = 'students';
create index if not exists nu_records_att_section     on public.nu_records ((data->>'sectionId'))     where col = 'attendance';
create index if not exists nu_records_by_student      on public.nu_records ((data->>'studentId'))     where col in ('letters','excuseRequests');
create index if not exists nu_records_wa_msg          on public.nu_records ((data->>'waMessageId'))   where col = 'waLogs';

-- حذف المحادثات الأقدم من 30 يوماً (شغّله دورياً أو عبر pg_cron)
-- delete from public.nu_wa_chats where updated_at < now() - interval '30 days';
