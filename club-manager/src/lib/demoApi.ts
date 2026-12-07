/**
 * Mode démo : les mêmes opérations que la base, dans le navigateur. Deux onglets
 * ouverts (organisateur et écran géant, par exemple) restent synchronisés.
 */
import { keyOf as pk, type Api, type AuthUser, type Query, type TableName } from './api';
import { demoFeed } from './social';
import type { BarApi } from './bar';
import { createDemoBar, slateOf } from './demoBar';
import { DEMO_USERS, seedDemo, type DemoDb } from './demoData';
import { cleanFaq, type FaqItem } from './joinPage';
import { cleanLegal, type LegalData } from './legalPage';
import { isLastAdmin, parisDay, seasonEnd, type Entry, type HuMatch, type Knockout, type Member, type Tournament } from './types';

const KEY = 'ppc-club-demo-v5';
const ROLE_KEY = 'ppc-club-demo-role';
export type DemoRole = 'admin' | 'director' | 'treasurer' | 'member' | 'pending' | 'kiosk' | 'anon';

export interface DemoApi extends Api {
  role(): DemoRole;
  setRole(r: DemoRole): void;
  reset(): void;
  bar: BarApi;
}

// randomUUID n'existe pas en http sur le réseau local : la démo doit s'ouvrir sur un téléphone.
const uid = () => crypto.randomUUID?.() ?? `demo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const clone = <T>(x: T): T => structuredClone(x);
/** Un nom d'invité, tel que le classement le reconnaît (club_guest_key). */
const guestKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr');

export function createDemoApi(): DemoApi {
  let memory: DemoDb | null = null;
  const watchers = new Set<(id: string | null) => void>();
  const authWatchers = new Set<(u: AuthUser | null, e: string) => void>();

  function load(): DemoDb {
    if (memory) return memory;
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) memory = JSON.parse(raw) as DemoDb;
    } catch { /* stockage indisponible : démo en mémoire */ }
    memory ??= seedDemo(Date.now());
    memory.club_hu_matches ??= [];
    memory.club_join_page ??= [];
    memory.club_legal_page ??= [];
    save();
    return memory;
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(memory)); } catch { /* idem */ }
  }
  function changed(id: string | null) {
    save();
    setTimeout(() => watchers.forEach(w => w(id)), 0);
  }
  window.addEventListener('storage', e => {
    if (e.key !== KEY) return;
    memory = null;
    watchers.forEach(w => w(null));
  });

  function role(): DemoRole {
    try { return (sessionStorage.getItem(ROLE_KEY) as DemoRole) ?? 'admin'; } catch { return 'admin'; }
  }
  const user = (): AuthUser | null => {
    const r = role();
    return r === 'anon' || r === 'kiosk' ? null : { id: DEMO_USERS[r], email: `${r}@exemple.test` };
  };
  const me = (): Member | undefined => load().club_members.find(m => m.user_id === user()?.id && m.active);
  const staff = () => { const r = me()?.role; return r === 'admin' || r === 'director'; };
  const needStaff = () => { if (!staff()) throw new Error('Action réservée aux gestionnaires.'); };
  /** Mêmes règles que club_members_guard ; after nul = suppression. */
  function guardMember(before: Member | null, after: Member | null) {
    if (me()?.role !== 'admin' && (before?.treasurer || after?.treasurer)) {
      throw new Error(before?.treasurer ? 'Seul un administrateur peut modifier la fiche de la trésorerie.' : 'Seul un administrateur confie la trésorerie.');
    }
    if (me()?.role !== 'admin' && [before, after].some(x => x && x.role !== 'member')) {
      throw new Error(before ? 'Seul un administrateur peut modifier un gestionnaire.' : 'Seul un administrateur peut attribuer ce rôle.');
    }
    if (before && isLastAdmin(load().club_members, before) && !(after && after.role === 'admin' && after.active && after.user_id)) {
      throw new Error('Le club doit garder au moins un administrateur.');
    }
  }

  /** Mêmes règles que club_hu_matches_guard : le vainqueur seul, dans le dernier tour. */
  function guardMatch(m: HuMatch, patch: object) {
    if (Object.keys(patch).some(k => k !== 'winner')) throw new Error('Seul le vainqueur d\'un match se modifie.');
    const w = (patch as { winner?: string | null }).winner ?? null;
    if (w !== null && (m.b === null || (w !== m.a && w !== m.b))) throw new Error('Ce joueur ne joue pas ce match.');
    const t = load().club_tournaments.find(x => x.id === m.tournament_id);
    if (t && (t.status === 'finished' || t.status === 'cancelled')) throw new Error('Tournoi terminé : rouvre-le pour corriger un match.');
    if (load().club_hu_matches.some(x => x.tournament_id === m.tournament_id && x.round > m.round)) throw new Error('Le tour suivant est déjà tiré : annule-le pour corriger ce match.');
  }

  /** Mêmes règles de lecture que la base. */
  function visible(table: TableName, row: object): boolean {
    if (staff()) return true;
    const db = load();
    const seesT = (t?: Tournament) => !!t && t.status !== 'draft' && (t.visibility === 'public' || !!me());
    switch (table) {
      case 'club_tournaments': return seesT(row as Tournament);
      case 'club_entries': case 'club_knockouts': case 'club_hu_matches':
        return seesT(db.club_tournaments.find(t => t.id === (row as Entry).tournament_id));
      case 'club_championships': return (row as { visibility: string }).visibility === 'public' || !!me();
      case 'club_payments': return false;
      case 'club_join_page': case 'club_legal_page': return true;
      case 'club_join_requests': return (row as { user_id: string }).user_id === user()?.id;
      // Le comptoir a besoin des noms, et de rien d'autre.
      default: return !!me() || (role() === 'kiosk' && table === 'club_members');
    }
  }

  const rows = (table: TableName) => load()[table] as unknown as Record<string, unknown>[];
  const setRows = (table: TableName, list: Record<string, unknown>[]) => {
    (load() as unknown as Record<string, unknown>)[table] = list;
  };
  const tid = (table: TableName, row: Record<string, unknown>): string | null =>
    table === 'club_tournaments' ? String(row.id) : (row.tournament_id as string) ?? null;

  function promote(tournamentId: string) {
    const db = load();
    const t = db.club_tournaments.find(x => x.id === tournamentId);
    if (!t || !['draft', 'open', 'closed'].includes(t.status)) return;
    const list = db.club_entries.filter(e => e.tournament_id === tournamentId);
    let free = t.max_players === null ? Infinity : t.max_players - list.filter(e => e.status === 'registered').length;
    for (const e of list.filter(x => x.status === 'waitlist').sort((a, b) => a.registered_at.localeCompare(b.registered_at))) {
      if (free-- <= 0) break;
      e.status = 'registered';
    }
  }

  const DEFAULTS: Partial<Record<TableName, () => object>> = {
    club_members: () => ({ user_id: null, role: 'member', active: true }),
    club_structures: () => ({ description: '', levels: [], chips: [] }),
    club_championships: () => ({ season: '', description: '', status: 'active', visibility: 'members', scoring: {} }),
    club_tournaments: () => ({ description: '', venue: '', status: 'draft', visibility: 'members', max_players: null, championship_id: null, clock_level: 0, clock_elapsed_ms: 0, clock_anchor: null, finished_at: null, rev: 0 }),
    club_entries: () => ({ member_id: null, status: 'registered', registered_at: new Date().toISOString(), checked_in: false, rebuys: 0, addons: 0, table_no: null, seat_no: null, bounty_start: null, points_adjust: 0, final_position: null, final_kos: null, final_bounty: null }),
    club_knockouts: () => ({ killer_ids: [], rebuy: false, level: null }),
  };

  const bar = createDemoBar({
    db: () => load().bar,
    members: () => load().club_members,
    actor: () => ({ me: me() ?? null, kiosk: role() === 'kiosk' }),
    now: () => Date.now(), uid, saved: () => changed(null),
    watch: cb => { const w = () => cb(); watchers.add(w); return () => { watchers.delete(w); }; },
  });

  const api: DemoApi = {
    kind: 'demo',
    bar,
    now: () => Date.now(),
    role,
    setRole(r) {
      try { sessionStorage.setItem(ROLE_KEY, r); } catch { /* sans effet */ }
      authWatchers.forEach(w => w(user(), 'SIGNED_IN'));
    },
    reset() {
      memory = seedDemo(Date.now());
      changed(null);
      authWatchers.forEach(w => w(user(), 'SIGNED_IN'));
    },
    async user() { return user(); },
    onAuth(cb) { authWatchers.add(cb); return () => { authWatchers.delete(cb); }; },
    async signIn() { api.setRole('member'); },
    async signUp(): Promise<{ confirm: boolean }> { throw new Error('La création de compte n\'existe pas en mode démo.'); },
    async signOut() { api.setRole('anon'); },
    async resetPassword() { throw new Error('Indisponible en mode démo.'); },
    async invoke() { throw new Error('Indisponible en mode démo.'); },
    async updatePassword() { throw new Error('Indisponible en mode démo.'); },

    async select<T>(table: TableName, q: Query = {}) {
      let list = rows(table).filter(r => visible(table, r));
      for (const [k, v] of Object.entries(q.eq ?? {})) list = list.filter(r => r[k] === v);
      if (q.in) { const [c, vs] = q.in; list = list.filter(r => vs.includes(String(r[c]))); }
      if (q.order) {
        const [c, d] = q.order;
        list = [...list].sort((a, b) => {
          const x = a[c], y = b[c];
          const s = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
          return d === 'asc' ? s : -s;
        });
      }
      return clone(list) as T[];
    },
    async insert<T>(table: TableName, input: object | object[]) {
      needStaff();
      if (table === 'club_hu_matches') throw new Error('Les tours se tirent depuis l\'onglet Direct.');
      const db = load();
      const list = (Array.isArray(input) ? input : [input]).map(r => {
        const row: Record<string, unknown> = { ...DEFAULTS[table]?.(), created_at: new Date().toISOString(), ...r };
        if (pk(table) === 'id') row.id ??= uid();
        if (table === 'club_knockouts') row.seq = ++db.seq;
        return row;
      });
      for (const row of list) {
        if (table === 'club_members') guardMember(null, row as unknown as Member);
        if (table === 'club_entries' && row.member_id && rows(table).some(e => e.tournament_id === row.tournament_id && e.member_id === row.member_id)) {
          throw new Error('Cet adhérent est déjà inscrit.');
        }
        if (table === 'club_knockouts') {
          const k = row as unknown as Knockout;
          if (!k.rebuy && db.club_knockouts.some(x => x.victim_id === k.victim_id && !x.rebuy)) throw new Error('Ce joueur est déjà éliminé.');
          const e = db.club_entries.find(x => x.id === k.victim_id);
          if (k.rebuy && e) e.rebuys++;
        }
        rows(table).push(row);
        changed(tid(table, row));
      }
      return clone(list) as T[];
    },
    async update(table, id, patch) {
      needStaff();
      const row = rows(table).find(r => r[pk(table)] === id);
      if (!row) throw new Error('Introuvable.');
      if (table === 'club_members') guardMember(row as unknown as Member, { ...row, ...patch } as unknown as Member);
      if (table === 'club_hu_matches') guardMatch(row as unknown as HuMatch, patch);
      Object.assign(row, clone(patch));
      if (table === 'club_members' && 'name' in patch) {
        for (const e of load().club_entries) if (e.member_id === id) e.name = String(row.name);
      }
      if (table === 'club_entries') promote(String(row.tournament_id));
      if (table === 'club_tournaments') promote(id);
      changed(tid(table, row));
    },
    async remove(table, id) {
      const row = rows(table).find(r => r[pk(table)] === id);
      if (!row) return;
      if (table !== 'club_join_requests') needStaff();
      if (table === 'club_hu_matches') throw new Error('Annule le tour depuis l\'onglet Direct.');
      if (table === 'club_members') guardMember(row as unknown as Member, null);
      const db = load();
      setRows(table, rows(table).filter(r => r !== row));
      if (table === 'club_tournaments') {
        db.club_entries = db.club_entries.filter(e => e.tournament_id !== id);
        db.club_knockouts = db.club_knockouts.filter(k => k.tournament_id !== id);
        db.club_payments = db.club_payments.filter(p => p.tournament_id !== id);
        db.club_hu_matches = db.club_hu_matches.filter(m => m.tournament_id !== id);
      }
      if (table === 'club_entries') {
        db.club_knockouts = db.club_knockouts.filter(k => k.victim_id !== id);
        db.club_hu_matches = db.club_hu_matches.filter(m => m.a !== id && m.b !== id);
        db.club_payments = db.club_payments.filter(p => p.entry_id !== id);
        promote(String(row.tournament_id));
      }
      if (table === 'club_knockouts' && row.rebuy) {
        const e = db.club_entries.find(x => x.id === row.victim_id);
        if (e) e.rebuys = Math.max(0, e.rebuys - 1);
      }
      if (table === 'club_championships') for (const t of db.club_tournaments) if (t.championship_id === id) t.championship_id = null;
      if (table === 'club_members') for (const e of db.club_entries) if (e.member_id === id) e.member_id = null;
      changed(tid(table, row));
    },

    async rpc<T>(fn: string, args: object = {}) {
      const a = args as Record<string, never>;
      const db = load();
      const t = db.club_tournaments.find(x => x.id === a.p_tournament);
      const done = (v?: unknown) => { changed((a.p_tournament as string) ?? null); return v as T; };
      switch (fn) {
        case 'club_request_join': {
          const u = user()!;
          const others = db.club_join_requests.filter(x => x.user_id !== u.id);
          db.club_join_requests = [...others, { user_id: u.id, name: String(a.p_name).trim(), email: u.email, created_at: new Date().toISOString() }];
          return done();
        }
        case 'club_account_status': {
          const u = user();
          return (!u ? 'none' : db.club_members.some(m => m.user_id === u.id) ? 'ok' : db.refused.includes(u.id) ? 'refused' : 'pending') as T;
        }
        case 'club_agenda': {
          // Comme club_agenda (016) : tournois en cours et à venir, publics ou non, sans les noms.
          const today = new Date();
          today.setHours(0, 0, 0, 0);
          const count = (id: string, status: string) => db.club_entries.filter(e => e.tournament_id === id && e.status === status).length;
          return db.club_tournaments
            .filter(x => x.status === 'running' || (['open', 'closed'].includes(x.status) && Date.parse(x.starts_at) >= today.getTime()))
            .sort((x, y) => x.starts_at.localeCompare(y.starts_at))
            .slice(0, 50)
            .map(x => ({
              id: x.id, name: x.name, starts_at: x.starts_at, status: x.status, format: x.settings?.format ?? 'mtt',
              venue: x.visibility === 'public' ? x.venue : '', registered: count(x.id, 'registered'), waitlist: count(x.id, 'waitlist'),
              max_players: x.max_players, is_public: x.visibility === 'public',
            })) as T;
        }
        case 'club_pending_count':
          return (staff() ? db.accounts.filter(x => x.confirmed && !db.refused.includes(x.user_id) && !db.club_members.some(m => m.user_id === x.user_id)).length : 0) as T;
        case 'club_refuse_account': {
          needStaff();
          db.refused = db.refused.filter(x => x !== a.p_user);
          if (a.p_refuse) {
            db.refused.push(a.p_user);
            db.club_join_requests = db.club_join_requests.filter(x => x.user_id !== a.p_user);
          }
          return done();
        }
        case 'club_delete_account': {
          needStaff();
          if (!db.refused.includes(a.p_user)) throw new Error('Seul un compte refusé peut être supprimé : refuse-le d\'abord.');
          if (db.club_members.some(m => m.user_id === a.p_user)) throw new Error('Ce compte est rattaché à un adhérent.');
          db.refused = db.refused.filter(x => x !== a.p_user);
          db.accounts = db.accounts.filter(x => x.user_id !== a.p_user);
          db.club_join_requests = db.club_join_requests.filter(x => x.user_id !== a.p_user);
          return done();
        }
        case 'club_approve_request': {
          needStaff();
          const req = db.club_join_requests.find(r => r.user_id === a.p_user);
          if (!req) throw new Error('Cette demande n\'existe plus.');
          let id: string;
          if (a.p_member) {
            const m = db.club_members.find(x => x.id === a.p_member);
            if (!m || m.user_id) throw new Error('Cette fiche est déjà rattachée à un compte.');
            guardMember(m, { ...m, user_id: req.user_id, active: true });
            Object.assign(m, { user_id: req.user_id, active: true });
            id = m.id;
          } else {
            id = uid();
            db.club_members.push({ id, user_id: req.user_id, name: req.name, role: 'member', active: true, created_at: new Date().toISOString() });
          }
          db.club_join_requests = db.club_join_requests.filter(r => r !== req);
          return done(id);
        }
        case 'club_accounts': {
          needStaff();
          const admin = me()?.role === 'admin';
          return clone(db.accounts).sort((x, y) => y.created_at.localeCompare(x.created_at)).map(x => {
            const m = db.club_members.find(z => z.user_id === x.user_id);
            return { ...x, email: admin || !m ? x.email : null, member_id: m?.id ?? null, refused: db.refused.includes(x.user_id), asked: db.club_join_requests.find(z => z.user_id === x.user_id)?.name ?? null };
          }) as T;
        }
        case 'club_validate_account': {
          needStaff();
          const account = db.accounts.find(x => x.user_id === a.p_user);
          if (!account) throw new Error('Ce compte n\'existe plus.');
          if (!account.confirmed) throw new Error('L\'adresse de ce compte n\'est pas encore confirmée.');
          if (db.club_members.some(m => m.user_id === a.p_user)) throw new Error('Ce compte est déjà rattaché à un adhérent.');
          const m = db.club_members.find(x => x.id === a.p_member);
          if (a.p_member && (!m || m.user_id)) throw new Error('Cette fiche est déjà rattachée à un compte.');
          // Comme club_members_premium (012) : premium jusqu'à la fin de la saison, sauf statut plus long.
          const end = seasonEnd(parisDay(Date.now()));
          const next: Member = { id: uid(), name: String(a.p_name ?? account.username), created_at: new Date().toISOString(), ...m, user_id: a.p_user, active: true, role: m && m.role !== 'member' ? m.role : a.p_role };
          if (!next.premium_until || next.premium_until < end) next.premium_until = end;
          guardMember(m ?? null, next);
          if (m) Object.assign(m, next); else db.club_members.push(next);
          db.club_join_requests = db.club_join_requests.filter(x => x.user_id !== a.p_user);
          db.refused = db.refused.filter(x => x !== a.p_user);
          return done(next.id);
        }
        case 'club_register': {
          const m = me();
          if (!m) throw new Error('Ton compte n\'est pas encore rattaché à un adhérent.');
          if (t?.status !== 'open') throw new Error('Les inscriptions ne sont pas ouvertes.');
          let e = db.club_entries.find(x => x.tournament_id === t.id && x.member_id === m.id);
          if (e && e.status !== 'cancelled') return done(e.status);
          const taken = db.club_entries.filter(x => x.tournament_id === t.id && x.status === 'registered').length;
          const status = t.max_players === null || taken < t.max_players ? 'registered' : 'waitlist';
          if (e) Object.assign(e, { status, registered_at: new Date().toISOString(), checked_in: false, table_no: null, seat_no: null });
          else {
            e = { ...(DEFAULTS.club_entries!() as Entry), id: uid(), tournament_id: t.id, member_id: m.id, name: m.name, status };
            db.club_entries.push(e);
          }
          return done(status);
        }
        case 'club_unregister': {
          const m = me();
          if (!t || !['open', 'closed'].includes(t.status)) throw new Error('Le tournoi a commencé : préviens l\'organisateur.');
          const e = db.club_entries.find(x => x.tournament_id === t.id && x.member_id === m?.id);
          if (e) Object.assign(e, { status: 'cancelled', checked_in: false, table_no: null, seat_no: null });
          promote(t.id);
          return done();
        }
        case 'club_set_clock': {
          needStaff();
          if (!t || t.status === 'finished' || t.status === 'cancelled') return done();
          t.clock_level = Math.max(0, a.p_level);
          t.clock_elapsed_ms = a.p_elapsed_ms;
          t.clock_anchor = a.p_running ? new Date().toISOString() : null;
          if (a.p_running && ['draft', 'open', 'closed'].includes(t.status)) t.status = 'running';
          return done();
        }
        case 'club_hu_round': {
          // Mêmes règles que club_hu_round (004_club_hu.sql).
          needStaff();
          if (!t) throw new Error('Tournoi introuvable.');
          if (t.status === 'finished' || t.status === 'cancelled') throw new Error('Tournoi terminé : rouvre-le pour changer les tours.');
          const mine = db.club_hu_matches.filter(m => m.tournament_id === t.id);
          const last = Math.max(0, ...mine.map(m => m.round));
          const round = a.p_round as number;
          const drop = () => { db.club_hu_matches = db.club_hu_matches.filter(m => !(m.tournament_id === t.id && m.round === round)); };
          if (a.p_pairs === null) {
            if (round !== last) throw new Error('Le tableau a changé : recharge la page.');
            drop();
            return done();
          }
          const pairs = a.p_pairs as { a: string; b: string | null }[];
          if (!pairs.length) throw new Error('Aucun match à tirer.');
          if (a.p_replace) {
            if (round !== last) throw new Error('Le tableau a changé : recharge la page.');
            if (mine.some(m => m.round === round && m.winner)) throw new Error('Des résultats sont saisis : ce tour ne se retire plus au sort.');
          } else if (round !== last + 1) throw new Error('Ce tour a déjà été tiré : recharge la page.');
          else if (mine.some(m => m.round === last && m.b && !m.winner)) throw new Error('Le tour en cours n\'est pas fini.');
          const ids = pairs.flatMap(p => p.b ? [p.a, p.b] : [p.a]);
          if (new Set(ids).size !== ids.length) throw new Error('Un joueur figure deux fois dans ce tour.');
          if (ids.some(x => !db.club_entries.some(e => e.id === x && e.tournament_id === t.id))) throw new Error('Joueur inconnu.');
          if (a.p_replace) drop();
          const at = Date.now();
          pairs.forEach((p, i) => db.club_hu_matches.push({
            id: uid(), tournament_id: t.id, round, playoff: !!a.p_playoff, a: p.a, b: p.b, winner: null, created_at: new Date(at + i).toISOString(),
          }));
          if (['draft', 'open', 'closed'].includes(t.status)) t.status = 'running';
          return done();
        }
        case 'club_save_seats': {
          needStaff();
          for (const s of a.p_seats as { entry_id: string; table_no: number | null; seat_no: number | null }[]) {
            const e = db.club_entries.find(x => x.id === s.entry_id && x.tournament_id === a.p_tournament);
            if (e) { e.table_no = s.table_no; e.seat_no = s.seat_no; }
          }
          return done();
        }
        case 'club_finish': {
          needStaff();
          const results = a.p_results as { entry_id: string; position: number; kos: number; bounty: number }[];
          for (const e of db.club_entries.filter(x => x.tournament_id === a.p_tournament)) {
            const r = results.find(x => x.entry_id === e.id);
            e.final_position = r?.position ?? null;
            e.final_kos = r?.kos ?? null;
            e.final_bounty = r?.bounty ?? null;
          }
          if (t) {
            if (t.clock_anchor) t.clock_elapsed_ms += Date.now() - Date.parse(t.clock_anchor);
            Object.assign(t, { status: 'finished', finished_at: t.finished_at ?? new Date().toISOString(), clock_anchor: null });
          }
          return done();
        }
        case 'club_reopen': {
          needStaff();
          for (const e of db.club_entries.filter(x => x.tournament_id === a.p_tournament)) Object.assign(e, { final_position: null, final_kos: null, final_bounty: null });
          if (t?.status === 'finished') Object.assign(t, { status: 'running', finished_at: null });
          return done();
        }
        case 'club_save_join_faq': {
          if (me()?.role !== 'admin') throw new Error('Réservé aux administrateurs du club.');
          if (!Array.isArray(a.p_faq)) throw new Error('Liste de questions attendue.');
          const faq = cleanFaq(a.p_faq as FaqItem[]);
          db.club_join_page = [{ id: 1, faq, updated_at: new Date().toISOString(), updated_by: user()?.id ?? null }];
          return done(faq);
        }
        case 'club_save_legal': {
          if (!me() || me()!.role === 'member') throw new Error('Réservé aux gestionnaires et aux administrateurs du club.');
          const data = cleanLegal(a.p_data as LegalData);
          db.club_legal_page = [{ id: 1, data, updated_at: new Date().toISOString(), updated_by: user()?.id ?? null }];
          return done(data);
        }
        case 'club_merge_members': {
          // Mêmes règles que club_merge_members (017_club_merge.sql).
          needStaff();
          if (!a.p_keep || !a.p_drop || a.p_keep === a.p_drop) throw new Error('Choisis deux fiches différentes.');
          let k = db.club_members.find(x => x.id === a.p_keep), d = db.club_members.find(x => x.id === a.p_drop);
          if (!k || !d) throw new Error('Fiche introuvable : recharge la page.');
          if (me()?.role !== 'admin' && [k, d].some(x => x.role !== 'member' || x.treasurer)) {
            throw new Error('Seul un administrateur fusionne la fiche d\'un gestionnaire, d\'un administrateur ou de la trésorerie.');
          }
          const name = (String(a.p_name ?? '').replace(/\s+/g, ' ').trim() || k.name).slice(0, 60);
          if (!k.user_id && d.user_id) [k, d] = [d, k];
          const K = k, D = d;
          if (D.user_id && D.user_id === user()?.id) throw new Error('Ton compte de connexion serait écarté : garde plutôt ta fiche actuelle.');
          const live = (e: Entry) => e.status !== 'cancelled';
          const clash = db.club_tournaments
            .filter(t => [K, D].every(x => db.club_entries.some(e => e.tournament_id === t.id && e.member_id === x.id && live(e))))
            .sort((x, y) => y.starts_at.localeCompare(x.starts_at))[0];
          if (clash) throw new Error(`Les deux fiches sont inscrites au tournoi « ${clash.name} » : retire l'une des deux inscriptions, puis recommence.`);
          const count = (x: Member) => {
            const sl = slateOf(db.bar, x);
            const mine = db.club_entries.filter(e => e.member_id === x.id && live(e));
            return {
              entries: mine.length, lines: db.bar.lines.filter(l => l.member_id === x.id && l.cancelled_at === null).length, due: sl.taken - sl.paid, pending: sl.pending,
              played: mine.filter(e => e.status === 'registered' && ['running', 'finished'].includes(db.club_tournaments.find(t => t.id === e.tournament_id)?.status ?? '')).length,
            };
          };
          const out = { keep: K.id, drop: D.id, name, accounts: Number(!!K.user_id) + Number(!!D.user_id), counts: { [K.id]: count(K), [D.id]: count(D) } };
          if (a.p_dry) return out as T;
          // Tournois : une inscription annulée en double disparaît, les autres changent de fiche.
          const both = (tid: string, x: Member) => db.club_entries.some(e => e.tournament_id === tid && e.member_id === x.id);
          db.club_entries = db.club_entries.filter(e => !(e.status === 'cancelled' && ((e.member_id === D.id && both(e.tournament_id, K)) || (e.member_id === K.id && both(e.tournament_id, D)))));
          for (const e of db.club_entries) if (e.member_id === D.id || e.member_id === K.id) { e.member_id = K.id; e.name = name; }
          // Buvette.
          const b = db.bar;
          const move = <R extends object>(rows: R[] | undefined, ...cols: string[]) => {
            for (const r of rows ?? []) for (const col of cols) if ((r as Record<string, unknown>)[col] === D.id) (r as Record<string, unknown>)[col] = K.id;
          };
          if ((b.refunds ?? []).some(r => r.member_id === K.id && r.status === 'asked')) {
            for (const r of b.refunds ?? []) if (r.member_id === D.id && r.status === 'asked') r.status = 'cancelled';
          }
          if ((b.credit ?? []).some(c => c.member_id === K.id)) b.credit = (b.credit ?? []).filter(c => c.member_id !== D.id);
          if (K.user_id || D.user_id || (b.paylinks ?? []).some(l => l.member_id === K.id && !l.revoked_at)) {
            for (const l of b.paylinks ?? []) if (l.member_id === D.id && !l.revoked_at) l.revoked_at = new Date().toISOString();
          }
          move(b.lines, 'member_id', 'by_member');
          move(b.payments, 'member_id', 'declared_by', 'decided_by', 'seen_by');
          move(b.reminders, 'member_id', 'by_member');
          move(b.refunds, 'member_id', 'done_by');
          move(b.writeoffs, 'member_id', 'by_member');
          move(b.credit, 'member_id', 'by_member');
          move(b.paylinks, 'member_id', 'created_by');
          // Le second compte ne revient pas « à valider ».
          if (D.user_id && !db.refused.includes(D.user_id)) db.refused.push(D.user_id);
          const rank = { member: 0, director: 1, admin: 2 } as const;
          Object.assign(K, {
            name, role: rank[D.role] > rank[K.role] ? D.role : K.role, active: K.active || D.active, treasurer: !!(K.treasurer || D.treasurer),
            premium_until: [K.premium_until, D.premium_until].filter(Boolean).sort().at(-1) ?? K.premium_until,
            created_at: [K.created_at, D.created_at].sort()[0],
          });
          db.club_members = db.club_members.filter(x => x.id !== D.id);
          return done(out);
        }
        case 'club_social_feed':
          // Comme club_social_feed (018) : des publications inventées, l'état pour l'équipe.
          return demoFeed(Date.now(), staff()) as T;
        case 'club_social_refresh':
          if (me()?.role !== 'admin') throw new Error('Réservé aux administrateurs.');
          return undefined as T;
        case 'club_guest_names': {
          if (!staff()) return null as T;
          const groups = new Map<string, { name: string; entries: number; last: string }>();
          for (const e of db.club_entries.filter(x => !x.member_id && x.status !== 'cancelled')) {
            const t = db.club_tournaments.find(x => x.id === e.tournament_id);
            if (!t) continue;
            const g = groups.get(guestKey(e.name));
            if (!g) groups.set(guestKey(e.name), { name: e.name, entries: 1, last: t.starts_at });
            else { g.entries++; if (t.starts_at > g.last) Object.assign(g, { last: t.starts_at, name: e.name }); }
          }
          return [...groups.values()].sort((x, y) => y.last.localeCompare(x.last) || x.name.localeCompare(y.name)) as T;
        }
        case 'club_claim_guest': {
          needStaff();
          const m = db.club_members.find(x => x.id === a.p_member);
          if (!m) throw new Error('Fiche introuvable : recharge la page.');
          const g = guestKey(String(a.p_name ?? ''));
          if (!g) throw new Error('Indique le nom de l\'invité.');
          const mine = db.club_entries.filter(e => !e.member_id && e.status !== 'cancelled' && guestKey(e.name) === g);
          const clash = mine.find(e => db.club_entries.some(x => x.tournament_id === e.tournament_id && x.status !== 'cancelled' && (x.member_id === m.id || (x.id !== e.id && !x.member_id && guestKey(x.name) === g))));
          if (clash) throw new Error(`Au tournoi « ${db.club_tournaments.find(t => t.id === clash.tournament_id)?.name ?? ''} », la fiche et l'invité (ou deux invités de ce nom) sont inscrits ensemble : impossible de les réunir.`);
          if (mine.length === 0) throw new Error('Aucune inscription d\'invité à ce nom.');
          const out = { entries: mine.length, name: m.name };
          if (a.p_dry) return out as T;
          db.club_entries = db.club_entries.filter(x => !(x.member_id === m.id && x.status === 'cancelled' && mine.some(e => e.tournament_id === x.tournament_id)));
          for (const e of mine) Object.assign(e, { member_id: m.id, name: m.name });
          return done(out);
        }
        default: throw new Error(`Fonction inconnue : ${fn}`);
      }
    },

    watch(cb) { watchers.add(cb); return () => { watchers.delete(cb); }; },
    watchBar: cb => bar.watch(cb),
  };
  return api;
}
