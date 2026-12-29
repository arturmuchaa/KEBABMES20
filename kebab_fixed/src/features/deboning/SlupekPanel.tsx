/** Słupek mięsa: jeden ekran do ważenia, bez wybierania pracownika. Wcześniej
 *  hala klikała przypadkową osobę tylko po to, żeby odblokować wagę. Zasady
 *  składu partii: `slupek.ts`. */
import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Check, Minus, Plus, Printer, Scale, X } from 'lucide-react'
import { fmtKg } from '@/lib/utils'
import type { MeatPallet } from '@/lib/api'
import type { LotPick } from './meatPallet'
import type { ScaleState } from './useScale'
import { E2_TARE_KG, byproductTareOptions } from './utils/weighing'
import { CEL_SLUPKA_KG, partiaLaczonego, stanSlupka, ulozSlupek, zmienKg, type SkladSlupka } from './slupek'

const suma = (l: readonly LotPick[]) => l.reduce((s, x) => s + x.kg, 0)
const bs = (nr: string) => /-BS$/i.test(nr)
/** Hala układa dziewięć pojemników na słupku; dziesiąty tylko na wszelki wypadek. */
const E2_NA_SLUPKU = 9
const E2_NAJWYZEJ = 10

/** Ćwiartka partii, która jest jeszcze w systemie (magazyn i otwarte pobrania). */
export type Cwiartka = Readonly<Record<string, number>>
const ileCwiartki = (c: Cwiartka, nr: string) => c[nr.replace(/-BS$/i, '')] ?? 0

export function BezEtykiety({ wolne, cwiartka = {}, partia = '' }: { wolne: readonly LotPick[]; cwiartka?: Cwiartka; partia?: string }) {
  if (!wolne.length) return null
  return (
    <div data-testid="bez-etykiety" className="flex flex-col gap-1">
      <div className="flex justify-between text-[13px] font-bold" style={{ color: 'var(--mut)' }}>
        <span>Mięso bez etykiety</span><span style={{ color: 'var(--ink)' }}>{fmtKg(suma(wolne), 1)} kg</span>
      </div>
      {wolne.map(l => (
        <div key={l.lotNo}>
          <div className="flex items-baseline justify-between text-base font-bold">
            <span>Partia {l.lotNo}</span><span className="hmi-v10-mono">{fmtKg(l.kg, 1)} kg</span>
          </div>
          {wolne.length > 1 && l.lotNo !== partia && ileCwiartki(cwiartka, l.lotNo) > 0 && (
            <p className="text-sm font-bold" style={{ color: 'var(--amb)' }}>odłóż osobno, jeszcze {fmtKg(ileCwiartki(cwiartka, l.lotNo), 0)} kg ćwiartki</p>
          )}
        </div>
      ))}
    </div>
  )
}

/** Zajmuje miejsce kafli pracowników: kolejne mięso zważymy dopiero po słupku
 *  z resztą starej partii. */
