import React, { useEffect, useMemo, useRef, useState } from 'react'
import { wzApi, type TrybWydruku, type WzDoc } from '@/lib/api'
import { pozycjeWydruku, type WierszWydruku } from '@/features/wz/pozycjeWydruku'
import { FlagIcon } from '../../../ui/Glyphs'

const n3 = (n: number) => new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 3 }).format(n)
/** Jedna nazwa = jedno pole, choćby na papierze była w kilku wagach. */
function grupy(wiersze: WierszWydruku[]) {
  const m = new Map<string, WierszWydruku[]>()
  for (const w of wiersze) m.set(w.klucz, [...(m.get(w.klucz) ?? []), w])
  return [...m.entries()].map(([klucz, w]) => ({ klucz, nazwa: w[0].nazwa, w }))
}
const opis = (w: WierszWydruku) => {
  const kg = Number(w.total_kg ?? 0) > 0 ? `${n3(Number(w.total_kg))} kg` : ''
  if (w.unit === 'kg') return `${n3(Number(w.qty))} kg`
  return [Number(w.kg_per_unit) > 0 ? `${n3(Number(w.kg_per_unit))} kg` : '', `${n3(Number(w.qty))} ${w.unit}`, kg && `razem ${kg}`].filter(Boolean).join(', ')
}

/** Co WZ pokaże na wydruku i pod jaką nazwą. Zapis od razu: po kliknięciu wyboru i po wyjściu z pola. */
export function WydrukWz({ wzId, odswiez, onZmiana }: { wzId: string; odswiez: number; onZmiana: () => void }) {
  const [doc, setDoc] = useState<WzDoc | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [zapisano, setZapisano] = useState(false)
  // Zapisy idą po kolei: wyjście z pola i kliknięcie wyboru zdarzają się w tej samej chwili.
  const kolejka = useRef<Promise<void>>(Promise.resolve())
  const ostatni = useRef<WzDoc | null>(null)
  const ustaw = (d: WzDoc) => { ostatni.current = d; setDoc(d) }
  useEffect(() => {
    let zywe = true
    wzApi.byId(wzId).then(d => { if (zywe) { ustaw(d); setBlad(null) } }).catch(e => { if (zywe) setBlad(e instanceof Error ? e.message : 'Nie udało się wczytać pozycji') })
    return () => { zywe = false }
  }, [wzId, odswiez])
  const p = useMemo(() => (doc ? pozycjeWydruku(doc.lines, doc.wydruk) : null), [doc])

  const zapisz = (zmiana: { tryb?: TrybWydruku; klucz?: string; nazwa?: string }) => {
    kolejka.current = kolejka.current.then(async () => {
      const d = ostatni.current
      if (!d) return
      const tryb = zmiana.tryb ?? pozycjeWydruku(d.lines, d.wydruk).tryb
      const nazwy = (d.wydruk?.nazwy ?? []).filter(n => n.tryb === tryb && n.klucz !== zmiana.klucz).map(({ klucz, nazwa }) => ({ klucz, nazwa }))
      if (zmiana.klucz && zmiana.nazwa) nazwy.push({ klucz: zmiana.klucz, nazwa: zmiana.nazwa })
      setZapisano(false)
      try { ustaw(await wzApi.ustawWydruk(wzId, tryb, nazwy)); setBlad(null); setZapisano(true); onZmiana() }
      catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać'); setDoc({ ...d }) }
    })
  }
  if (!p) return blad ? <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div> : null
  const wybor = (t: TrybWydruku, label: string) => (
    <button type="button" aria-pressed={p.tryb === t} disabled={t === 'zbiorczo' && !p.mozeZbiorczo}
      data-tip={t === 'zbiorczo' && !p.mozeZbiorczo ? 'Na tej WZ nie ma kebabu, który da się zebrać według mięsa' : undefined}
      onClick={() => { if (p.tryb !== t) zapisz({ tryb: t }) }}>{label}</button>)
  return (
    <section className="wd" aria-label="Na wydruku">
      <div className="wd-g">
        <h3>Na wydruku</h3>
        <div className="seg" role="group" aria-label="Pozycje na wydruku">{wybor('zbiorczo', 'Zbiorczo')}{wybor('wszystkie', 'Wszystkie pozycje')}</div>
        <span className="sub" role="status">{zapisano ? 'Zapisano' : ''}</span>
      </div>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      {p.tryb === 'wszystkie' && p.brakRozbicia && <div className="note warn"><FlagIcon level="warn" size={15} /><div>Ta starsza WZ nie ma zapisanego podziału na wagi, więc część pozycji zostaje razem.</div></div>}
      <div className="wd-lista">
        {grupy(p.wiersze).map(g => (
          <div className="wd-w" key={`${p.tryb}|${g.klucz}`}>
            <div>
              <PoleNazwy wartosc={g.nazwa} domyslna={g.klucz} onZapis={nazwa => zapisz({ klucz: g.klucz, nazwa })} />
              {g.nazwa !== g.klucz && <div className="wd-przed"><span>w programie: {g.klucz}</span><button type="button" className="linkish" onClick={() => zapisz({ klucz: g.klucz, nazwa: '' })}>Przywróć</button></div>}
            </div>
            <ul>{g.w.map((w, i) => <li key={i}>{opis(w)}</li>)}</ul>
          </div>))}
      </div>
    </section>
  )
}

function PoleNazwy({ wartosc, domyslna, onZapis }: { wartosc: string; domyslna: string; onZapis: (n: string) => void }) {
  const [t, setT] = useState(wartosc)
  useEffect(() => setT(wartosc), [wartosc])
  const zapisz = () => {
    const n = t.replace(/\s+/g, ' ').trim()
    if (!n) setT(domyslna)
    if ((n || domyslna) !== wartosc) onZapis(n === domyslna ? '' : n)
  }
  return <input className="field" value={t} maxLength={120} aria-label={`Nazwa na wydruku: ${domyslna}`} onChange={e => setT(e.target.value)} onBlur={zapisz}
    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } }} />
}
