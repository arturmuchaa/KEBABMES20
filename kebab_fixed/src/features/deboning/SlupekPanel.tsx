/** Słupek mięsa na ekranie rozbioru: ile brakuje do 200 kg, co nie ma etykiety
 *  i potwierdzenie składu przed drukiem. Zasady składu: `slupek.ts`. */
import { useState } from 'react'
import { AlertTriangle, Minus, Plus, Printer } from 'lucide-react'
import { fmtKg } from '@/lib/utils'
import type { LotPick } from './meatPallet'
import { CEL_SLUPKA_KG, stanSlupka, tylkoZPartii, ulozSlupek, zmienKg, type SkladSlupka } from './slupek'

const suma = (l: readonly LotPick[]) => l.reduce((s, x) => s + x.kg, 0)

export function BezEtykiety({ wolne }: { wolne: readonly LotPick[] }) {
  if (!wolne.length) return null
  return (
    <div data-testid="bez-etykiety" className="flex flex-col gap-1">
      <div className="flex justify-between text-[13px] font-bold" style={{ color: 'var(--mut)' }}>
        <span>Mięso bez etykiety</span><span style={{ color: 'var(--ink)' }}>{fmtKg(suma(wolne), 1)} kg</span>
      </div>
      {wolne.map(l => (
        <div key={l.lotNo} className="flex items-baseline justify-between text-base font-bold">
          <span>Partia {l.lotNo}</span><span className="hmi-v10-mono">{fmtKg(l.kg, 1)} kg</span>
        </div>
      ))}
    </div>
  )
}

export function SlupekPanel({ netKg, stable, partia, wolne, busy, zjedz = false, koniec = false, onEtykieta }: {
  /** Ten słupek ma już etykietę: następna dopiero po zjeździe z wagi. */
  zjedz?: boolean
  /** Koniec zmiany: wolno wydrukować etykietę na niepełny słupek. */
  koniec?: boolean
  netKg: number; stable: boolean; partia: string; wolne: readonly LotPick[]; busy: boolean
  onEtykieta: () => void
}) {
  const stan = stanSlupka(netKg, partia, wolne, koniec)
  const gotowe = stable && !busy && !zjedz && (stan === 'rowno' || stan === 'koncowka')
  const napis = busy ? 'Drukuję…'
    : zjedz ? 'Etykieta gotowa, zjedź z wagi'
    : !partia ? 'Wybierz partię'
    : stan === 'pusto' ? 'Etykieta słupka 200 kg'
    : !stable ? 'Czekam na wagę…'
    : stan === 'za-malo' ? `Brakuje ${fmtKg(CEL_SLUPKA_KG - netKg, 1)} kg do 200 kg`
    : stan === 'za-duzo' ? `Zdejmij ${fmtKg(netKg - CEL_SLUPKA_KG, 1)} kg`
    : stan === 'koncowka' ? `Etykieta końcówki ${fmtKg(netKg, 1)} kg`
    : 'Etykieta słupka 200 kg'
  return (
    <div className="flex flex-col gap-3 px-3 py-3 mt-1" style={{ borderRadius: 10, border: '1px solid var(--line)' }}>
      <BezEtykiety wolne={wolne} />
      <button type="button" disabled={!gotowe} onClick={onEtykieta}
        className="h-14 font-extrabold text-base flex items-center justify-center gap-2"
        style={{ borderRadius: 10, background: gotowe ? 'var(--success)' : 'var(--panel)',
          color: gotowe ? '#fff' : stan === 'za-duzo' ? 'var(--red)' : 'var(--ink)',
          border: `1.5px solid ${gotowe ? 'var(--success)' : 'var(--line)'}` }}>
        <Printer size={18} />{napis}
      </button>
    </div>
  )
}

/** Zajmuje miejsce kafli pracowników: kolejne mięso zważymy dopiero po słupku
 *  z resztą starej partii. */
export function NajpierwLaczony({ partia, wolne, reszty, onBrakReszty }: {
  partia: string; wolne: readonly LotPick[]; reszty: readonly LotPick[]; onBrakReszty: () => void
}) {
  const s = partia ? ulozSlupek(CEL_SLUPKA_KG, partia, wolne, reszty) : null
  return (
    <div role="alert" aria-label="Najpierw słupek łączony" className="flex flex-col gap-5 p-6"
      style={{ borderRadius: 14, background: 'var(--panel)', border: '2px solid var(--amb)', color: 'var(--ink)' }}>
      <div className="flex items-center gap-3 font-extrabold text-2xl leading-tight">
        <AlertTriangle size={28} className="flex-shrink-0" style={{ color: 'var(--amb)' }} /> Najpierw słupek łączony
      </div>
      <p className="text-base font-semibold">Została reszta starej partii. Dołóż do niej świeże mięso, zważ razem i wydrukuj etykietę.</p>
      {s ? (
        <div className="flex flex-col">
          {s.lots.map(l => (
            <div key={l.lotNo} className="flex items-baseline justify-between gap-3 py-3" style={{ borderTop: '1px solid var(--line)' }}>
              <span className="font-extrabold text-xl">Partia {l.lotNo}
                <span className="block text-sm font-semibold" style={{ color: 'var(--mut)' }}>{reszty.some(r => r.lotNo === l.lotNo) ? 'reszta, całość' : 'świeże mięso'}</span></span>
              <span className="hmi-v10-mono font-extrabold text-2xl whitespace-nowrap">{fmtKg(l.kg, 1)} kg</span>
            </div>
          ))}
          <div className="flex items-baseline justify-between py-3 font-extrabold text-xl" style={{ borderTop: '2px solid var(--ink)' }}>
            <span>Słupek</span><span className="hmi-v10-mono text-2xl">{fmtKg(CEL_SLUPKA_KG, 1)} kg</span>
          </div>
        </div>
      ) : <p className="text-lg font-extrabold">Wybierz na górze partię ze świeżym mięsem.</p>}
      <p className="text-sm font-semibold" style={{ color: 'var(--mut)' }}>Pracownicy wrócą na ekran po wydruku etykiety.</p>
      <button type="button" onClick={onBrakReszty} className="h-12 text-sm font-bold"
        style={{ borderRadius: 10, border: '1px solid var(--line)', color: 'var(--mut)' }}>Nie ma tej reszty (kod serwisowy)</button>
    </div>
  )
}

