// مساعد الحضور داخل الموقع — Claude مع أدوات قراءة محصورة بصلاحيات المستخدم
// الأسرار: ANTHROPIC_API_KEY (إلزامي)، ASSISTANT_MODEL (اختياري، الافتراضي claude-sonnet-5-5)
import { createClient } from 'npm:@supabase/supabase-js@2';
import { SupabaseStore, loadSnapshot } from '../_shared/store.ts';
import { makeClaudeRaw } from '../_shared/claude.ts';
import { SNAPSHOT_COLS, handleAssistant } from '../_shared/assistant.ts';

const env = Deno.env.toObject();
const store = new SupabaseStore(createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {auth: {persistSession: false}}));
const call = makeClaudeRaw(env.ANTHROPIC_API_KEY || '');
const limiter = new Map<string, number[]>();   // حد الأسئلة لكل مستخدم في الساعة (لكل نسخة تشغيل)

// الإنتاج: ASSISTANT_REQUIRE_AUTH=1 — تُؤخذ الهوية من JWT صادر عن Supabase Auth، ويُخزَّن ربط الحساب في
// app_metadata: {nu_id: 'stu_20230001', nu_role: 'student'} (يضبطه الخادم فقط؛ لا يستطيع المستخدم تعديله).
const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {auth: {persistSession: false}});
const identify = env.ASSISTANT_REQUIRE_AUTH === '1' ? async (req: Request) => {
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const {data, error} = await admin.auth.getUser(jwt);
  const m = data?.user?.app_metadata || {};
  return error || !m.nu_id || !m.nu_role ? null : {id: String(m.nu_id), role: m.nu_role};
} : undefined;

Deno.serve(req => handleAssistant(req, {load: () => loadSnapshot(store, SNAPSHOT_COLS), call, env, limiter, identify}));
