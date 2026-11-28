import { describe, expect, it } from 'vitest';
import { readBackup, type Hand } from '../src/lib/hand';
import { DEFAULT_CTX, MAX_HANDS, applySync, blankHand, counted, getCarnet, isFull, removeHand, saveHand, type Carnet } from '../src/lib/store';
import { forgetHands, mergeHands, unsaved } from '../src/lib/sync';

const hand = (id: string, updated: number, extra: Partial<Hand> = {}): Hand =>
  ({ ...blankHand(DEFAULT_CTX, 20000, 'BTN'), id, date: updated, updated, ...extra });
const carnet = (hands: Hand[], extra: Partial<Carnet> = {}): Carnet => ({ hands, ctx: DEFAULT_CTX, recent: [], gone: [], ...extra });
const ids = (c: Carnet) => c.hands.map(h => h.id).sort();

describe('lecture de la sauvegarde', () => {
  it('garde la note, la publication et le tournoi suivi ; la main est marquée sauvegardée', () => {
    const h = hand('a', 1000, { note: 'trop large', published: 'p1', ctx: { ...DEFAULT_CTX, kind: 'club', tournamentId: 't1', manual: true } });
    const r = readBackup('a', JSON.parse(JSON.stringify(h)), 1000)!;
    expect(r.note).toBe('trop large');
    expect(r.published).toBe('p1');
    expect(r.ctx.tournamentId).toBe('t1');
    expect(r.ctx.manual).toBe(true);
    expect(r.synced).toBe(1000);
    expect(r.updated).toBe(1000);
  });
  it('écarte une ligne illisible', () => {
    expect(readBackup('a', { seats: [] }, 1)).toBeNull();
    expect(readBackup('', hand('a', 1), 1)).toBeNull();
    expect(readBackup('a', hand('a', 1), 'x')).toBeNull();
  });
});

describe('fusion appareil / compte', () => {
  it('la version la plus récente gagne, main par main', () => {
    const local = carnet([hand('a', 200, { synced: 100, note: 'ici' }), hand('b', 100, { synced: 100, note: 'ici' })]);
    const cloud = [hand('a', 100, { synced: 100, note: 'compte' }), hand('b', 300, { synced: 300, note: 'compte' })];
    const m = mergeHands(local, cloud, 'u1');
    expect(m.hands.find(h => h.id === 'a')!.note).toBe('ici');      // modifiée ici depuis : elle repartira
    expect(m.hands.find(h => h.id === 'b')!.note).toBe('compte');   // modifiée ailleurs
    expect(unsaved(m)).toBe(1);
    expect(m.owner).toBe('u1');
  });
  it('supprimée ailleurs : disparaît ; notée sans compte : reste ; notée ailleurs : arrive', () => {
    const local = carnet([hand('gone', 100, { synced: 100 }), hand('new', 150)]);
    const m = mergeHands(local, [hand('other', 120, { synced: 120 })], 'u1');
    expect(ids(m)).toEqual(['new', 'other']);
    expect(m.hands.find(h => h.id === 'new')!.synced).toBeUndefined();
  });
  it('même version des deux côtés : marquée sauvegardée', () => {
    const m = mergeHands(carnet([hand('a', 100)]), [hand('a', 100, { synced: 100 })], 'u1');
    expect(m.hands[0].synced).toBe(100);
    expect(unsaved(m)).toBe(0);
  });
  it('à la déconnexion, seules les mains jamais sauvegardées restent', () => {
    const f = forgetHands(carnet([hand('a', 1, { synced: 1 }), hand('b', 2)], { owner: 'u1', gone: ['x'] }));
    expect(ids(f)).toEqual(['b']);
    expect(f.owner).toBeUndefined();
    expect(f.gone).toEqual([]);
  });
});

describe('limite du carnet', () => {
  it(`${MAX_HANDS} mains au plus ; les mains au vote ne comptent pas ; une main existante se modifie toujours`, () => {
    applySync(() => carnet(Array.from({ length: MAX_HANDS }, (_, i) => hand(`h${i}`, i + 1))));
    expect(isFull()).toBe(true);
    expect(saveHand(hand('new', 999))).toBe(false);
    expect(saveHand(hand('vote', 999, { published: 'p' }))).toBe(true);
    expect(counted(getCarnet().hands)).toBe(MAX_HANDS);
    expect(saveHand({ ...getCarnet().hands[3], note: 'modifiée' })).toBe(true);
  });
  it('supprimer une main sauvegardée la met en attente de suppression ; « Annuler » la fait repartir comme nouvelle', () => {
    applySync(() => carnet([hand('a', 1, { synced: 1 }), hand('b', 2)]));
    const gone = removeHand('a')!;
    expect(getCarnet().gone).toEqual(['a']);
    removeHand('b');
    expect(getCarnet().gone).toEqual(['a']);   // jamais sauvegardée : rien à supprimer du compte
    expect(saveHand(gone)).toBe(true);
    expect(getCarnet().gone).toEqual([]);
    expect(getCarnet().hands.find(h => h.id === 'a')!.synced).toBeUndefined();
  });
});