export function SkladSlupkaOkno({ netKg, partia, wolne, reszty = [], onDrukuj, onZamknij }: {
  netKg: number; partia: string; wolne: readonly LotPick[]
  /** Reszty zakończonych partii: wchodzą w całości, bez zmiany kilogramów. */
  reszty?: readonly LotPick[]
  onDrukuj: (s: SkladSlupka) => void; onZamknij: () => void
}) {
  const [s, setS] = useState(() => ulozSlupek(netKg, partia, wolne, reszty)!)
  const sam = tylkoZPartii(netKg, partia, wolne)
  const mozeSam = !!sam && sam.brakKg === 0 && s.lots.length > 1 && !reszty.length
  const stala = (nr: string) => reszty.some(r => r.lotNo === nr)
  const krok = (nr: string, o: number) => zmienKg(s, nr, o, partia, wolne)
  // Końcówka zdjęta do zera zostaje na liście, żeby dało się ją przywrócić.
  const wiersze = wolne.filter(l => l.lotNo === partia || s.lots.some(x => x.lotNo === l.lotNo) || (!stala(l.lotNo) && !!krok(l.lotNo, 1)))
    .sort((a, b) => Number(a.lotNo === partia) - Number(b.lotNo === partia))
  return (
    <div className="fixed inset-0 z-[57] flex items-center justify-center bg-black/50">
      <div role="dialog" aria-label="Skład słupka" className="w-[760px] max-w-[96vw] flex flex-col gap-5 p-7"
        style={{ borderRadius: 14, background: 'var(--panel)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
        <div className="flex items-baseline justify-between">
          <h3 className="font-extrabold text-2xl">Co leży w tym słupku?</h3>
          <span className="hmi-v10-mono font-extrabold text-3xl">{fmtKg(s.kg, 1)} kg</span>
        </div>
        <div className="flex flex-col">
          {wiersze.map(l => {
            const kg = s.lots.find(x => x.lotNo === l.lotNo)?.kg ?? 0
            return (
              <div key={l.lotNo} data-testid={`sklad-${l.lotNo}`} className="flex items-center gap-4 py-3"
                style={{ borderTop: '1px solid var(--line)' }}>
                <div className="flex-1">
                  <div className="font-extrabold text-2xl">Partia {l.lotNo}</div>
                  <div className="text-sm font-semibold" style={{ color: 'var(--mut)' }}>
                    Bez etykiety {fmtKg(l.kg, 1)} kg, po druku zostanie {fmtKg(Math.max(0, l.kg - kg), 1)} kg
                  </div>
                </div>
                {l.lotNo !== partia && !stala(l.lotNo) && [-10, -1].map(o => <Krok key={o} o={o} nr={l.lotNo} wolno={!!krok(l.lotNo, o)} onClick={() => setS(krok(l.lotNo, o)!)} />)}
                <span className="hmi-v10-mono font-extrabold text-3xl text-right" style={{ minWidth: 130 }}>{fmtKg(kg, 1)} kg</span>
                {l.lotNo !== partia && !stala(l.lotNo) && [1, 10].map(o => <Krok key={o} o={o} nr={l.lotNo} wolno={!!krok(l.lotNo, o)} onClick={() => setS(krok(l.lotNo, o)!)} />)}
              </div>
            )
          })}
        </div>
        {s.brakKg > 0 && (
          <div role="alert" className="flex items-center gap-3 px-4 py-3 text-base font-bold"
            style={{ borderRadius: 10, background: 'var(--redSoft)', border: '1px solid var(--redLine)', color: 'var(--red)' }}>
            <AlertTriangle size={22} className="flex-shrink-0" />
            Na wadze jest o {fmtKg(s.brakKg, 1)} kg więcej, niż zważono na rozbiorze. Sprawdź pojemniki i wózek.
          </div>
        )}
        <button type="button" disabled={s.brakKg > 0} onClick={() => onDrukuj(s)}
          className="h-16 text-xl font-extrabold flex items-center justify-center gap-3"
          style={{ borderRadius: 12, background: s.brakKg > 0 ? 'var(--bg)' : 'var(--success)', color: s.brakKg > 0 ? 'var(--mut)' : '#fff' }}>
          <Printer size={22} /> Zgadza się, drukuj etykietę
        </button>
        <div className="flex gap-3">
          <button type="button" onClick={onZamknij} className="flex-1 h-14 text-base font-bold"
            style={{ borderRadius: 10, border: '1px solid var(--line)', color: 'var(--mut)' }}>Wróć do wagi</button>
          {mozeSam && <button type="button" onClick={() => setS(sam!)} className="flex-1 h-14 text-base font-bold"
            style={{ borderRadius: 10, border: '1.5px solid var(--accent)', color: 'var(--accent)' }}>Tylko partia {partia}</button>}
        </div>
      </div>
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
