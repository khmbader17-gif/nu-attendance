// @ts-nocheck
/* ============================================================
   أثر NU — دالة المزامنة السحابية الآمنة (Supabase Edge Function: athar-sync)
   • كل طلب يمر من هنا؛ جدول البيانات مقفل تماماً أمام المفتاح العام (RLS بلا سياسات).
   • الدخول بحسابات أثر نفسها ← رمز موقَّع (HMAC) صالح 30 يوماً.
   • كل دور يستلم ما يخصه فقط: الطالب يرى سجلاته وحده، ولا يصله سرّ رمز QR.
   • التحقق من رمز QR وتسجيل الحضور يتمان هنا على الخادم.
   الإصدار 1.4 (تطبيقات الأدوار ومركز التحكم: تحديث كل الأجهزة وإحصاءات السحابة) — الإعداد: athar-setup.sql ثم انشر هذا الملف باسم athar-sync
   ============================================================ */
import postgres from 'npm:postgres@3.4.5';

const VERSION = 'athar-sync 1.4';
const DB_URL = Deno.env.get('SUPABASE_DB_URL') || Deno.env.get('ATHAR_DB_URL');
const sql = postgres(DB_URL, {prepare:false, max:4, idle_timeout:20, connect_timeout:10});
const CORS = {'Access-Control-Allow-Origin':'*', 'Access-Control-Allow-Methods':'POST, OPTIONS',
  'Access-Control-Allow-Headers':'authorization, x-client-info, apikey, content-type'};
const USER_COLS = ['staff', 'professors', 'students'];
const SECRET_FIELDS = ['passHash', 'passkeys', 'password'];
const STAFF_ONLY = new Set(['audit', 'waLogs', 'cases', 'flags', 'nudges']);
const STRUCT = new Set(['faculties', 'departments', 'courses', 'sections', 'calendarEvents', 'scheduleVersions']);

const json = (o, status=200)=>new Response(JSON.stringify(o), {status, headers:{...CORS, 'Content-Type':'application/json'}});
const fail = (code, msg, status=400)=>json({ok:false, code, error:msg}, status);
const enc = new TextEncoder();
const b64u = buf=>btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const ub64 = s=>atob(s.replace(/-/g,'+').replace(/_/g,'/'));

/* ---------- مطابقة خوارزميات التطبيق ---------- */
async function sha256hex(s){ const h = await crypto.subtle.digest('SHA-256', enc.encode(s)); return [...new Uint8Array(h)].map(b=>b.toString(16).padStart(2,'0')).join(''); }
const passHash = (u, p)=>sha256hex('nuo|' + String(u).trim().toLowerCase() + '|' + p);
function hashShort(str){ let h = 0; for(let i=0;i<str.length;i++){ h = (h<<5)-h+str.charCodeAt(i); h |= 0; } return Math.abs(h).toString(36).toUpperCase().slice(0,8); }
function muscatHM(d=new Date()){ return new Intl.DateTimeFormat('en-GB', {timeZone:'Asia/Muscat', hour:'2-digit', minute:'2-digit', hour12:false}).format(d); }

/* ---------- إشارة فورية لكل الأجهزة (Supabase Realtime Broadcast) ----------
   الإشارة لا تحمل أي بيانات — مجرد «تغيّر شيء»، والجهاز يسحب ما يخصه عبر الدالة بعد التحقق من هويته */
