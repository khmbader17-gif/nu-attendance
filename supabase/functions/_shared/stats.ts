// deno-lint-ignore-file no-explicit-any
// نسخة الخادم من منطق احتساب الغياب في index.html — يجب أن تبقى مطابقة له.

export const PERIOD_TIMES: Record<number, string> = {1:'08:00',2:'09:00',3:'10:00',4:'11:00',5:'12:00',6:'13:00',7:'14:00',8:'15:00'};
export const DAY_KEYS = ['sun','mon','tue','wed','thu','fri','sat'];
export const DAY_AR: Record<string, string> = {sun:'الأحد',mon:'الاثنين',tue:'الثلاثاء',wed:'الأربعاء',thu:'الخميس',fri:'الجمعة',sat:'السبت'};
export const round1 = (x: number) => Math.round(x * 10) / 10;

export function parseLocalDate(iso: string): Date {
  const [y, m, d] = String(iso).split('-').map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

export function plannedHours(section: any, settings: any): number {
  const per = (section?.schedule || []).reduce((a: number, x: any) => a + (x.hours || 1), 0) || 1;
  return per * (settings.semesterWeeks || 16);
}

export interface Standing { key: string; stage: number; debarred: boolean; label: string }

export function standing(st: any, policy: any, enrollment: any): Standing {
  if (enrollment?.status === 'withdrawn') return {key: 'W', stage: 0, debarred: false, label: 'منسحب (W)'};
  const stage = policy.warnings.filter((w: number) => st.absenceRate >= w).length;
  if (st.absenceRate > policy.limit) {
    if (enrollment?.debarLifted) return {key: 'lifted', stage, debarred: false, label: 'رُفع الحرمان (قرار لجنة)'};
    return {key: 'debar', stage, debarred: true, label: policy.consequence === 'WA' ? 'انسحاب إجباري (WA)' : 'محروم'};
  }
  const n = policy.warnings.length;
  const label = stage === 0 ? 'منتظم' : stage === n ? 'إنذار نهائي' : ['', 'إنذار أول', 'إنذار ثانٍ', 'إنذار ثالث'][stage];
  return {key: 'w' + stage, stage, debarred: false, label};
}

/** entries = سجلات الحضور الخاصة بهذه الشعبة فقط */
export function sectionStats(studentId: string, section: any, entries: any[], settings: any, enrollment: any) {
  const sorted = entries.slice().sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.period - b.period);
  const recs: {s: string; h: number}[] = [];
  for (const a of sorted) {
    const r = (a.records || []).find((x: any) => x.studentId === studentId);
    if (r) recs.push({s: r.status, h: a.hours || 1});
  }
  let present = 0, late = 0, absent = 0, excused = 0, absH = 0, excH = 0, heldH = 0;
  for (const r of recs) {
    heldH += r.h;
    if (r.s === 'present') present++;
    else if (r.s === 'late') late++;
    else if (r.s === 'absent') { absent++; absH += r.h; }
    else if (r.s === 'excused') { excused++; excH += r.h; }
  }
  const total = recs.length;
  const pol = settings.policy;
  const plannedH = plannedHours(section, settings);
  const avgH = total ? heldH / total : 1;
  const lateH = pol.lateRule > 0 ? Math.floor(late / pol.lateRule) * avgH : 0;
  const used = round1(absH + (pol.excusedCounts ? excH : 0) + lateH);
  const absenceRate = round1(used / plannedH * 100);
  const allowed = round1(plannedH * pol.limit / 100);
  const remaining = round1(allowed - used);
  const k = 4, prior = .05;
  const pRate = (used + prior * k * avgH) / (heldH + k * avgH);
  const projected = round1(used + pRate * Math.max(0, plannedH - heldH));
  let streak = 0;
  for (let i = recs.length - 1; i >= 0; i--) { if (recs[i].s === 'absent') streak++; else break; }
  const counted = total - excused;
  const st: any = {total, present: present + late, onTime: present, late, absent, excused, heldH, plannedH, used,
    absenceRate, allowed, remaining, projected, projectedRisk: projected > allowed, streak,
    rate: counted > 0 ? Math.round((present + late) / counted * 100) : 100};
  st.standing = standing(st, pol, enrollment);
  return st;
}

export function letterTitle(letter: any, policy: any): string {
  if (letter.type === 'debar') return 'إشعار بتجاوز الحد المسموح للغياب';
  const k = +String(letter.type).slice(1), n = policy.warnings.length;
  return k >= n ? 'إنذار نهائي بالغياب' : ['', 'إنذار أول بالغياب', 'إنذار ثانٍ بالغياب', 'إنذار ثالث بالغياب'][k];
}

export function weekOf(settings: any, now: Date): number {
  const st = parseLocalDate(settings.semesterStart);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.floor((today - st.getTime()) / (7 * 86400000)) + 1;
}
