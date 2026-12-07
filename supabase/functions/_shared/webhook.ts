// deno-lint-ignore-file no-explicit-any
// Webhook واتساب: يحدّث حالات تسليم الإنذارات، ويرد على الرسائل الواردة برد توجيهي (المساعد أصبح داخل الموقع)
import type { Chat, Store } from './store.ts';
import { WhatsApp, verifySignature } from './wa.ts';

export interface WebhookDeps {
  store: Store; wa: WhatsApp; ask?: unknown; env: Record<string, string | undefined>;
  waitUntil?: (p: Promise<unknown>) => void; now?: () => number;
}

const RANK: Record<string, number> = {failed: 0, sent: 1, delivered: 2, read: 3};

export async function handleWebhook(req: Request, deps: WebhookDeps): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === 'GET') {
    const ok = url.searchParams.get('hub.mode') === 'subscribe' && url.searchParams.get('hub.verify_token') === deps.env.WHATSAPP_VERIFY_TOKEN;
    return ok ? new Response(url.searchParams.get('hub.challenge') || '', {status: 200}) : new Response('forbidden', {status: 403});
  }
  if (req.method !== 'POST') return new Response('method', {status: 405});
  const raw = await req.text();
  if (!(await verifySignature(deps.env.WHATSAPP_APP_SECRET || '', raw, req.headers.get('x-hub-signature-256')))) {
    return new Response('bad signature', {status: 401});
  }
  let body: any;
  try { body = JSON.parse(raw); } catch { return new Response('bad json', {status: 400}); }
  const work = processPayload(body, deps).catch(e => console.error('webhook error', e));
  if (deps.waitUntil) { deps.waitUntil(work); } else { await work; }
  return new Response('ok', {status: 200});   // نرد فوراً حتى لا تعيد Meta الإرسال
}

async function processPayload(body: any, deps: WebhookDeps) {
  for (const entry of body.entry || []) for (const change of entry.changes || []) {
    const v = change.value || {};
    for (const st of v.statuses || []) await updateStatus(st, deps);
    for (const msg of v.messages || []) await handleIncoming(msg, deps);
  }
}

async function updateStatus(st: any, {store}: WebhookDeps) {
  const log = await store.findWaLogByMessageId(st.id);
  if (!log) return;
  if (st.status === 'failed') { log.status = 'failed'; log.error = st.errors?.[0]?.title || st.errors?.[0]?.message || 'فشل التسليم'; }
  else if ((RANK[st.status] ?? -1) > (RANK[log.status] ?? -1)) log.status = st.status;
  else return;
  log.statusAt = new Date(Number(st.timestamp) * 1000 || Date.now()).toISOString();
  await store.putWaLog(log);
}

/* المساعد انتقل إلى داخل الموقع: رقم واتساب للإشعارات الرسمية فقط.
   أي رسالة واردة تتلقى رداً توجيهياً واحداً كل 12 ساعة (بلا استدعاء Claude ولا كشف بيانات). */
const REDIRECT_EVERY = 12 * 3600_000;
async function handleIncoming(msg: any, deps: WebhookDeps) {
  const {store, wa} = deps;
  const now = deps.now ? deps.now() : Date.now();
  const from = String(msg.from || '').replace(/\D/g, '');
  if (!from) return;
  const chat: Chat = (await store.getChat(from)) || {phone: from, history: [], seen: [], hits: []};
  if (chat.seen.includes(msg.id)) return;                       // رسالة مكررة من Meta
  chat.seen = [...chat.seen, msg.id].slice(-50);
  chat.hits = [...chat.hits.filter(t => now - t < 3600_000), now];
  if (chat.warnedAt && now - chat.warnedAt < REDIRECT_EVERY) { await store.putChat(chat); return; }
  const people = await store.findStudentsByPhone(from);
  const settings = await store.getSettings();
  const site = deps.env.SITE_URL ? `\n${deps.env.SITE_URL}` : '';
  const office = settings?.deanship || 'عمادة القبول والتسجيل';
  const text = people.role === 'student'
    ? `مرحباً 👋 هذا الرقم مخصص لإشعارات الحضور الرسمية فقط.\nمساعد الحضور أصبح داخل «نظام الحضور الذكي»: سجّل الدخول واضغط زر المساعد 🤖 لتسأل عن غيابك ورصيدك وجدولك، أو راسل أستاذك ومكتب الحضور من صفحة «المراسلة».${site}`
    : people.role === 'guardian'
    ? `مرحباً بكم. هذا الرقم مخصص لإشعارات الحضور الرسمية ولا يستقبل الاستفسارات.\nللاستفسار عن حضور ابنكم يرجى التواصل مع مكتب الحضور والغياب في ${office}.`
    : `مرحباً بك. هذا الرقم مخصص لإشعارات الحضور الرسمية، وهو غير مسجّل في نظام الحضور كطالب أو ولي أمر.\nلتحديث رقمك يرجى مراجعة ${office}.`;
  chat.warnedAt = now;
  const sent = await wa.sendText(from, text);
  if (!sent.ok) console.error('send failed', sent.error);
  await store.putChat(chat);
}
