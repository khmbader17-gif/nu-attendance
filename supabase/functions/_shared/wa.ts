// deno-lint-ignore-file no-explicit-any
// WhatsApp Business Platform (Cloud API) — إرسال الرسائل والتحقق من توقيع Meta

export type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface SendResult { ok: boolean; id?: string; error?: string; status?: number }

export class WhatsApp {
  constructor(private token: string, private phoneNumberId: string,
              private version = 'v23.0', private fetchFn: FetchFn = fetch) {}

  async send(payload: Record<string, unknown>): Promise<SendResult> {
    try {
      const res = await this.fetchFn(`https://graph.facebook.com/${this.version}/${this.phoneNumberId}/messages`, {
        method: 'POST',
        headers: {'Authorization': `Bearer ${this.token}`, 'Content-Type': 'application/json'},
        body: JSON.stringify({messaging_product: 'whatsapp', recipient_type: 'individual', ...payload}),
      });
      const body: any = await res.json().catch(() => ({}));
      if (!res.ok) return {ok: false, status: res.status, error: body?.error?.error_data?.details || body?.error?.message || `HTTP ${res.status}`};
      return {ok: true, id: body?.messages?.[0]?.id};
    } catch (e) {
      return {ok: false, error: String((e as Error)?.message || e)};
    }
  }

  /** معاملات القوالب لا تقبل أسطراً جديدة أو مسافات متتالية — نُنظّفها هنا */
  sendTemplate(to: string, name: string, lang: string, params: string[]) {
    return this.send({to, type: 'template', template: {name, language: {code: lang},
      components: [{type: 'body', parameters: params.map(p => ({type: 'text', text: cleanParam(p)}))}]}});
  }

  sendText(to: string, body: string) {
    return this.send({to, type: 'text', text: {body: body.slice(0, 4000), preview_url: false}});
  }
}

export function cleanParam(s: unknown): string {
  return String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 300) || '—';
}

/** يقبل الأرقام العُمانية بصيغة 968XXXXXXXX أو XXXXXXXX (تبدأ بـ 7 أو 9) */
export function normalizeOmanPhone(p: unknown): string | null {
  const d = String(p ?? '').replace(/\D/g, '').replace(/^00/, '');
  if (/^968[79]\d{7}$/.test(d)) return d;
  if (/^[79]\d{7}$/.test(d)) return '968' + d;
  return null;
}
export const maskPhone = (p: string) => p.length > 6 ? p.slice(0, 3) + '••••' + p.slice(-4) : '••••';

const enc = new TextEncoder();
export async function verifySignature(appSecret: string, rawBody: string, header: string | null): Promise<boolean> {
  if (!appSecret || !header?.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(appSecret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(rawBody)));
  const hex = Array.from(sig).map(b => b.toString(16).padStart(2, '0')).join('');
  const given = header.slice(7).toLowerCase();
  if (given.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}
