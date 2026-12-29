/**
 * Zapisane przyjęcia na HMI magazynu (właściciel 29.12.2026): po podpisie można wejść w dostawę i zobaczyć
 * to samo co przed zapisem — partie, pojemniki, palety — oraz wynik kontroli. Tylko podgląd: poprawia biuro.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { magazynApi, type DostawaZapisana } from '@/lib/api'
import { KartaDostawy } from './KartaDostawy'
import { dzien, godzina, kgPl, opisNosnikow, progDostawy } from './model'

const ZIELONY = '#166534'

function stan(d: DostawaZapisana): { t: string; kolor: string } {
  const w = d.hall?.verdict ?? d.check.verdict
  if (w === 'N') return { t: 'Odmowa', kolor: 'var(--red)' }
  if (w === 'K') return { t: 'Przyjęta', kolor: ZIELONY }
  return { t: 'Bez kontroli', kolor: 'var(--mut)' }
}

/** `wersja` zmienia się po każdym podpisie — lista pobiera się wtedy od nowa. */
export function ZapisanePrzyjecia({ wersja }: { wersja: string }) {
  const [lista, setLista] = useState<DostawaZapisana[] | null>(null)
  const [blad, setBlad] = useState(false)
  const [otwarta, setOtwarta] = useState<string | null>(null)
  const nr = useRef(0)
  const pobierz = useCallback(async () => {
    const moj = ++nr.current
    try { const l = await magazynApi.przyjeciaHistoria(); if (moj === nr.current) { setLista(l); setBlad(false) } }
    catch { if (moj === nr.current) setBlad(true) }
  }, [])
  useEffect(() => { void pobierz(); return () => { nr.current++ } }, [pobierz, wersja])

  const d = lista?.find(x => x.id === otwarta)
  if (d) return <Podglad d={d} onWroc={() => setOtwarta(null)} />
  if (!lista) return (
    <div className="grid min-h-0 flex-1 place-items-center p-6 text-center"><div>
      <div className="text-[26px] font-extrabold">{blad ? 'Nie udało się pobrać przyjęć' : 'Wczytuję przyjęcia…'}</div>
      {blad ? <button type="button" onClick={() => void pobierz()} className="mt-4 min-h-14 rounded-xl px-8 text-[18px] font-bold" style={{ background: 'var(--accent)', color: '#fff' }}>Spróbuj ponownie</button> : null}
    </div></div>)
  if (!lista.length) return <div className="grid min-h-0 flex-1 place-items-center p-6 text-[22px] font-bold" style={{ color: 'var(--mut)' }}>Brak przyjęć z ostatnich 14 dni</div>

  const dni = [...new Set(lista.map(x => x.receivedDate))]
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-5 px-6">
      {dni.map(dz => (
        <section key={dz} className="mb-5" aria-label={`Przyjęcia ${dzien(dz)}`}>
          <h2 className="mb-2 text-[20px] font-extrabold">{dzien(dz)}</h2>
          <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
            {lista.filter(x => x.receivedDate === dz).map((x, i) => {
              const s = stan(x)
              return (
                <button key={x.id} type="button" onClick={() => setOtwarta(x.id)}
                  className="grid min-h-[84px] w-full items-center gap-6 px-6 py-3 text-left text-[17px]"
                  style={{ gridTemplateColumns: 'minmax(0, 1.6fr) minmax(0, 1.1fr) 230px minmax(0, 1fr) 30px', borderTop: i ? '1px solid var(--line)' : undefined }}>
                  <span className="min-w-0"><b className="block text-[20px] leading-tight">{x.supplier}</b><span style={{ color: 'var(--mut)' }}>Przyjęcie {x.no}</span></span>
                  <span className="min-w-0"><span className="block text-[14px]" style={{ color: 'var(--mut)' }}>{x.batches.length > 1 ? 'Partie' : 'Partia'}</span><b className="hmi-v10-mono text-[20px]">{x.batches.map(b => b.no).join(', ')}</b></span>
                  <span className="text-right"><b className="hmi-v10-mono block text-[20px]">{kgPl(x.kg)} kg</b><span className="text-[14px]" style={{ color: 'var(--mut)' }}>{opisNosnikow(x)}</span></span>
                  <span className="min-w-0"><b className="block" style={{ color: s.kolor }}>{s.t}{x.hall ? ` o ${godzina(x.hall.acceptedAt)}` : ''}</b><span style={{ color: 'var(--mut)' }}>{x.hall ? x.hall.acceptedBy : 'zapis z biura'}</span></span>
                  <span aria-hidden="true" className="text-right text-[30px]" style={{ color: 'var(--mut)' }}>›</span>
                </button>)
            })}
          </div>
        </section>
      ))}
    </div>
  )
}

