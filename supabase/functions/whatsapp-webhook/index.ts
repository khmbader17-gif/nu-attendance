// يستقبل أحداث واتساب من Meta: حالات تسليم الإنذارات، ورد توجيهي على الرسائل الواردة (المساعد أصبح داخل الموقع)
import { createClient } from 'npm:@supabase/supabase-js@2';
import { SupabaseStore } from '../_shared/store.ts';
import { WhatsApp } from '../_shared/wa.ts';
import { handleWebhook } from '../_shared/webhook.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const env = Deno.env.toObject();
const store = new SupabaseStore(createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {auth: {persistSession: false}}));
const wa = new WhatsApp(env.WHATSAPP_TOKEN, env.WHATSAPP_PHONE_NUMBER_ID, env.WA_GRAPH_VERSION || 'v23.0');
const waitUntil = typeof EdgeRuntime !== 'undefined' ? (p: Promise<unknown>) => EdgeRuntime!.waitUntil(p) : undefined;

Deno.serve(req => handleWebhook(req, {store, wa, env, waitUntil}));
