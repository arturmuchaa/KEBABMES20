import React, { useCallback, useEffect, useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import type { Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { SzkieletBloku } from '../../ui/Szkielet'
import { FlagIcon } from '../../ui/Glyphs'
import { wycofanieApi, type SprawaNaLiscie, type SprawaWycofania } from '@/lib/api'
import { dataPl } from '../karty-pk/model'
import { Sprawa } from './Sprawa'
import './wycofanie.css'

/** Klucz, którym moduł śledzenia przekazuje świeżo założoną sprawę do otwarcia. */
export const KLUCZ_OTWORZ = 'wycofanie:otworz'
const MIESIACE_11 = 11 * 30.5 * 24 * 3600 * 1000

export function WycofanieModule({ active, setCtx, setCmds }: { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }) {
  const [lista, setLista] = useState<SprawaNaLiscie[] | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [sprawa, setSprawa] = useState<SprawaWycofania | null>(null)
  const [wybrana, setWybrana] = useState<string | null>(null)

  const odswiez = useCallback(() => {
    wycofanieApi.lista().then(l => { setLista(l); setBlad(null) }).catch(e => setBlad(String((e as Error).message || e)))
  }, [])
  useEffect(() => { odswiez() }, [odswiez])
  useEffect(() => {
    if (!active) return
    const id = sessionStorage.getItem(KLUCZ_OTWORZ)
    if (id) { sessionStorage.removeItem(KLUCZ_OTWORZ); setWybrana(id); odswiez() }
  }, [active, odswiez])
  useEffect(() => {
    if (!wybrana) return
    setSprawa(null)
    wycofanieApi.sprawa(wybrana).then(setSprawa).catch(e => setBlad(String((e as Error).message || e)))
  }, [wybrana])
  const otwarte = (lista ?? []).filter(s => s.status === 'otwarta').length
  useEffect(() => { if (active) { setCmds([]); setCtx(<span>Wycofanie z rynku · otwarte sprawy <b>{otwarte}</b></span>) } }, [active, otwarte, setCmds, setCtx])

  const ostatniTest = (lista ?? []).filter(s => s.kind === 'test').map(s => s.startedAt).sort().pop()
  const testZalegly = lista !== null && (!ostatniTest || Date.now() - new Date(ostatniTest).getTime() > MIESIACE_11)

  return (
    <div className="work wy-modul">
      <div className="wy-uklad">
        <nav className="wy-lista" aria-label="Sprawy wycofania">
          {testZalegly && <div className="note warn" role="status"><FlagIcon level="warn" size={15} />
            <div>{ostatniTest ? <>Ostatni test wycofania był {dataPl(ostatniTest)}.</> : <>Nie ma jeszcze żadnego testu wycofania.</>} Procedura 2.7: test raz w roku, maks. 4 godziny — zacznij go z modułu Śledzenie partii („Test wycofania”).</div></div>}
          {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
          {!lista && !blad && <SzkieletBloku linie={6} opis="Wczytuję sprawy…" />}
          {lista && lista.length === 0 && <Pusto ikona={<ShieldAlert size={20} />} tytul="Brak spraw">Sprawę zakładasz z modułu Śledzenie partii: wyszukaj partię i wybierz „Wycofanie” albo „Test wycofania”.</Pusto>}
          {(lista ?? []).map(s => (
            <button key={s.id} type="button" className={`wy-wiersz${wybrana === s.id ? ' on' : ''}`} onClick={() => setWybrana(s.id)}>
              <span className="wy-w1"><b>{s.number}</b>
                <span className={`tag ${s.status === 'otwarta' ? (s.kind === 'test' ? 'info' : 'warn') : 'ok'}`}>{s.kind === 'test' ? 'Test' : 'Wycofanie'} · {s.status === 'otwarta' ? 'otwarta' : 'zakończona'}</span></span>
              <span className="wy-w2"><span className="ell">{s.productName ?? s.startKlucz}</span><span className="faint">{dataPl(s.startedAt)} · {s.odbiorcow} odb.</span></span>
            </button>
          ))}
        </nav>
        <main className="wy-prawa">
          {!wybrana && <Pusto ikona={<ShieldAlert size={20} />} tytul="Wybierz sprawę">Sprawa prowadzi przez procedurę 2.7: komunikat do odbiorców, potwierdzenia, ilości wycofane, PLW i raport końcowy.</Pusto>}
          {wybrana && !sprawa && !blad && <SzkieletBloku linie={10} opis="Wczytuję sprawę…" />}
          {sprawa && <Sprawa s={sprawa} onZmiana={s => { setSprawa(s); odswiez() }} />}
        </main>
      </div>
    </div>
  )
}