export function NajpierwLaczony({ partia, wolne, reszty, onZwaz, onBrakReszty }: {
  partia: string; wolne: readonly LotPick[]; reszty: readonly LotPick[]; onZwaz: () => void; onBrakReszty: () => void
}) {
  const s = partia ? ulozSlupek(CEL_SLUPKA_KG, partia, wolne, reszty) : null
  // Starej partii starcza na cały słupek: łączony będzie dopiero następny.
  const samaStara = !!s && s.lots.every(l => reszty.some(r => r.lotNo === l.lotNo))
  const tytul = samaStara ? 'Najpierw słupek ze starej partii' : 'Najpierw słupek łączony'
  return (
    <div role="alert" aria-label={tytul} className="flex flex-col gap-5 p-6"
      style={{ borderRadius: 14, background: 'var(--panel)', border: '2px solid var(--amb)', color: 'var(--ink)' }}>
      <div className="flex items-center gap-3 font-extrabold text-2xl leading-tight">
        <AlertTriangle size={28} className="flex-shrink-0" style={{ color: 'var(--amb)' }} /> {tytul}
      </div>
      <p className="text-base font-semibold">{samaStara ? 'Ze starej partii zostało mięso na cały słupek. Zważ je bez dokładania nowej.' : 'Została reszta starej partii. Dołóż do niej świeże mięso, zważ razem i wydrukuj etykietę.'}</p>
      {s ? (
        <div className="flex flex-col">
          {s.lots.map(l => (
            <div key={l.lotNo} className="flex items-baseline justify-between gap-3 py-3" style={{ borderTop: '1px solid var(--line)' }}>
              <span className="font-extrabold text-xl">Partia {l.lotNo}
                <span className="block text-sm font-semibold" style={{ color: 'var(--mut)' }}>{!reszty.some(r => r.lotNo === l.lotNo) ? 'świeże mięso' : samaStara ? 'stara partia' : 'reszta, całość'}</span></span>
              <span className="hmi-v10-mono font-extrabold text-2xl whitespace-nowrap">{fmtKg(l.kg, 1)} kg</span>
            </div>
          ))}
          <div className="flex items-baseline justify-between py-3 font-extrabold text-xl" style={{ borderTop: '2px solid var(--ink)' }}>
            <span>Słupek</span><span className="hmi-v10-mono text-2xl">{fmtKg(CEL_SLUPKA_KG, 1)} kg</span>
          </div>
        </div>
      ) : null}
      <button type="button" onClick={onZwaz} className="h-16 text-xl font-extrabold flex items-center justify-center gap-3"
        style={{ borderRadius: 12, background: 'var(--accent)', color: '#fff' }}><Scale size={24} /> {samaStara ? 'Zważ słupek' : 'Zważ słupek łączony'}</button>
      <p className="text-sm font-semibold" style={{ color: 'var(--mut)' }}>Pracownicy wrócą na ekran po wydruku etykiety.</p>
      <button type="button" onClick={onBrakReszty} className="h-12 text-sm font-bold"
        style={{ borderRadius: 10, border: '1px solid var(--line)', color: 'var(--mut)' }}>Nie ma tej reszty (kod serwisowy)</button>
    </div>
  )
}

export interface SlupekDoDruku { partia: string; sklad: SkladSlupka; containers: number; tareLabel: string; tareKg: number }

