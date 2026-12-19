import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ClipboardCheck, Lock, Printer } from 'lucide-react'
import type { Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { SzkieletBloku } from '../../ui/Szkielet'
import { FlagIcon } from '../../ui/Glyphs'
import { useNaZywo } from '@/hooks/useNaZywo'
import { productionCardsApi, type DzienKart, type KartaNaLiscie, type KartaPk } from '@/lib/api'
import { KartaPkEdytor } from './KartaPk'
import { BilansDostaw } from './BilansDostaw'
import { StanOtwarcia } from './StanOtwarcia'
import { WydrukKartDialog } from './WydrukKartyPk'
import { fmtKg, fmtIle } from './model'
import './karty-pk.css'

const DNI_TYG = ['Nd', 'Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'So']
const dzienSlowem = (iso: string) => {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00`)
  return `${DNI_TYG[d.getDay()]} ${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`
}
const isoDzien = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export type ZakladkaKart = 'karty' | 'bilans' | 'otwarcie'

export function KartyPkModule({ active, setCtx, setCmds }: {
  active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void
}) {
  const [dni, setDni] = useState<DzienKart[] | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [wybor, setWybor] = useState<{ date: string; recipeId: string } | null>(null)
  const [karta, setKarta] = useState<KartaPk | null>(null)
  const [bladKarty, setBladKarty] = useState<string | null>(null)
  const [zakladka, setZakladka] = useState<ZakladkaKart>('karty')
  const [start, setStart] = useState<string | null | undefined>(undefined)
  const [doDruku, setDoDruku] = useState<KartaPk[] | null>(null)
  const [drukDnia, setDrukDnia] = useState<string | null>(null)
  const drukujDzien = async (d: DzienKart) => {
    setDrukDnia(d.date)
    try { setDoDruku(await Promise.all(d.cards.map(c => productionCardsApi.card(d.date, c.recipeId)))); odswiezDni() }
    catch (e) { setBlad(String((e as Error).message || e)) }
    finally { setDrukDnia(null) }
  }
  useEffect(() => { productionCardsApi.opening().then(s => setStart(s?.start ?? null)).catch(() => setStart(undefined)) }, [])

  const odswiezDni = useCallback(() => {
    const od = new Date(); od.setDate(od.getDate() - 90)
    productionCardsApi.days(isoDzien(od), isoDzien(new Date()))
      .then(d => { setDni(d); setBlad(null) })
      .catch(e => setBlad(String((e as Error).message || e)))
  }, [])
  useEffect(() => { odswiezDni() }, [odswiezDni])

  const wczytajKarte = useCallback((w: { date: string; recipeId: string }) => {
    setBladKarty(null)
    productionCardsApi.card(w.date, w.recipeId).then(setKarta).catch(e => setBladKarty(String((e as Error).message || e)))
  }, [])
  useEffect(() => { if (wybor) { setKarta(null); wczytajKarte(wybor) } }, [wybor, wczytajKarte])

  // Na żywo: nowe wyroby z hali odświeżają listę dni i — dopóki szkic nie ma zmian — otwartą kartę.
  useNaZywo(['wyrob'], () => { odswiezDni(); if (wybor && karta?.status === 'zatwierdzona') wczytajKarte(wybor) }, { aktywny: active })

  const wszystkie = useMemo(() => (dni ?? []).flatMap(d => d.cards.map(c => ({ ...c, date: d.date }))), [dni])
  // Dni sprzed startu ewidencji są już na papierze — nie wiszą jako „do zatwierdzenia”.
  const doZatwierdzenia = wszystkie.filter(c => c.status !== 'zatwierdzona' && (!start || c.date >= start)).length
  const zatwierdzone = wszystkie.filter(c => c.status === 'zatwierdzona').length
  useEffect(() => {
    if (active) setCtx(<span>Karty produkcji · do zatwierdzenia <b>{doZatwierdzenia}</b> · zatwierdzone <b>{zatwierdzone}</b></span>)
  }, [active, doZatwierdzenia, zatwierdzone, setCtx])
  useEffect(() => { if (active && (!karta || zakladka !== 'karty')) setCmds([]) }, [active, karta, zakladka, setCmds])

  const otworzPoNumerze = (cardNo: string) => {
    const c = wszystkie.find(x => x.cardNo === cardNo)
    if (c) { setZakladka('karty'); setWybor({ date: c.date, recipeId: c.recipeId }) }
  }
  const otworzPoId = (cardId: string) => {
    const c = wszystkie.find(x => x.cardId === cardId)
    if (c) { setZakladka('karty'); setWybor({ date: c.date, recipeId: c.recipeId }) }
  }

  const naZmianie = (k: KartaPk) => { setKarta(k); odswiezDni() }

  return (
    <div className="work kp-modul">
      <div className="toolbar" role="toolbar" aria-label="Widoki kart produkcji">
        <div className="seg" role="group" aria-label="Widok">
          <button type="button" aria-pressed={zakladka === 'karty'} onClick={() => setZakladka('karty')}>Karty<span className="count">{doZatwierdzenia}</span></button>
          <button type="button" aria-pressed={zakladka === 'bilans'} onClick={() => setZakladka('bilans')}>Bilans dostaw DF</button>
          <button type="button" aria-pressed={zakladka === 'otwarcie'} onClick={() => setZakladka('otwarcie')}>Stan otwarcia</button>
        </div>
      </div>
      {start === null && zakladka === 'karty' && <div className="note info kp-pasek" role="status"><FlagIcon level="info" size={15} />
        <div>Ewidencja dostaw nie jest uruchomiona — przyprawy i opakowania wpisujesz ręcznie. <button type="button" className="btn sm" onClick={() => setZakladka('otwarcie')}>Ustaw stan otwarcia</button></div></div>}
      {zakladka === 'bilans' && <div className="kp-pad"><BilansDostaw onOtworz={otworzPoId} /></div>}
      {zakladka === 'otwarcie' && <div className="kp-pad"><StanOtwarcia onZapisano={s => { setStart(s.start); if (wybor) wczytajKarte(wybor) }} /></div>}
      {zakladka === 'karty' && (
        <div className="kp-uklad">
          <nav className="kp-dni" aria-label="Dni produkcji">
            {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad} <button type="button" className="btn sm" onClick={odswiezDni}>Spróbuj ponownie</button></div></div>}
            {!dni && !blad && <SzkieletBloku linie={8} opis="Wczytuję dni produkcji…" />}
            {dni && dni.length === 0 && <Pusto ikona={<ClipboardCheck size={20} />} tytul="Brak produkcji w ostatnich 90 dniach">Karty powstają z wyrobów gotowych wpisanych w systemie.</Pusto>}
            {(dni ?? []).map(d => (
              <section key={d.date} className="kp-dzien">
                <h3><span>{dzienSlowem(d.date)}</span><span className="kp-dzien-r"><span className="faint">{d.cards.length === 1 ? '1 karta' : `${d.cards.length} karty`}</span>
                  <button type="button" className="btn ghost icon sm" disabled={drukDnia === d.date} onClick={() => { void drukujDzien(d) }}
                    aria-label={`Drukuj wszystkie karty dnia ${d.date.slice(8, 10)}.${d.date.slice(5, 7)}.${d.date.slice(0, 4)}`} data-tip="Drukuj wszystkie karty dnia"><Printer size={14} /></button></span></h3>
                {d.cards.map(c => <WierszKarty key={c.recipeId} c={c} wybrana={wybor?.date === d.date && wybor.recipeId === c.recipeId}
                  onClick={() => setWybor({ date: d.date, recipeId: c.recipeId })} />)}
              </section>
            ))}
          </nav>
          <main className="kp-prawa">
            {!wybor && <Pusto ikona={<ClipboardCheck size={20} />} tytul="Wybierz kartę z listy">Karta realizacji produkcji (oPRP 2.5.1) — jedna receptura z jednego dnia. Program podpowiada dostawy przypraw i opakowań wg FIFO; zatwierdzasz jednym kliknięciem.</Pusto>}
            {wybor && bladKarty && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{bladKarty} <button type="button" className="btn sm" onClick={() => wczytajKarte(wybor)}>Spróbuj ponownie</button></div></div>}
            {wybor && !karta && !bladKarty && <SzkieletBloku linie={10} opis="Liczę kartę…" />}
            {karta && <KartaPkEdytor karta={karta} active={active} setCmds={setCmds} onZmiana={naZmianie} onOtworzKarte={otworzPoNumerze} onDrukuj={k => setDoDruku([k])} />}
          </main>
        </div>
      )}
      {doDruku && doDruku.length > 0 && <WydrukKartDialog karty={doDruku} onClose={() => setDoDruku(null)} />}
    </div>
  )
}

function WierszKarty({ c, wybrana, onClick }: { c: KartaNaLiscie; wybrana: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`kp-wiersz${wybrana ? ' on' : ''}`} aria-current={wybrana || undefined} onClick={onClick}>
      <span className="kp-w1">
        <b className="tnum">{c.cardNo ?? 'Nowa karta'}</b>
        {c.status === 'zatwierdzona' ? <span className="tag ok"><Lock size={11} />Zatwierdzona</span>
          : c.status === 'nowa' ? <span className="tag">Nowa</span> : <span className="tag warn">Szkic</span>}
      </span>
      <span className="kp-w2"><span className="ell">{c.recipeName}</span><span className="faint tnum">{fmtIle(c.szt)} szt · {fmtKg(c.kg, 0)} kg</span></span>
    </button>
  )
}