function serviceKey(){
  const k = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'); if(k) return k;
  try{ const j = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS')||'{}'); return j.default || Object.values(j)[0] || null; }catch(e){ return null; }
}
async function broadcast(event, payload={}){
  const url = Deno.env.get('SUPABASE_URL'), key = serviceKey(); if(!url || !key) return false;
  const ctl = new AbortController(), t = setTimeout(()=>ctl.abort(), 2500);
  try{
    const r = await fetch(url.replace(/\/+$/,'') + '/realtime/v1/api/broadcast', {method:'POST', signal:ctl.signal,
      headers:{'Content-Type':'application/json', apikey:key, Authorization:'Bearer '+key},
      body:JSON.stringify({messages:[{topic:'athar', event, payload:{...payload, t:Date.now()}, private:false}]})});
    return r.ok;
  }catch(e){ return false; }finally{ clearTimeout(t); }
}

/* ---------- الإعداد والرموز ---------- */
let CFG = null;
async function cfg(){
  if(CFG && CFG.at > Date.now()-15000) return CFG;
  const rows = await sql`select k, v from athar_config`;
  const m = {}; rows.forEach(r=>m[r.k] = r.v);
  let maint = null; try{ maint = m.maintenance ? JSON.parse(m.maintenance) : null; }catch(e){}
  CFG = {at:Date.now(), secret:m.token_secret, setup:m.setup_code, initialized:m.initialized==='true', tokenVer:m.token_version||'1', maint, reloadAt:+m.reload_at||0};
  return CFG;
}
async function hmac(key, msg){ const k = await crypto.subtle.importKey('raw', enc.encode(key), {name:'HMAC', hash:'SHA-256'}, false, ['sign']); return b64u(await crypto.subtle.sign('HMAC', k, enc.encode(msg))); }
async function signToken(p){ const c = await cfg(); const body = b64u(enc.encode(JSON.stringify({...p, v:c.tokenVer}))); return body + '.' + await hmac(c.secret, body); }
async function readToken(t){
  if(typeof t!=='string' || !t.includes('.')) return null;
  const [body, sig] = t.split('.'); const c = await cfg();
  if(await hmac(c.secret, body)!==sig) return null;
  try{ const p = JSON.parse(ub64(body)); if(p.v!==c.tokenVer || !p.e || p.e < Date.now()) return null; return p; }catch(e){ return null; }
}

/* ---------- الوصول للبيانات ---------- */
async function getRow(col, id){ const r = await sql`select data, deleted from athar_rows where col=${col} and id=${id}`; return r[0] && !r[0].deleted ? r[0].data : null; }
async function getRows(keys){
  if(!keys.length) return new Map();
  const cols = keys.map(k=>k[0]), ids = keys.map(k=>k[1]);
  const r = await sql`select r.col, r.id, r.data, r.deleted from athar_rows r join unnest(${cols}::text[], ${ids}::text[]) as k(col, id) on r.col=k.col and r.id=k.id`;
  const m = new Map(); r.forEach(x=>{ if(!x.deleted) m.set(x.col+'\u0001'+x.id, x.data); }); return m;
}
async function settings(){ return (await getRow('meta', 'settings')) || {}; }

/* ---------- الهوية ---------- */
async function findUser(role, username){
  const u = String(username||'').trim().toLowerCase(); if(!u) return null;
  if(role==='admin' || role==='supervisor'){
    const r = await sql`select data from athar_rows where col='staff' and not deleted and lower(data->>'username')=${u} and data->>'role'=${role} limit 1`;
    const x = r[0]?.data; return x && x.active!==false ? {row:x, col:'staff'} : null;
  }
  if(role==='professor'){ const r = await sql`select data from athar_rows where col='professors' and not deleted and lower(data->>'username')=${u} limit 1`; return r[0] ? {row:r[0].data, col:'professors'} : null; }
  if(role==='student' || role==='guardian'){
    const r = await sql`select data from athar_rows where col='students' and not deleted and (lower(data->>'username')=${u} or data->>'studentNo'=${String(username).trim()}) limit 1`;
    return r[0] ? {row:r[0].data, col:'students'} : null;
  }
  return null;
}
async function who(tok){
  const p = await readToken(tok); if(!p) return null;
  if(p.r==='guardian'){ const s = await getRow('students', p.s); return s ? {uid:'g_'+s.id, role:'guardian', sid:s.id, stu:s} : null; }
  const col = p.r==='professor' ? 'professors' : p.r==='student' ? 'students' : 'staff';
  const row = await getRow(col, p.u); if(!row) return null;
  if(col==='staff' && (row.active===false || row.role!==p.r)) return null;
  return {uid:p.u, role:p.r, sid:p.r==='student' ? p.u : null, stu:p.r==='student' ? row : null, row};
}
async function loginFails(key, ok){
  const k = 'fail:'+key;
  if(ok){ await sql`delete from athar_config where k=${k}`; return 0; }
  const r = await sql`insert into athar_config(k, v) values(${k}, '1') on conflict(k) do update set v=(case when athar_config.v ~ '^[0-9]+$' then athar_config.v::int+1 else 1 end)::text returning v`;
  return +r[0].v;
}
async function locked(key){ const r = await sql`select v from athar_config where k=${'lock:'+key}`; return r[0] && +r[0].v > Date.now() ? Math.ceil((+r[0].v - Date.now())/1000) : 0; }

/* ---------- ما يراه كل دور ---------- */
function strip(col, d, selfId){
  if(!USER_COLS.includes(col) || d.id===selfId) return d;
  const o = {...d}; SECRET_FIELDS.forEach(k=>delete o[k]); return o;
}
function cleanSettings(s){
  const o = {...s};
  Object.keys(o).forEach(k=>{ if(/token|secret|apikey|api_key|whatsapp|maintPub|aiKey/i.test(k)) delete o[k]; });
  return o;
}
function studentView(me, sid){
  const secs = new Set((me?.enrollments||[]).filter(e=>e.status!=='withdrawn' && e.status!=='dropped').map(e=>e.sectionId));
  return (col, d)=>{
    switch(col){
      case 'meta': return d && cleanSettings(d);
      case 'students': return d.id===sid ? d : null;
      case 'professors': case 'staff': { const o = {...d}; SECRET_FIELDS.forEach(k=>delete o[k]); delete o.phone; return o; }
      case 'attendance': return secs.has(d.sectionId) ? {...d, records:(d.records||[]).filter(r=>r.studentId===sid)} : null;
      case 'qrSessions': if(!secs.has(d.sectionId)) return null; { const o = {...d}; delete o.secret; return o; }
      case 'spotChecks': case 'pulse': return secs.has(d.sectionId) && (col!=='pulse' || d.kind==='agg') ? d : null;
      case 'assignments': return secs.has(d.sectionId) && d.published!==false ? d : null;
      case 'checkins': case 'excuseRequests': case 'letters': case 'appeals': case 'certificates': case 'submissions': case 'spotResponses': return d.studentId===sid ? d : null;
      case 'notifications': return (!d.to || d.to==='all' || d.to===sid || d.to==='students') ? d : null;
      case 'threads': case 'messages': case 'msgReads': return d;
      default: return STRUCT.has(col) ? d : null;
    }
  };
}
function viewFor(me){
  if(me.role==='admin' || me.role==='supervisor') return (col, d)=>col==='meta' ? d : strip(col, d, me.uid);
  if(me.role==='professor') return (col, d)=>{
    if(STAFF_ONLY.has(col) && col!=='cases' && col!=='nudges') return null;
    if(col==='meta') return cleanSettings(d);
    if(col==='notifications') return (!d.to || d.to==='all' || d.to===me.uid || d.to==='profs') ? d : null;
    return strip(col, d, me.uid);
  };
  return studentView(me.stu, me.sid);
}
// المراسلات تحتاج معرفة المحادثات المسموحة أولاً
async function threadFilter(me, rows){
  if(me.role==='admin' || me.role==='supervisor' || me.role==='professor') return rows;
  const secs = new Set((me.stu?.enrollments||[]).map(e=>e.sectionId));
  const ids = new Set(), uid = me.role==='guardian' ? me.uid : me.sid;
  const all = await sql`select id, data from athar_rows where col='threads' and not deleted`;
  all.forEach(t=>{ const d = t.data; if((d.members||[]).includes(uid) || (d.kind==='broadcast' && secs.has(d.sectionId))) ids.add(t.id); });
  return rows.filter(r=>{
    if(r.col==='threads') return r.deleted || ids.has(r.id);
    if(r.col==='messages') return r.deleted || ids.has(r.data?.threadId);
    if(r.col==='msgReads') return r.deleted || ids.has(r.data?.threadId);
    return true;
  });
}

/* ---------- قواعد الكتابة ---------- */
const keep = (incoming, existing, fields)=>{ const o = {...incoming}; if(existing) fields.forEach(k=>{ if(existing[k]!==undefined) o[k] = existing[k]; else delete o[k]; }); else fields.forEach(k=>delete o[k]); return o; };
function preserveSecrets(col, d, ex){
  if(!USER_COLS.includes(col) || !ex) return d;
  const o = {...d}; SECRET_FIELDS.forEach(k=>{ if(o[k]===undefined && ex[k]!==undefined) o[k] = ex[k]; }); return o;
}
async function rule(me, row, ex, ctx){
  const {col, id, deleted} = row; let d = row.data;
  if(!deleted && (!d || typeof d!=='object' || String(d.id ?? id)!==String(id)) && col!=='meta') return {no:'bad_row'};
  const R = me.role;
  const dev = R==='supervisor' && me.row?.dev===true && me.row?.active!==false;
  if(col==='staff' && deleted && id===me.uid) return {no:'self_delete'};
  if(R==='admin' || dev) return deleted ? {ok:true} : {ok:true, data:col==='meta' ? d : preserveSecrets(col, d, ex)};
  if(col==='audit') return !deleted && !ex ? {ok:true, data:{...d, by:d.by}} : {no:'audit_append_only'};
  if(R==='supervisor'){
    if(col==='staff' && id!==me.uid) return {no:'forbidden'};
    if(col==='staff' && !deleted){ const o = {...preserveSecrets(col, d, ex), role:ex?.role || 'supervisor', active:ex?.active, perms:ex?.perms, dev:ex?.dev}; Object.keys(o).forEach(k=>o[k]===undefined && delete o[k]); return {ok:true, data:o}; }
    return deleted ? {ok:true} : {ok:true, data:col==='meta' ? d : preserveSecrets(col, d, ex)};
  }
  if(R==='professor'){
    if(col==='meta'){ if(deleted) return {no:'forbidden'}; return {ok:true, data:{...ex, letterSeq:Math.max(+ex?.letterSeq||0, +d.letterSeq||0)}}; }
    if(col==='staff' || STRUCT.has(col) && col!=='calendarEvents' && col!=='sections') return {no:'forbidden'};
    if(col==='sections'){ if(deleted || !ex) return {no:'forbidden'}; return {ok:true, data:{...ex, schedule:d.schedule ?? ex.schedule}}; }
    if(col==='professors'){ if(id!==me.uid || deleted) return {no:'forbidden'}; return {ok:true, data:{...preserveSecrets(col, d, ex), departmentId:ex?.departmentId ?? d.departmentId, username:ex?.username ?? d.username}}; }
    if(col==='students'){ if(deleted || !ex) return {no:'forbidden'}; return {ok:true, data:{...keep(d, ex, ['passHash','passkeys','username','studentNo','enrollments'])}}; }
    return deleted ? {ok:true} : {ok:true, data:d};
  }
  // الطالب وولي الأمر
  const sid = me.sid, uid = me.role==='guardian' ? me.uid : sid;
  if(deleted) return {no:'forbidden'};
  if(col==='notifications'){ if(!ex) return {no:'forbidden'}; const rb = new Set(ex.readBy||[]); if((d.readBy||[]).includes(uid)) rb.add(uid); return {ok:true, data:{...ex, readBy:[...rb]}}; }
  if(col==='msgReads') return d.who===uid && ctx.threadOk(d.threadId) ? {ok:true, data:d} : {no:'forbidden'};
  if(col==='messages') return !ex && d.from===uid && ctx.threadOk(d.threadId) ? {ok:true, data:{...d, at:new Date().toISOString()}} : {no:'forbidden'};
  if(col==='threads'){
    if(!ex) return (d.members||[]).includes(uid) && d.createdBy===uid && d.kind!=='broadcast' ? {ok:true, data:d} : {no:'forbidden'};
    return (ex.members||[]).includes(uid) ? {ok:true, data:{...ex, status:d.status ?? ex.status, updatedAt:d.updatedAt ?? ex.updatedAt}} : {no:'forbidden'};
  }
  if(me.role==='guardian') return {no:'read_only'};
  switch(col){
    case 'students': {
      if(id!==sid || !ex) return {no:'forbidden'};
      const o = {...ex}; ['passHash','passkeys','phone','lang','prefs','a11y','notifPrefs','avatar'].forEach(k=>{ if(d[k]!==undefined) o[k] = d[k]; });
      if(!ex.boundDevice && d.boundDevice) o.boundDevice = d.boundDevice;
      return {ok:true, data:o};
    }
    case 'checkins': return ctx.checkin(d, ex);
    case 'flags': return !ex && (d.studentIds||[]).includes(sid) ? {ok:true, data:d} : {no:'forbidden'};
    case 'excuseRequests': case 'appeals':
      if(d.studentId!==sid) return {no:'forbidden'};
      if(!ex) return {ok:true, data:{...d, status:'pending', decidedBy:undefined, decidedAt:undefined}};
      return ex.status==='pending' ? {ok:true, data:{...d, status:'pending'}} : {no:'decided'};
    case 'letters': return ex && ex.studentId===sid ? {ok:true, data:{...ex, acknowledgedAt:ex.acknowledgedAt || d.acknowledgedAt || null}} : {no:'forbidden'};
    case 'submissions': {
      if(d.studentId!==sid) return {no:'forbidden'};
      const a = await getRow('assignments', d.assignmentId); if(!a || !ctx.secs.has(a.sectionId) || a.published===false) return {no:'forbidden'};
      if(ex?.grade!=null && a.released) return {no:'graded'};
      if(a.due && Date.parse(a.due) < Date.now() && !a.allowLate) return {no:'closed'};
      return {ok:true, data:{...keep(d, ex, ['grade','feedback','gradedBy','gradedAt']), late:!!(a.due && Date.parse(a.due) < Date.now()), at:new Date().toISOString()}};
    }
    case 'spotResponses': return !ex && d.studentId===sid ? {ok:true, data:d} : {no:'forbidden'};
    case 'pulse': return !ex && d.kind==='vote' && ctx.secs.has(d.sectionId) ? {ok:true, data:d} : {no:'forbidden'};
    default: return {no:'forbidden'};
  }
}

/* ---------- الإجراءات ---------- */
async function actStatus(){ const c = await cfg(); const n = await sql`select count(*)::int as n from athar_rows where not deleted`; return json({ok:true, version:VERSION, initialized:c.initialized, rows:n[0].n, now:new Date().toISOString(), maint:c.maint, reloadAt:c.reloadAt||0, rt:'athar'}); }

async function actBootstrap(b){
  const c = await cfg();
  if(!c.setup || b.setupCode!==c.setup) return fail('bad_setup', 'رمز الإعداد غير صحيح', 403);
  if(c.initialized && !b.force) return fail('initialized', 'السحابة مهيأة مسبقاً', 409);
  const dd = new Map(); (b.rows||[]).filter(r=>r && r.col && r.id!=null).forEach(r=>dd.set(r.col+'\u0001'+r.id, r)); const rows = [...dd.values()];
  if(b.first) await sql`delete from athar_rows`;
  for(let i=0; i<rows.length; i+=500){
    const part = rows.slice(i, i+500).map(r=>({col:String(r.col), id:String(r.id), data:r.data, deleted:false, updated_by:'bootstrap'}));
    await sql`insert into athar_rows ${sql(part, 'col', 'id', 'data', 'deleted', 'updated_by')} on conflict (col, id) do update set data=excluded.data, deleted=false, updated_at=clock_timestamp(), updated_by=excluded.updated_by`;
  }
  if(b.done){
    await sql`insert into athar_config(k, v) values('initialized', 'true') on conflict(k) do update set v='true'`;
    await sql`update athar_config set v=${crypto.randomUUID()} where k='setup_code'`;   // رمز الإعداد يُستعمل مرة واحدة
    CFG = null; broadcast('changed', {all:true});
  }
  return json({ok:true, received:rows.length});
}

async function actLogin(b){
  const c = await cfg(); if(!c.initialized) return fail('not_initialized', 'السحابة لم تُهيأ بعد', 409);
  const role = String(b.role||''), key = role+':'+String(b.username||'').trim().toLowerCase();
  const wait = await locked(key); if(wait) return fail('locked', `محاولات كثيرة — حاول بعد ${wait} ثانية`, 429);
  const f = await findUser(role, b.username); let ok = false, tok = null;
  if(f){
    if(role==='guardian'){ const pin = String(b.password||'').replace(/\D/g,''); ok = pin.length>=8 && String(f.row.guardianPhone||'').replace(/\D/g,'').endsWith(pin.slice(-8)); tok = {u:'g_'+f.row.id, r:'guardian', s:f.row.id}; }
    else { ok = f.row.passHash===await passHash(f.row.username, b.password||''); tok = {u:f.row.id, r:role}; }
  }
  if(!ok){
    const n = await loginFails(key, false);
    if(n>=5){ await sql`insert into athar_config(k, v) values(${'lock:'+key}, ${String(Date.now()+60000)}) on conflict(k) do update set v=excluded.v`; await loginFails(key, true); }
    await new Promise(r=>setTimeout(r, 400));
    return fail('bad_login', 'اسم المستخدم أو كلمة المرور غير صحيحة', 401);
  }
  await loginFails(key, true);
  const exp = Date.now() + 30*86400000;
  return json({ok:true, token:await signToken({...tok, e:exp}), exp, uid:tok.u, role});
}

async function actPull(b){
  const me = await who(b.token); if(!me) return fail('auth', 'انتهت الجلسة — سجّل الدخول مجدداً', 401);
  const since = b.since ? new Date(b.since) : null;
  const nowR = await sql`select clock_timestamp() as t`; const now = nowR[0].t;
  const raw = since
    ? await sql`select col, id, data, deleted from athar_rows where updated_at > ${since} order by updated_at`
    : await sql`select col, id, data, deleted from athar_rows where not deleted`;
  const view = viewFor(me), out = [];
  for(const r of raw){
    if(r.deleted){ out.push({col:r.col, id:r.id, deleted:true}); continue; }
    const v = view(r.col, r.data); if(v) out.push({col:r.col, id:r.id, data:v});
    else if(since) out.push({col:r.col, id:r.id, deleted:true});   // أصبح خارج نطاقه
  }
  const rows = await threadFilter(me, out);
  return json({ok:true, now, rows, me:{uid:me.uid, role:me.role}});
}

async function actVerify(b){
  const me = await who(b.token); if(!me || me.role!=='student') return fail('auth', 'للطلاب فقط', 401);
  const secs = new Set((me.stu.enrollments||[]).filter(e=>e.status!=='withdrawn').map(e=>e.sectionId));
  const s = await settings(), win = s.qrDynamicSeconds || 30, code = String(b.code||'').trim().toUpperCase();
  const qs = await sql`select data from athar_rows where col='qrSessions' and not deleted and (data->>'active')::boolean is true and (data->>'expiresAt') > ${new Date().toISOString()}`;
  const cand = qs.map(r=>r.data).filter(q=>secs.has(q.sectionId) && (!b.sessionId || q.id===b.sessionId));
  if(!cand.length) return json({ok:false, code:'no_session', error:'لا توجد جلسة مفتوحة لمقرراتك الآن'});
  const slot = Math.floor(Date.now()/(win*1000));
  const q = cand.find(x=>[0,-1].some(o=>hashShort(x.secret + ':' + (slot+o))===code));
  if(!q) return json({ok:false, code:'bad_code', error:'الرمز غير صحيح أو انتهت صلاحيته — امسح الرمز الحالي', sessionId:cand[0].id});
  const exp = Date.now() + 4*60000;
  const ticket = exp + '.' + await hmac((await cfg()).secret, 'ci|'+q.id+'|'+me.sid+'|'+exp);
  return json({ok:true, sessionId:q.id, sectionId:q.sectionId, ticket});
}

async function actPush(b){
  const me = await who(b.token); if(!me) return fail('auth', 'انتهت الجلسة — سجّل الدخول مجدداً', 401);
  const dd = new Map(); (b.rows||[]).filter(r=>r && r.col && r.id!=null).forEach(r=>dd.set(r.col+'\u0001'+r.id, r)); const rows = [...dd.values()].slice(0, 1500);
  const exist = await getRows(rows.map(r=>[String(r.col), String(r.id)]));
  const secs = new Set((me.stu?.enrollments||[]).map(e=>e.sectionId));
  let threadIds = null;
  const ctx = {secs,
    threadOk(tid){ return threadIds ? threadIds.has(tid) : false; },
    async checkin(d, ex){
      if(ex) return {no:'duplicate'};
      if(d.studentId!==me.sid) return {no:'forbidden'};
      const [expS, sig] = String(d.ticket||'').split('.');
      if(!sig || +expS < Date.now() || sig!==await hmac((await cfg()).secret, 'ci|'+d.sessionId+'|'+me.sid+'|'+expS)) return {no:'bad_ticket'};
      const q = await getRow('qrSessions', d.sessionId);
      if(!q || q.active===false || Date.parse(q.expiresAt) < Date.now()) return {no:'session_closed'};
      const st = await settings();
      const others = await sql`select data->>'studentId' as s from athar_rows where col='checkins' and not deleted and data->>'sessionId'=${d.sessionId} and data->>'deviceId'=${String(d.deviceId||'')} and data->>'studentId'<>${me.sid}`;
      if(others.length && d.deviceId){
        if(st.deviceSharePolicy==='block') return {no:'shared_device'};
        ctx.extra.push({col:'flags', id:'srv_sd_'+d.sessionId+'_'+me.sid, data:{id:'srv_sd_'+d.sessionId+'_'+me.sid, type:'shared_device', studentIds:[me.sid, ...others.map(o=>o.s)], detail:`جهاز واحد سجّل ${others.length+1} طلاب في الجلسة (تحقق الخادم)`, ref:d.sessionId, at:new Date().toISOString()}});
      }
      const lateMin = Math.floor((Date.now() - Date.parse(q.startedAt))/60000);
      const o = {...d, status:lateMin > (st.lateAfterMinutes||10) ? 'late' : 'present', time:muscatHM(), at:new Date().toISOString(), verified:'server'}; delete o.ticket;
      return {ok:true, data:o};
    },
    extra:[]};
  if(rows.some(r=>['messages','msgReads','threads'].includes(r.col)) && me.role!=='admin' && me.role!=='supervisor' && me.role!=='professor'){
    const uid = me.role==='guardian' ? me.uid : me.sid; threadIds = new Set();
    (await sql`select id, data from athar_rows where col='threads' and not deleted`).forEach(t=>{ const d = t.data; if((d.members||[]).includes(uid) || (d.kind==='broadcast' && secs.has(d.sectionId))) threadIds.add(t.id); });
    rows.filter(r=>r.col==='threads' && !exist.has('threads\u0001'+r.id) && (r.data?.members||[]).includes(uid)).forEach(r=>threadIds.add(String(r.id)));
  }
  const results = [], writes = [], dels = [];
  for(const r of rows){
    const col = String(r.col), id = String(r.id), ex = exist.get(col+'\u0001'+id) || null;
    let res; try{ res = await rule(me, {col, id, data:r.data, deleted:!!r.deleted}, ex, ctx); }catch(e){ res = {no:'error'}; }
    if(res.ok){
      if(r.deleted){ dels.push([col, id]); results.push({col, id, ok:true, deleted:true}); }
      else { writes.push({col, id, data:res.data, deleted:false, updated_by:me.uid}); const view = viewFor(me)(col, res.data); results.push({col, id, ok:true, data:stableStr(view)===stableStr(r.data) ? undefined : view}); }
    } else {
      const view = ex ? viewFor(me)(col, ex) : null;
      results.push({col, id, ok:false, reason:res.no, data:view || null});
    }
  }
  ctx.extra.forEach(x=>writes.push({...x, deleted:false, updated_by:'server'}));
  // يبقى حساب عمادة فعّال واحد على الأقل
  if(writes.some(w=>w.col==='staff') || dels.some(([c])=>c==='staff')){
    const all = new Map((await sql`select id, data from athar_rows where col='staff' and not deleted`).map(r=>[r.id, r.data]));
    writes.filter(w=>w.col==='staff').forEach(w=>all.set(w.id, w.data)); dels.filter(([c])=>c==='staff').forEach(([, id])=>all.delete(id));
    if(![...all.values()].some(x=>x && x.role==='admin' && x.active!==false)){
      const touched = new Set([...writes.filter(w=>w.col==='staff').map(w=>w.id), ...dels.filter(([c])=>c==='staff').map(([, id])=>id)]);
      for(let i=writes.length-1; i>=0; i--) if(writes[i].col==='staff') writes.splice(i, 1);
      for(let i=dels.length-1; i>=0; i--) if(dels[i][0]==='staff') dels.splice(i, 1);
      results.forEach((r, i)=>{ if(r.col==='staff' && touched.has(r.id)){ const ex = exist.get('staff\u0001'+r.id); results[i] = {col:'staff', id:r.id, ok:false, reason:'last_admin', data:ex ? viewFor(me)('staff', ex) : null}; } });
    }
  }
  if(writes.length || dels.length) await sql.begin(async t=>{
    for(let i=0; i<writes.length; i+=300){ const part = writes.slice(i, i+300);
      await t`insert into athar_rows ${t(part, 'col', 'id', 'data', 'deleted', 'updated_by')} on conflict (col, id) do update set data=excluded.data, deleted=false, updated_at=clock_timestamp(), updated_by=excluded.updated_by`; }
    for(const [col, id] of dels) await t`update athar_rows set deleted=true, data=null, updated_at=clock_timestamp(), updated_by=${me.uid} where col=${col} and id=${id}`;
  });
  if(writes.length || dels.length) await broadcast('changed', {by:me.role==='student' || me.role==='guardian' ? 's' : 'staff', n:writes.length+dels.length});
  return json({ok:true, results, now:(await sql`select clock_timestamp() as t`)[0].t});
}
function stableStr(v){
  if(v===null || typeof v!=='object') return JSON.stringify(v);
  if(Array.isArray(v)) return '['+v.map(stableStr).join(',')+']';
  return '{'+Object.keys(v).sort().filter(k=>v[k]!==undefined).map(k=>JSON.stringify(k)+':'+stableStr(v[k])).join(',')+'}';
}

async function actSetMaint(b){
  const me = await who(b.token); if(!me || (me.role!=='admin' && me.role!=='supervisor')) return fail('auth', 'للعمادة والمطورين فقط', 403);
  const f = b.maint; let v = null;
  if(f && (f.active || f.scheduled)){
    const iso = x=>x && !isNaN(Date.parse(x)) ? new Date(x).toISOString() : null;
    v = {active:!!f.active, scheduled:!!f.scheduled, title:String(f.title||'النظام قيد الصيانة').slice(0,120), message:String(f.message||'').slice(0,600),
      startsAt:iso(f.startsAt), endsAt:iso(f.endsAt), allow:(Array.isArray(f.allow) ? f.allow : ['admin']).filter(x=>['admin','supervisor','professor'].includes(x)),
      by:String(f.by||me.uid).slice(0,80), updatedAt:new Date().toISOString()};
  }
  await sql`insert into athar_config(k, v) values('maintenance', ${v ? JSON.stringify(v) : ''}) on conflict(k) do update set v=excluded.v`;
  CFG = null; await broadcast('maint', {on:!!v});
  return json({ok:true, maint:v});
}

/* ---------- واتساب عبر الخادم (Meta Cloud API) ----------
   الرمز سرّ في Supabase (WHATSAPP_TOKEN) ولا يصل لأي متصفح. */
const WA = ()=>({token:Deno.env.get('WHATSAPP_TOKEN')||'', phoneId:(Deno.env.get('WHATSAPP_PHONE_ID')||'').replace(/\D/g,''),
  template:Deno.env.get('WHATSAPP_TEMPLATE')||'attendance_warning', lang:Deno.env.get('WHATSAPP_LANG')||'ar',
  version:Deno.env.get('WHATSAPP_VERSION')||'v23.0', base:Deno.env.get('WHATSAPP_API_BASE')||'https://graph.facebook.com', max:+(Deno.env.get('WHATSAPP_MAX_PER_HOUR')||100)});
const WA_HINT = {190:'رمز الوصول منتهٍ أو غير صالح — أنشئ رمزاً جديداً وحدّث WHATSAPP_TOKEN', 131030:'الرقم غير مضاف لقائمة المستلمين المسموحين لرقم التجربة',
  132001:'القالب غير موجود أو لم يُعتمد بهذه اللغة', 132000:'عدد متغيرات القالب لا يطابق (المطلوب 8)', 131026:'الرقم ليس لديه واتساب', 100:'معرّف رقم الهاتف أو المعاملات غير صحيحة', 10:'الرمز لا يملك صلاحية whatsapp_business_messaging'};
function waPhone(p){ let d = String(p||'').replace(/\D/g,''); if(d.startsWith('00')) d = d.slice(2); if(/^968[79]\d{7}$/.test(d)) return d; if(/^[79]\d{7}$/.test(d)) return '968'+d; return null; }
const waMask = p=>p && p.length>6 ? p.slice(0,3)+'••••'+p.slice(-4) : '••••';
const waClean = v=>String(v??'').replace(/[\r\n\t]+/g,' ').replace(/ {2,}/g,' ').trim().slice(0,300) || '—';
async function waMeta(c, to, tpl){
  try{
    const r = await fetch(`${c.base}/${c.version}/${encodeURIComponent(c.phoneId)}/messages`, {method:'POST',
      headers:{Authorization:'Bearer '+c.token, 'Content-Type':'application/json'}, body:JSON.stringify({messaging_product:'whatsapp', recipient_type:'individual', to, type:'template', template:tpl})});
    const j = await r.json().catch(()=>({}));
    if(!r.ok){ const code = j?.error?.code; return {ok:false, error:(WA_HINT[code] ? WA_HINT[code]+' — ' : '') + (j?.error?.error_data?.details || j?.error?.message || 'HTTP '+r.status) + (code ? ` (${code})` : '')}; }
    return {ok:true, id:j?.messages?.[0]?.id || null};
  }catch(e){ return {ok:false, error:'تعذّر الاتصال بـ Meta: '+(e.message||e)}; }
}
function waTitle(l, st){
  if(l.type==='debar') return 'إشعار بتجاوز الحد المسموح للغياب';
  const k = +String(l.type||'w1').slice(1), n = (st.policy?.warnings||[1,2,3]).length;
  return k>=n ? 'إنذار نهائي بالغياب' : (['','إنذار أول بالغياب','إنذار ثانٍ بالغياب','إنذار ثالث بالغياب'][k] || 'إنذار بالغياب');
}
async function actWaStatus(b){
  const me = await who(b.token); if(!me || !['admin','supervisor','professor'].includes(me.role)) return fail('auth', 'للموظفين فقط', 403);
  const c = WA(); return json({ok:true, ready:!!(c.token && c.phoneId), phone:c.phoneId ? '••••'+c.phoneId.slice(-4) : null, template:c.template, lang:c.lang, tokenSet:!!c.token, phoneSet:!!c.phoneId});
}
async function actWaSend(b){
  const me = await who(b.token); if(!me || !['admin','supervisor','professor'].includes(me.role)) return fail('auth', 'للموظفين فقط', 403);
  const c = WA(); if(!c.token || !c.phoneId) return fail('wa_not_ready', 'أضف WHATSAPP_TOKEN وWHATSAPP_PHONE_ID في أسرار دوال Supabase', 409);
  const st = await settings();
  if(b.test){
    if(me.role==='professor') return fail('auth', 'الإرسال التجريبي للعمادة', 403);
    const to = waPhone(b.test.to); if(!to) return fail('bad_phone', 'رقم عُماني غير صحيح');
    const tpl = b.test.hello ? {name:'hello_world', language:{code:'en_US'}}
      : {name:c.template, language:{code:c.lang}, components:[{type:'body', parameters:['ولي الأمر', st.deanship, 'رسالة تجريبية', 'طالب تجريبي', '000000', 'TEST101 مقرر تجريبي', '0%', 'TEST-'+String(Date.now()).slice(-5)].map(t=>({type:'text', text:waClean(t)}))}]};
    const r = await waMeta(c, to, tpl), id = 'wa_test_'+Date.now();
    await sql`insert into athar_rows ${sql([{col:'waLogs', id, data:{id, kind:'test', at:new Date().toISOString(), to:waMask(to), status:r.ok?'sent':'failed', waMessageId:r.id||null, error:r.error||null, channel:'server', by:me.uid}, deleted:false, updated_by:'server'}], 'col','id','data','deleted','updated_by')}`;
    broadcast('changed', {wa:1});
    return json({ok:true, results:[{id, status:r.ok?'sent':'failed', error:r.error||undefined, waMessageId:r.id}]});
  }
  const results = [], writes = [];
  const recent = await sql`select count(*)::int as n from athar_rows where col='waLogs' and not deleted and data->>'channel'='server' and data->>'status'<>'failed' and (data->>'at') > ${new Date(Date.now()-3600000).toISOString()}`;
  let sentHour = recent[0].n;
  const ids = (b.letterIds||[]).slice(0, 100).map(String);
  const letters = ids.length ? await getRows(ids.map(id=>['letters', id])) : new Map();
  const jobs = [];
  for(const id of ids){ const l = letters.get('letters\u0001'+id); if(l) jobs.push({logId:'wa_'+l.id, kind:'letter', stuId:l.studentId, sectionId:l.sectionId, title:waTitle(l, st), rate:l.absenceRate, ref:l.refNo, extra:{letterId:l.id}}); else results.push({id:'wa_'+id, status:'failed', error:'الخطاب غير موجود في السحابة بعد — أعد المحاولة بعد ثوانٍ'}); }
  if(b.alert?.studentId && b.alert?.sectionId){ const day = new Date().toISOString().slice(0,10); jobs.push({logId:`wa_alert_${b.alert.studentId}_${b.alert.sectionId}_${day}`, kind:'alert', stuId:String(b.alert.studentId), sectionId:String(b.alert.sectionId), title:'تنبيه بشأن الغياب', rate:b.alert.rate ?? '—', ref:'تنبيه '+day, extra:{}}); }
  const prevs = await getRows(jobs.map(j=>['waLogs', j.logId]));
  for(const j of jobs){
    const prev = prevs.get('waLogs\u0001'+j.logId);
    if(prev && ['sent','delivered','read'].includes(prev.status)){ results.push({id:j.logId, status:'duplicate'}); continue; }
    const sec = await getRow('sections', j.sectionId);
    if(me.role==='professor' && !(sec && (sec.professorId===me.uid || (sec.schedule||[]).some(x=>x.professorId===me.uid)))){ results.push({id:j.logId, status:'failed', error:'ليست من شعبك'}); continue; }
    if(sentHour >= c.max){ results.push({id:j.logId, status:'failed', error:`بلغ حد الإرسال (${c.max} في الساعة)`}); continue; }
    const stu = await getRow('students', j.stuId), crs = sec ? await getRow('courses', sec.courseId) : null, phone = waPhone(stu?.guardianPhone);
    if(j.kind==='alert' && !(stu?.enrollments||[]).some(e=>e.sectionId===j.sectionId)){ results.push({id:j.logId, status:'failed', error:'الطالب غير مسجّل في الشعبة'}); continue; }
    const log = {id:j.logId, kind:j.kind, studentId:j.stuId, sectionId:j.sectionId, ...j.extra, at:new Date().toISOString(), attempts:(prev?.attempts||0)+1, channel:'server', by:me.uid};
    if(!stu || !phone) Object.assign(log, {status:'failed', error:'لا يوجد رقم هاتف عُماني صالح لولي الأمر', to:''});
    else {
      const params = [stu.guardianName||'ولي الأمر', st.deanship, j.title, stu.name, stu.studentNo, `${crs?.code||''} ${crs?.name||''}`, `${j.rate}%`, j.ref];
      const r = await waMeta(c, phone, {name:c.template, language:{code:c.lang}, components:[{type:'body', parameters:params.map(t=>({type:'text', text:waClean(t)}))}]});
      Object.assign(log, {to:waMask(phone), status:r.ok?'sent':'failed', waMessageId:r.id||null, error:r.error||null});
      if(r.ok) sentHour++;
    }
    writes.push({col:'waLogs', id:j.logId, data:log, deleted:false, updated_by:'server'});
    results.push({id:j.logId, status:log.status, error:log.error||undefined});
  }
  if(writes.length){ await sql`insert into athar_rows ${sql(writes, 'col','id','data','deleted','updated_by')} on conflict (col, id) do update set data=excluded.data, deleted=false, updated_at=clock_timestamp(), updated_by='server'`; broadcast('changed', {wa:writes.length}); }
  return json({ok:true, results});
}

const isDevOrAdmin = me=>!!me && (me.role==='admin' || (me.role==='supervisor' && me.row?.dev===true && me.row?.active!==false));
async function actForceReload(b){
  const me = await who(b.token); if(!isDevOrAdmin(me)) return fail('auth', 'للمطوّرين والعمادة فقط', 403);
  const at = Date.now();
  await sql`insert into athar_config(k, v) values('reload_at', ${String(at)}) on conflict(k) do update set v=excluded.v`; CFG = null;
  await broadcast('reload', {at});
  return json({ok:true, at});
}
async function actCtlStats(b){
  const me = await who(b.token); if(!isDevOrAdmin(me)) return fail('auth', 'للمطوّرين والعمادة فقط', 403);
  const cols = {}; (await sql`select col, count(*)::int as n from athar_rows where not deleted group by col`).forEach(r=>cols[r.col] = r.n);
  const recent = (await sql`select col, updated_at as at, updated_by as by from athar_rows where col not in ('audit') order by updated_at desc limit 12`).map(r=>({col:r.col, at:r.at, by:r.by}));
  return json({ok:true, cols, recent, version:VERSION});
}
async function actRevokeAll(b){
  const me = await who(b.token); if(!isDevOrAdmin(me)) return fail('auth', 'للمطوّرين والعمادة فقط', 403);
  await sql`insert into athar_config(k, v) values('token_version', ${String(Date.now())}) on conflict(k) do update set v=excluded.v`; CFG = null;
  return json({ok:true});
}

export async function handle(req){
  if(req.method==='OPTIONS') return new Response('ok', {headers:CORS});
  if(req.method!=='POST') return fail('method', 'POST only', 405);
  let b; try{ b = await req.json(); }catch(e){ return fail('bad_json', 'طلب غير صالح'); }
  try{
    switch(b.action){
      case 'status': return await actStatus();
      case 'bootstrap': return await actBootstrap(b);
      case 'login': return await actLogin(b);
      case 'pull': return await actPull(b);
      case 'push': return await actPush(b);
      case 'verify': return await actVerify(b);
      case 'revokeAll': return await actRevokeAll(b);
      case 'setMaint': return await actSetMaint(b);
      case 'waSend': return await actWaSend(b);
      case 'waStatus': return await actWaStatus(b);
      case 'forceReload': return await actForceReload(b);
      case 'ctlStats': return await actCtlStats(b);
      default: return fail('bad_action', 'إجراء غير معروف');
    }
  }catch(e){
    console.error(e);
    if(/athar_config|athar_rows/.test(String(e.message)) && /does not exist/.test(String(e.message))) return fail('no_tables', 'لم يُنفَّذ ملف athar-setup.sql بعد', 500);
    return fail('server', 'خطأ في الخادم: ' + String(e.message||e).slice(0, 200), 500);
  }
}
if(!Deno.env.get('ATHAR_NO_SERVE')) Deno.serve(handle);
