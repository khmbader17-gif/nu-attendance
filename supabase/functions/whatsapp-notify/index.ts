// يُستدعى من نظام الحضور لإرسال إنذارات الغياب لأولياء الأمور عبر واتساب
import { createClient } from 'npm:@supabase/supabase-js@2';
import { SupabaseStore } from '../_shared/store.ts';
import { WhatsApp } from '../_shared/wa.ts';
import { handleNotify } from '../_shared/notify.ts';

const env = Deno.env.toObject();
const store = new SupabaseStore(createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {auth: {persistSession: false}}));
const wa = new WhatsApp(env.WHATSAPP_TOKEN, env.WHATSAPP_PHONE_NUMBER_ID, env.WA_GRAPH_VERSION || 'v23.0');

Deno.serve(req => handleNotify(req, {store, wa, env}));
