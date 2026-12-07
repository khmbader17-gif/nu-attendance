// deno-lint-ignore-file no-explicit-any
// طبقة الوصول إلى بيانات النظام (جدول nu_records) ومحادثات واتساب (جدول nu_wa_chats)

export interface Chat { phone: string; history: {role: 'user' | 'assistant'; content: string}[]; seen: string[]; hits: number[]; warnedAt?: number }

export interface Store {
  getSettings(): Promise<any>;
  getDepartments(): Promise<any[]>;
  getStudent(id: string): Promise<any | null>;
  findStudentsByPhone(phone: string): Promise<{role: 'student' | 'guardian' | null; students: any[]}>;
  getSections(ids: string[]): Promise<any[]>;
  getCourses(ids: string[]): Promise<any[]>;
  getProfessors(ids: string[]): Promise<any[]>;
  getAttendanceForSections(ids: string[]): Promise<any[]>;
  getLetters(ids: string[]): Promise<any[]>;
  getStudentLetters(studentId: string): Promise<any[]>;
  getPendingExcuses(studentId: string): Promise<any[]>;
  getWaLog(id: string): Promise<any | null>;
  findWaLogByMessageId(messageId: string): Promise<any | null>;
  putWaLog(log: any): Promise<void>;
  countSendsSince(iso: string): Promise<number>;
  getChat(phone: string): Promise<Chat | null>;
  getCollection?(col: string): Promise<any[]>;
  putChat(chat: Chat): Promise<void>;
}

const T = 'nu_records';

export class SupabaseStore implements Store {
  constructor(private sb: any) {}
  private async many(col: string, build: (q: any) => any = q => q): Promise<any[]> {
    const out: any[] = [];
    for (let from = 0; ; from += 1000) {
      const {data, error} = await build(this.sb.from(T).select('data').eq('col', col)).range(from, from + 999);
      if (error) throw new Error(error.message);
      out.push(...data.map((r: any) => r.data));
      if (data.length < 1000) return out;
    }
  }
  private async one(col: string, id: string) {
    const {data, error} = await this.sb.from(T).select('data').eq('col', col).eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    return data?.data ?? null;
  }
  getSettings() { return this.one('meta', 'settings'); }
  getCollection(col: string) { return this.many(col); }
  getDepartments() { return this.many('departments'); }
  getStudent(id: string) { return this.one('students', id); }
  async findStudentsByPhone(phone: string) {
    const p = phone.replace(/\D/g, '');
    if (!p) return {role: null, students: []};
    const own = await this.many('students', q => q.eq('data->>phone', p));
    if (own.length) return {role: 'student' as const, students: own.slice(0, 1)};
    const kids = await this.many('students', q => q.eq('data->>guardianPhone', p));
    return {role: kids.length ? 'guardian' as const : null, students: kids.slice(0, 5)};
  }
  getSections(ids: string[]) { return ids.length ? this.many('sections', q => q.in('id', ids)) : Promise.resolve([]); }
  getCourses(ids: string[]) { return ids.length ? this.many('courses', q => q.in('id', ids)) : Promise.resolve([]); }
  getProfessors(ids: string[]) { return ids.length ? this.many('professors', q => q.in('id', ids)) : Promise.resolve([]); }
  getAttendanceForSections(ids: string[]) { return ids.length ? this.many('attendance', q => q.in('data->>sectionId', ids)) : Promise.resolve([]); }
  getLetters(ids: string[]) { return ids.length ? this.many('letters', q => q.in('id', ids)) : Promise.resolve([]); }
  getStudentLetters(studentId: string) { return this.many('letters', q => q.eq('data->>studentId', studentId)); }
  getPendingExcuses(studentId: string) { return this.many('excuseRequests', q => q.eq('data->>studentId', studentId).eq('data->>status', 'pending')); }
  getWaLog(id: string) { return this.one('waLogs', id); }
  async findWaLogByMessageId(mid: string) {
    const r = await this.many('waLogs', q => q.eq('data->>waMessageId', mid));
    return r[0] ?? null;
  }
  async putWaLog(log: any) {
    const {error} = await this.sb.from(T).upsert({col: 'waLogs', id: log.id, data: log, updated_by: 'whatsapp', updated_at: new Date().toISOString()}, {onConflict: 'col,id'});
    if (error) throw new Error(error.message);
  }
  async countSendsSince(iso: string) {
    const {count, error} = await this.sb.from(T).select('id', {count: 'exact', head: true}).eq('col', 'waLogs').gte('data->>at', iso);
    if (error) throw new Error(error.message);
    return count || 0;
  }
  async getChat(phone: string) {
    const {data, error} = await this.sb.from('nu_wa_chats').select('chat').eq('phone', phone).maybeSingle();
    if (error) throw new Error(error.message);
    return data?.chat ?? null;
  }
  async putChat(chat: Chat) {
    const {error} = await this.sb.from('nu_wa_chats').upsert({phone: chat.phone, chat, updated_at: new Date().toISOString()});
    if (error) throw new Error(error.message);
  }
}

/** لقطة كاملة للبيانات التي يحتاجها مساعد الحضور (تُقرأ بمفتاح الخدمة على الخادم فقط) */
export async function loadSnapshot(store: Store, cols: readonly string[]) {
  const [settings, ...rest] = await Promise.all([store.getSettings(), ...cols.map(c => store.getCollection!(c))]);
  const out: any = {settings};
  cols.forEach((c, i) => out[c] = rest[i] || []);
  return out;
}
