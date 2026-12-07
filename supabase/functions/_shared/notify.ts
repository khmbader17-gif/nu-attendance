// deno-lint-ignore-file no-explicit-any
// إرسال إنذارات الغياب لأولياء الأمور عبر قالب واتساب معتمد من Meta
import type { Store } from './store.ts';
import { WhatsApp, maskPhone, normalizeOmanPhone } from './wa.ts';
import { letterTitle, sectionStats } from './stats.ts';
import { omanISO, omanNow } from './context.ts';

export interface NotifyDeps { store: Store; wa: WhatsApp; env: Record<string, string | undefined>; now?: () => number }

export const CORS = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS'};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {...CORS, 'Content-Type': 'application/json'}});
const DONE = new Set(['sent', 'delivered', 'read']);

export async function handleNotify(req: Request, deps: NotifyDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, {status: 204, headers: CORS});
  if (req.method !== 'POST') return json({error: 'method'}, 405);
  const {store, wa, env} = deps;
  const now = deps.now ? deps.now() : Date.now();
  if (env.SUPABASE_ANON_KEY && req.headers.get('apikey') !== env.SUPABASE_ANON_KEY) return json({error: 'unauthorized'}, 401);
  let body: any;
  try { body = await req.json(); } catch { return json({error: 'bad json'}, 400); }

  const settings = await store.getSettings();
  if (!settings?.whatsapp?.enabled) return json({error: 'whatsapp disabled in settings'}, 409);
  const maxPerHour = Number(env.WA_MAX_PER_HOUR || 300);
  if (await store.countSendsSince(new Date(now - 3600_000).toISOString()) >= maxPerHour) return json({error: 'hourly limit reached'}, 429);

  const template = env.WA_TEMPLATE_WARNING || 'attendance_warning';
  const lang = env.WA_TEMPLATE_LANG || 'ar';
  const pol = settings.policy;
  const results: any[] = [];

  const sendFor = async (logId: string, kind: string, student: any, sectionId: string, title: string, rate: number, ref: string, extra: any) => {
    const prev = await store.getWaLog(logId);
    if (prev && DONE.has(prev.status)) { results.push({id: logId, status: 'duplicate'}); return; }
    const log: any = {id: logId, kind, studentId: student?.id, sectionId, ...extra, at: new Date(now).toISOString(), attempts: (prev?.attempts || 0) + 1};
    const phone = normalizeOmanPhone(student?.guardianPhone);
    if (!student || !phone) {
      Object.assign(log, {status: 'failed', error: 'لا يوجد رقم هاتف عُماني صالح لولي الأمر', to: ''});
    } else {
      const sections = await store.getSections([sectionId]);
      const course = (await store.getCourses([sections[0]?.courseId]))[0] || {};
      const r = await wa.sendTemplate(phone, template, lang, [
        student.guardianName || 'ولي الأمر', settings.deanship, title, student.name, student.studentNo,
        `${course.code || ''} ${course.name || ''}`, `${rate}%`, ref]);
      Object.assign(log, {to: maskPhone(phone), status: r.ok ? 'sent' : 'failed', waMessageId: r.id || null, error: r.error || null});
    }
    await store.putWaLog(log);
    results.push({id: logId, status: log.status, error: log.error || undefined});
  };

  for (const letter of await store.getLetters((body.letterIds || []).slice(0, 100).map(String))) {
    const student = await store.getStudent(letter.studentId);
    await sendFor('wa_' + letter.id, 'letter', student, letter.sectionId, letterTitle(letter, pol), letter.absenceRate, letter.refNo, {letterId: letter.id});
  }
  if (body.alert?.studentId && body.alert?.sectionId) {
    const student = await store.getStudent(String(body.alert.studentId));
    const sid = String(body.alert.sectionId);
    const enr = student?.enrollments?.find((e: any) => e.sectionId === sid);
    if (!enr) results.push({id: 'alert', status: 'failed', error: 'الطالب غير مسجّل في الشعبة'});
    else {
      const sec = (await store.getSections([sid]))[0];
      const st = sectionStats(student.id, sec, await store.getAttendanceForSections([sid]), settings, enr);
      const day = omanISO(omanNow(now));
      await sendFor(`wa_alert_${student.id}_${sid}_${day}`, 'alert', student, sid, 'تنبيه بشأن الغياب', st.absenceRate, `تنبيه ${day}`, {});
    }
  }
  return json({results});
}
