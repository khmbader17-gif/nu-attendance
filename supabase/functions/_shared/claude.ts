// deno-lint-ignore-file no-explicit-any
// استدعاء Claude API (Messages) — المفتاح يُقرأ من أسرار الخادم فقط
import type { FetchFn } from './wa.ts';

export interface ChatMsg { role: 'user' | 'assistant'; content: string }
export interface AskArgs { system: string; messages: ChatMsg[] }
export type AskFn = (a: AskArgs) => Promise<string>;

export function makeClaude(apiKey: string, model = 'claude-haiku-5-5', fetchFn: FetchFn = fetch): AskFn {
  return async ({system, messages}) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetchFn('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json'},
        body: JSON.stringify({model, max_tokens: 700, system, messages}),
      });
      if ((res.status === 429 || res.status === 529 || res.status >= 500) && attempt === 0) {
        await new Promise(r => setTimeout(r, 1200));
        continue;
      }
      const body: any = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error?.message || `Claude HTTP ${res.status}`);
      const text = (body.content || []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n').trim();
      if (!text) throw new Error('empty reply');
      return text;
    }
    throw new Error('Claude unavailable');
  };
}

/** استدعاء خام لواجهة Messages يدعم الأدوات (tool use) — يعيد جسم الرد كما هو */
export type RawCall = (body: any) => Promise<any>;
export function makeClaudeRaw(apiKey: string, fetchFn: FetchFn = fetch): RawCall {
  return async (body) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetchFn('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json'},
        body: JSON.stringify(body),
      });
      if ((res.status === 429 || res.status === 529 || res.status >= 500) && attempt < 2) {
        await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      const j: any = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j?.error?.message || `Claude HTTP ${res.status}`);
      return j;
    }
    throw new Error('Claude unavailable');
  };
}