function Podglad({ d, onWroc }: { d: DostawaZapisana; onWroc: () => void }) {
  const s = stan(d), k = d.check, prog = progDostawy(d)
  const temp = (n: number | null) => (n === null ? '—' : `${n.toLocaleString('pl-PL', { minimumFractionDigits: 1 }).replace('-', '−')} °C`)
  const ocena = (v: 'bz' | 'N' | null, tak: string, nie: string) => (v === null ? { t: '—' } : v === 'bz' ? { t: tak, kolor: ZIELONY } : { t: nie, kolor: 'var(--red)' })
  const wiersze: Array<{ n: string; t: string; kolor?: string; dopisek?: string }> = [
    ...([['Mięso', k.tempMeat], ['Komora auta', k.tempChamber]] as const).map(([n, t]) => {
      const zle = t !== null && t > prog.maxC
      return { n: `Temperatura: ${n.toLowerCase()}`, t: temp(t), kolor: zle ? 'var(--red)' : undefined, dopisek: `${zle ? 'Za ciepło, norma' : 'Norma'} ${prog.opis}` }
    }),
    { n: 'Czystość auta i wygląd towaru', ...ocena(k.visual, 'W porządku', 'Zastrzeżenia') },
    { n: 'Towar zgodny z dokumentami', ...ocena(k.kgMatch, 'Zgodny', 'Niezgodny') },
    ...(d.hall ? [{ n: 'Puste pojemniki oddane kierowcy', t: String(d.hall.retE2) }, { n: 'Puste palety H1 oddane kierowcy', t: String(d.hall.retH1) }] : []),
  ]
  return (
    <div className="grid min-h-0 flex-1 gap-5 p-5 px-6" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(480px, 720px)' }}>
      <KartaDostawy d={d} />
      <section className="flex min-h-0 flex-col gap-3" aria-label="Wynik przyjęcia">
        <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
          <div className="px-6 py-5" style={{ borderBottom: '1px solid var(--line)' }}>
            <h3 className="text-[26px] font-extrabold leading-tight" style={{ color: s.kolor }}>{s.t}</h3>
            <p className="mt-1 text-[16px]">{d.hall ? <>{dzien(d.hall.acceptedAt)}, {godzina(d.hall.acceptedAt)}, podpis: <b>{d.hall.acceptedBy}</b></> : 'Magazyn nie podpisał tej dostawy na panelu'}</p>
            {d.hall ? <p className="mt-1 text-[16px]" style={{ color: 'var(--mut)' }}>{d.hall.checked ? 'Biuro sprawdziło i podpisało' : 'Czeka na podpis biura'}</p> : null}
          </div>
          <dl>
            {wiersze.map((w, i) => (
              <div key={w.n} className="flex min-h-[62px] items-center gap-4 px-6 py-2" style={{ borderTop: i ? '1px solid var(--lineSoft)' : undefined }}>
                <dt className="min-w-0 flex-1 text-[17px]">{w.n}{w.dopisek ? <span className="block text-[14px]" style={{ color: w.kolor ?? 'var(--mut)' }}>{w.dopisek}</span> : null}</dt>
                <dd className={`text-[22px] font-bold${/\d/.test(w.t) ? ' hmi-v10-mono' : ''}`} style={{ color: w.kolor }}>{w.t}</dd>
              </div>
            ))}
          </dl>
          {k.ncDescription || k.ncAction ? <div className="px-6 py-4 text-[17px]" style={{ background: 'var(--redSoft)', borderTop: '1px solid var(--redLine)' }}>
            {k.ncDescription ? <p><b>Co było nie tak:</b> {k.ncDescription}</p> : null}{k.ncAction ? <p><b>Co zrobiono:</b> {k.ncAction}</p> : null}</div> : null}
        </div>
        <button type="button" onClick={onWroc} className="min-h-[72px] shrink-0 rounded-2xl text-[20px] font-extrabold" style={{ background: 'var(--panel)', border: '1.5px solid var(--line)' }}>Wróć do listy</button>
      </section>
    </div>
  )
}