export function SlupekEkran({ scale, cartTares, wolne, reszty, wRozbiorze, cwiartka = {}, partiaStart, koniec = false, busy, zjedz, slupki, onDrukuj, onDodruk, onZamknij }: {
  scale: ScaleState; cartTares: number[]
  wolne: readonly LotPick[]
  /** Reszty zakończonych partii: wchodzą w całości, bez zmiany kilogramów. */
  reszty: readonly LotPick[]
  /** Partie, które hala teraz rozbiera: z nich jest świeże mięso. */
  wRozbiorze: readonly string[]
  cwiartka?: Cwiartka
  partiaStart: string
  /** Koniec zmiany: wolno wydrukować etykietę na niepełny słupek. */
  koniec?: boolean
  busy: boolean
  /** Ten słupek ma już etykietę: następna dopiero po zjeździe z wagi. */
  zjedz: boolean
  slupki: readonly MeatPallet[]
  onDrukuj: (o: SlupekDoDruku) => void
  onDodruk: (p: MeatPallet) => void
  onZamknij: () => void
}) {
  const [wybrana, setWybrana] = useState(partiaStart)
  const [taraKey, setTaraKey] = useState<string | null>(null)
  const [e2, setE2] = useState(E2_NA_SLUPKU)
  const [lista, setLista] = useState(false)
  const swieze = wolne.filter(l => !reszty.some(r => r.lotNo === l.lotNo))
  // Partię podpowiada program: ta z ekranu, inaczej ta, z której leży najwięcej mięsa.
  // Reszta starej partii wchodzi sama, więc świeże mięso bierzemy z nowej.
  const partia = (swieze.length ? swieze : wolne).some(l => l.lotNo === wybrana) ? wybrana
    : partiaLaczonego(wolne, reszty) || ([...(swieze.length ? swieze : wolne)].sort((a, b) => b.kg - a.kg)[0]?.lotNo ?? '')
  const opcje = useMemo(() => byproductTareOptions(cartTares), [cartTares])
  const tara = opcje.find(o => o.key === taraKey)
  const net = tara ? Math.max(0, Math.round((scale.gross - tara.kg - e2 * E2_TARE_KG) * 10) / 10) : 0
  useEffect(() => { if (zjedz) { setTaraKey(null); setE2(E2_NA_SLUPKU) } }, [zjedz])

  const stan = stanSlupka(net, partia, wolne, koniec)
  const cel = koniec && stan === 'koncowka' ? net : CEL_SLUPKA_KG
  const klucz = JSON.stringify([cel, partia, wolne, reszty, koniec])
  const [zmiana, setZmiana] = useState<{ klucz: string; s: SkladSlupka } | null>(null)
  const s = zmiana?.klucz === klucz ? zmiana.s : ulozSlupek(cel, partia, wolne, reszty, koniec)
  const stala = (nr: string) => reszty.some(r => r.lotNo === nr)
  const krok = (nr: string, o: number) => koniec && s && s.brakKg === 0 ? zmienKg(s, nr, o, partia, wolne) : null
  const wiersze = wolne.filter(l => bs(l.lotNo) === bs(partia) && (l.lotNo === partia || !!s?.lots.some(x => x.lotNo === l.lotNo) || !!krok(l.lotNo, 1)))
    .sort((a, b) => Number(a.lotNo === partia) - Number(b.lotNo === partia))
  const odlozone = koniec ? [] : swieze.filter(l => l.lotNo !== partia && bs(l.lotNo) === bs(partia))
  const doWyboru = swieze.filter(l => wRozbiorze.includes(l.lotNo.replace(/-BS$/i, '')) || l.lotNo === partia)

  const gotowe = scale.connected && scale.stable && !busy && !zjedz && !!s && s.brakKg === 0 && (stan === 'rowno' || stan === 'koncowka')
  const napis = busy ? 'Drukuję…'
    : zjedz ? 'Etykieta gotowa, zjedź z wagi'
    : !scale.connected ? 'Waga niepodłączona'
    : !tara ? 'Wybierz wózek'
    : stan === 'pusto' ? 'Wjedź słupkiem na wagę'
    : !scale.stable ? 'Czekam na wagę…'
    : stan === 'za-malo' ? `Dołóż ${fmtKg(CEL_SLUPKA_KG - net, 1)} kg`
    : stan === 'za-duzo' ? `Zdejmij ${fmtKg(net - CEL_SLUPKA_KG, 1)} kg`
    : s && s.brakKg > 0 ? 'Za mało zważonego mięsa'
    : `Drukuj etykietę ${fmtKg(net, 1)} kg`

  return (
    <div role="dialog" aria-label="Ważenie słupka" className="fixed inset-0 z-[56] flex flex-col" style={{ background: 'var(--bg)', color: 'var(--ink)' }}>
      <div className="flex items-center gap-4 px-6 flex-shrink-0" style={{ height: 76, background: 'var(--panel)', borderBottom: '1px solid var(--line)' }}>
        <h2 className="font-extrabold text-2xl flex-1">Słupek mięsa</h2>
        <button type="button" onClick={() => setLista(v => !v)} className="h-12 px-5 text-base font-bold flex items-center gap-2"
          style={{ borderRadius: 10, border: '1px solid var(--line)' }}><Printer size={18} /> {lista ? 'Wróć do ważenia' : `Dzisiejsze słupki (${slupki.length})`}</button>
        <button type="button" onClick={onZamknij} className="h-12 px-5 text-base font-bold flex items-center gap-2"
          style={{ borderRadius: 10, border: '1px solid var(--line)' }}><X size={18} /> Zamknij</button>
      </div>
      {lista ? (
        <div className="flex-1 overflow-y-auto p-6 flex flex-col gap-2">
          {slupki.map(p => (
            <div key={p.id} className="flex items-center gap-6 px-5 py-3" style={{ borderRadius: 12, background: 'var(--panel)', border: '1px solid var(--line)' }}>
              <span className="font-extrabold text-xl" style={{ minWidth: 220 }}>{p.palletNo}</span>
              <span className="flex-1 text-lg font-semibold">{p.lots.map(l => `${l.lotNo}: ${fmtKg(l.kg, 1)} kg`).join(' + ')}</span>
              <span className="hmi-v10-mono font-extrabold text-xl">{fmtKg(p.kgNet, 1)} kg</span>
              <button type="button" disabled={busy} onClick={() => onDodruk(p)} className="h-12 px-5 font-bold"
                style={{ borderRadius: 10, border: '1.5px solid var(--accent)', color: 'var(--accent)' }}>Drukuj ponownie</button>
            </div>
          ))}
          {!slupki.length && <p className="text-lg font-semibold p-6" style={{ color: 'var(--mut)' }}>Dziś nie zważono jeszcze żadnego słupka.</p>}
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex gap-6 p-6">
          <section aria-label="Skład słupka" className="flex-1 min-w-0 overflow-y-auto flex flex-col gap-4 p-6" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)' }}>
            {doWyboru.length > 1 && (
              <div className="flex flex-col gap-2">
                <span className="text-base font-bold" style={{ color: 'var(--mut)' }}>Świeże mięso z partii</span>
                <div className="flex flex-wrap gap-3">
                  {doWyboru.map(l => (
                    <button key={l.lotNo} type="button" aria-pressed={l.lotNo === partia} onClick={() => setWybrana(l.lotNo)} className="h-16 px-7 text-2xl font-extrabold"
                      style={{ borderRadius: 12, background: l.lotNo === partia ? 'var(--accent)' : 'var(--panel)', color: l.lotNo === partia ? '#fff' : 'var(--ink)', border: `1.5px solid ${l.lotNo === partia ? 'var(--accent)' : 'var(--line)'}` }}>{l.lotNo}</button>
                  ))}
                </div>
              </div>
            )}
            <h3 className="font-extrabold text-2xl">Ułóż słupek</h3>
            {!wolne.length && <p className="text-lg font-semibold" style={{ color: 'var(--mut)' }}>Całe zważone mięso ma już etykiety. Najpierw zważ mięso pracowników.</p>}
            <div className="flex flex-col">
              {wiersze.map(l => {
                const kg = s?.lots.find(x => x.lotNo === l.lotNo)?.kg ?? 0
                const zmienna = l.lotNo !== partia && !stala(l.lotNo)
                return (
                  <div key={l.lotNo} data-testid={`sklad-${l.lotNo}`} className="flex items-center gap-3 py-4" style={{ borderTop: '1px solid var(--line)' }}>
                    <div className="flex-1">
                      <div className="font-extrabold text-3xl">Partia {l.lotNo}</div>
                      <div className="text-base font-semibold" style={{ color: stala(l.lotNo) ? 'var(--amb)' : 'var(--mut)' }}>
                        {stala(l.lotNo) ? (kg < l.kg ? `Stara partia, leży ${fmtKg(l.kg, 1)} kg` : 'Reszta starej partii, musi wejść cała') : `Bez etykiety leży ${fmtKg(l.kg, 1)} kg`}
                      </div>
                    </div>
                    {zmienna && [-10, -1].map(o => <Krok key={o} o={o} nr={l.lotNo} wolno={!!krok(l.lotNo, o)} onClick={() => setZmiana({ klucz, s: krok(l.lotNo, o)! })} />)}
                    <span className="hmi-v10-mono font-extrabold text-4xl text-right whitespace-nowrap" style={{ minWidth: 180 }}>{fmtKg(kg, 1)} kg</span>
                    {zmienna && [1, 10].map(o => <Krok key={o} o={o} nr={l.lotNo} wolno={!!krok(l.lotNo, o)} onClick={() => setZmiana({ klucz, s: krok(l.lotNo, o)! })} />)}
                  </div>
                )
              })}
            </div>
            {odlozone.length > 0 && (
              <div data-testid="odlozone" className="flex flex-col gap-3 pt-4" style={{ borderTop: '1px solid var(--line)' }}>
                {odlozone.map(l => (
                  <div key={l.lotNo}>
                    <div className="text-xl font-extrabold">Partia {l.lotNo} stoi osobno: {fmtKg(l.kg, 1)} kg</div>
                    <div className="text-base font-semibold" style={{ color: 'var(--mut)' }}>
                      Nie dokładaj jej tutaj{ileCwiartki(cwiartka, l.lotNo) > 0 ? `, jest jeszcze ${fmtKg(ileCwiartki(cwiartka, l.lotNo), 0)} kg ćwiartki` : ''}.</div>
                  </div>
                ))}
              </div>
            )}
            {!!s && s.brakKg > 0 && (
              <div role="alert" className="flex items-center gap-3 px-4 py-4 text-lg font-bold"
                style={{ borderRadius: 10, background: 'var(--ambSoft)', border: '1px solid var(--ambLine)', color: 'var(--amb)' }}>
                <AlertTriangle size={24} className="flex-shrink-0" />
                {stan === 'rowno' ? `Na wadze jest o ${fmtKg(s.brakKg, 1)} kg więcej, niż zważono pracownikom. Sprawdź pojemniki i wózek.`
                  : `Do pełnego słupka brakuje ${fmtKg(s.brakKg, 1)} kg. Najpierw zważ mięso kolejnego pracownika.`}
              </div>
            )}
          </section>
          <section aria-label="Waga" className="flex flex-col gap-4 min-h-0 overflow-y-auto" style={{ width: '46%' }}>
            <div className="p-6 flex flex-col gap-3" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)' }}>
              <div className="flex items-baseline justify-between">
                <span className="text-lg font-bold" style={{ color: 'var(--mut)' }}>Mięso na wadze</span>
                <span className="text-lg font-bold" style={{ color: 'var(--mut)' }}>cel {koniec ? 'całe mięso' : `${fmtKg(CEL_SLUPKA_KG, 1)} kg`}</span>
              </div>
              <div className="hmi-v10-mono font-extrabold leading-none" style={{ fontSize: 'clamp(72px, 7vw, 128px)', color: gotowe ? 'var(--success)' : 'var(--ink)' }}>
                {fmtKg(net, 1)} <span className="text-3xl">kg</span></div>
              <div style={{ height: 14, borderRadius: 7, background: 'var(--bg)', overflow: 'hidden' }}>
                <div style={{ height: '100%', width: `${Math.min(100, net / CEL_SLUPKA_KG * 100)}%`, background: gotowe ? 'var(--success)' : stan === 'za-duzo' ? 'var(--red)' : 'var(--accent)' }} />
              </div>
              <span className="text-base font-semibold" style={{ color: 'var(--mut)' }}>
                Brutto {fmtKg(scale.gross, 1)} kg{tara ? `, wózek ${fmtKg(tara.kg, 1)} kg, pojemniki ${fmtKg(e2 * E2_TARE_KG, 1)} kg` : ''}</span>
            </div>
            <div className="p-5 flex flex-col gap-3" style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)' }}>
              <span className="text-lg font-bold">Wózek</span>
              <div className="flex flex-wrap gap-3">
                {opcje.map(o => (
                  <button key={o.key} type="button" aria-label={o.tareLabel} aria-pressed={o.key === taraKey} onClick={() => setTaraKey(o.key)}
                    className="h-20 flex flex-col items-center justify-center" style={{ flex: '1 1 0', minWidth: 90, borderRadius: 12, background: o.key === taraKey ? 'var(--accent)' : 'var(--panel)', color: o.key === taraKey ? '#fff' : 'var(--ink)', border: `1.5px solid ${o.key === taraKey ? 'var(--accent)' : 'var(--line)'}` }}>
                    <span className="hmi-v10-mono font-extrabold text-2xl">{o.title}</span><span className="text-sm font-semibold">{o.sub}</span>
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-4">
                <span className="text-lg font-bold flex-1">Pojemniki E2</span>
                <button type="button" aria-label="Mniej pojemników" onClick={() => setE2(n => Math.max(0, n - 1))} className="w-20 h-16 flex items-center justify-center" style={{ borderRadius: 12, border: '1.5px solid var(--line)' }}><Minus size={26} /></button>
                <span className="hmi-v10-mono font-extrabold text-4xl text-center" style={{ minWidth: 70 }}>{e2}</span>
                <button type="button" aria-label="Więcej pojemników" disabled={e2 >= E2_NAJWYZEJ} onClick={() => setE2(n => Math.min(E2_NAJWYZEJ, n + 1))} className="w-20 h-16 disabled:opacity-30 flex items-center justify-center" style={{ borderRadius: 12, border: '1.5px solid var(--line)' }}><Plus size={26} /></button>
              </div>
            </div>
            <button type="button" disabled={!gotowe} onClick={() => onDrukuj({ partia, sklad: s!, containers: e2, tareLabel: tara!.tareLabel, tareKg: tara!.kg })}
              className="text-2xl font-extrabold flex items-center justify-center gap-3 flex-shrink-0"
              style={{ height: 96, borderRadius: 14, background: gotowe ? 'var(--success)' : 'var(--panel)', color: gotowe ? '#fff' : zjedz ? 'var(--success)' : 'var(--ink)', border: `1.5px solid ${gotowe || zjedz ? 'var(--success)' : 'var(--line)'}` }}>
              {zjedz ? <Check size={28} /> : gotowe ? <Printer size={28} /> : <Scale size={28} />}{napis}
            </button>
          </section>
        </div>
      )}
    </div>
  )
}

function Krok({ o, nr, wolno, onClick }: { o: number; nr: string; wolno: boolean; onClick: () => void }) {
  return (
    <button type="button" disabled={!wolno} onClick={onClick}
      aria-label={`${o > 0 ? 'Dodaj' : 'Odejmij'} ${Math.abs(o)} kg z partii ${nr}`}
      className="h-14 w-16 flex items-center justify-center gap-0.5 text-lg font-extrabold"
      style={{ borderRadius: 10, border: '1.5px solid var(--line)', color: wolno ? 'var(--ink)' : 'var(--line)' }}>
      {o > 0 ? <Plus size={16} /> : <Minus size={16} />}{Math.abs(o)}
    </button>
  )
}
