import React, { useState } from 'react'
import { ArrowDown, ArrowUp, Minus, Plus, Trash2 } from 'lucide-react'
import { useAuth } from '@/features/auth/AuthContext'
import { Dialog } from '../shell/context'
import { ile } from '../data/tekst'
import { ETYKIETA_STATUSU, dataPl, dzisIso, fmt2, inneMieso, inneMiesoWiersza, kgPartii, kgWiersza, nietykalny, nowyKlucz, opisWsadow, przelaczPartie, przesun, stanPartii, sumaPartii, toZs, wypelniony, zOgonem, type Wiersz } from '../modules/plan-masowania/model'
import { usePlanMasowania } from '../modules/plan-masowania/usePlanMasowania'
import { useStraz } from './Kontekst'
import { fmt } from './liczby'
import { PasekDnia } from './Plan'

/** Plan masowania z telefonu: ta sama pula mięsa, partie i zapis co w biurze, jedna pozycja na raz. */
export function Masowanie({ dzien }: { dzien: string }) {
  const { user } = useAuth()
  const [sel, setSel] = useState<string | null>(null), [dodaje, setDodaje] = useState(false)
  const m = usePlanMasowania({ active: true, start: dzien, zablokuj: !!sel || dodaje, naBlad: pole => setSel(pole.replace(/^pm-(rec|kg)-/, '')) })
  useStraz(m.zmieniony)
  const stale = m.tylkoPodglad || user?.role === 'podglad'
  const w = m.wiersze.find(x => x.klucz === sel)
  const szkic = m.szkice.filter(z => !m.zeSzkicu.current.includes(z.id))
  const brakuje = m.potrzeby.filter(p => p.brakKg > 0)
  const nowa = (recipeId: string) => { const klucz = nowyKlucz(); m.setWiersze(s => zOgonem([...s.filter(wypelniony), { klucz, recipeId, kg: '', uwagi: '', status: 'new', lots: [] }])); setDodaje(false); setSel(klucz) }
  return <><PasekDnia ekran="masowanie" dzien={dzien} />
    {m.bladPlanu ? <div className="pusto zle">Nie udało się pobrać planu. {m.bladPlanu}<button type="button" className="btn" onClick={() => void m.wczytaj(dzien)}>Spróbuj ponownie</button></div>
      : m.wczytano !== dzien ? <p className="pusto">Wczytuję plan…</p> : <>
        {!stale && szkic.length > 0 && <section className="t-p" aria-label="Szkic z planowania"><h2>Szkic z planowania</h2>
          {szkic.map(z => <div key={z.id} className="t-w"><span><b>{z.recipeName}</b><small>{inneMieso(z) || `wsady ${opisWsadow(z.meatKg)}`}</small></span><span className="r"><b>{fmt(z.meatKg)} kg</b></span></div>)}
          <div className="t-akcje dwie"><button type="button" className="btn" onClick={() => void m.odrzucSzkic()}>Odrzuć</button><button type="button" className="btn primary" onClick={m.przeniesSzkic}>Przenieś do planu</button></div></section>}
        <section className="t-p" aria-label="Pozycje planu"><h2>Pozycje<b>{fmt(m.b.miesoKg)} kg</b></h2>
          {!m.pelne.length ? <p className="t-czeka">Plan na ten dzień jest pusty</p> : m.pelne.map((x, i) => <Pozycja key={x.klucz} x={x} nr={i + 1} nazwa={m.nazwa(x)} blad={m.pokazBledy ? Object.values(m.bl[x.klucz] ?? {})[0] : undefined}
            onClick={stale || nietykalny(x) ? undefined : () => setSel(x.klucz)} />)}
          {!stale && <div className="t-akcje"><button type="button" className="btn" onClick={() => setDodaje(true)}><Plus size={18} aria-hidden="true" />Dodaj pozycję</button></div>}</section>
        {!stale && <section className="t-p" aria-label="Mięso i przyprawy"><h2>Mięso i przyprawy</h2>
          <dl className="t-dane"><div><dt>Wolne mięso z/s</dt><dd>{fmt(m.b.pulaZs)} kg</dd></div><div><dt>Zostanie po planie</dt><dd className={m.b.zostanieZs < -0.5 ? 'zle' : ''}>{fmt(m.b.zostanieZs)} kg</dd></div>
            {m.b.bezPartiiKg > 0.5 && <div><dt>Bez przypisanej partii</dt><dd><em>{fmt(m.b.bezPartiiKg)} kg</em></dd></div>}
            {m.brakiPrzypraw.map(p => <div key={p.ingredientId}><dt>{p.nazwa}</dt><dd className="zle">brakuje {fmt2(p.brak)} {p.jedn}</dd></div>)}
            {!m.brakiPrzypraw.length && m.pelne.length > 0 && m.stany && <div><dt>Przyprawy</dt><dd className="dobrze">wystarczy</dd></div>}</dl></section>}
        {!stale && <div className="t-dolna">{m.bladZapisu && <p className="zle" role="alert">Plan nie został zapisany. {m.bladZapisu}</p>}
          <button type="button" className="t-glowny" disabled={!m.zmieniony || m.zapisuje} onClick={() => void m.zapisz()}>{m.zapisuje ? 'Zapisuję…' : m.zmieniony ? 'Zapisz plan masowania' : 'Plan zapisany'}</button></div>}</>}

    {dodaje && <Dialog title="Dodaj pozycję" onClose={() => setDodaje(false)}>
      {brakuje.length > 0 && <div className="t-lista"><h3>Potrzebne pod zamówienia</h3>{brakuje.map(p => <button key={`${p.recipeId}|${p.materialTypeId ?? ''}`} type="button" className="t-w" onClick={() => { m.zPotrzeby(p); setDodaje(false) }}>
        <span><b>{p.recipeName}</b><small>{inneMieso(p) && `${inneMieso(p)}, `}brakuje {fmt(p.brakKg)} kg{p.nearestDelivery ? `, wyjazd ${dataPl(p.nearestDelivery).slice(0, 5)}` : ''}</small></span><span className="r"><b>{fmt(p.proponowaneMiesoKg)} kg</b><small>mięsa</small></span></button>)}</div>}
      <label className="fld">Inna receptura<select className="field" value="" onChange={e => nowa(e.target.value)}><option value="" disabled>wybierz</option>
        {[...m.receptury.values()].sort((a, b) => a.name.localeCompare(b.name, 'pl')).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label></Dialog>}

    {w && <Dialog title={m.nazwa(w) || 'Pozycja planu'} onClose={() => setSel(null)} footer={<button className="btn primary" onClick={() => setSel(null)}>Gotowe</button>}>
      <label className="fld">Receptura<select className="field" value={w.recipeId} onChange={e => m.ustaw(w.klucz, { recipeId: e.target.value })}><option value="" disabled>wybierz</option>
        {[...m.receptury.values()].sort((a, b) => a.name.localeCompare(b.name, 'pl')).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
      <div className="fld"><label htmlFor="t-kg">Mięso, kg</label><div className="t-licznik">
        <button type="button" className="btn" aria-label="Mniej o 200 kg" disabled={kgWiersza(w) <= 200} onClick={() => m.ustaw(w.klucz, { kg: String(Math.max(200, kgWiersza(w) - 200)) })}><Minus size={18} /></button>
        <input id="t-kg" className="field num" inputMode="decimal" value={w.kg} onChange={e => m.ustaw(w.klucz, { kg: e.target.value.replace(/[^\d.,]/g, '') })} />
        <button type="button" className="btn" aria-label="Więcej o 200 kg" onClick={() => m.ustaw(w.klucz, { kg: String(kgWiersza(w) + 200) })}><Plus size={18} /></button></div>
        {kgWiersza(w) > 0 && <small>wsady {opisWsadow(kgWiersza(w))}</small>}</div>
      <div className="t-dwa"><button type="button" className="btn" disabled={m.pelne[0]?.klucz === w.klucz} onClick={() => m.setWiersze(s => przesun(s, w.klucz, -1))}><ArrowUp size={18} aria-hidden="true" />Wcześniej</button>
        <button type="button" className="btn" disabled={m.pelne[m.pelne.length - 1]?.klucz === w.klucz} onClick={() => m.setWiersze(s => przesun(s, w.klucz, 1))}><ArrowDown size={18} aria-hidden="true" />Później</button></div>
      <div className="t-lista"><h3>Partie mięsa<span>{fmt(sumaPartii(w))} z {fmt(kgWiersza(w))} kg</span></h3>
        {m.partie.filter(p => p.kgAvailable > 0 || w.lots.some(l => l.meatLotId === p.id)).map(p => {
          const lot = w.lots.find(l => l.meatLotId === p.id), wolne = m.wolne.get(p.id) ?? p.kgAvailable
          return <label key={p.id} className="t-w"><input type="checkbox" className="cbx" checked={!!lot} disabled={!lot && wolne <= 0.001} onChange={e => m.ustaw(w.klucz, { lots: przelaczPartie(w, p, wolne, e.target.checked) })} />
            <span><b>{p.lotNo}</b><small>{toZs(p) ? 'mięso z/s' : p.materialName}{p.expiryDate && <>, {p.expiryDate.slice(0, 10) < dzisIso() ? <span className="zle">po terminie {dataPl(p.expiryDate).slice(0, 5)}</span> : `termin ${dataPl(p.expiryDate).slice(0, 5)}`}</>}</small></span>
            <span className="r">{lot && <b>{fmt(kgPartii(lot))} kg</b>}<small>wolne {fmt(Math.max(0, wolne))}</small></span></label> })}
        {!m.partie.length && <p className="t-czeka">Brak wolnego mięsa. Partie można dobrać później.</p>}</div>
      <button type="button" className="btn" disabled={!(kgWiersza(w) > 0) || !m.partie.length} onClick={() => m.fefo(w.klucz)}>Dobierz od najkrótszego terminu</button>
      <label className="fld">Uwaga dla operatora<input className="field" maxLength={300} value={w.uwagi} onChange={e => m.ustaw(w.klucz, { uwagi: e.target.value })} /></label>
      <button type="button" className="btn ghost usun" onClick={() => { m.usun(w.klucz); setSel(null) }}><Trash2 size={18} aria-hidden="true" />Usuń z planu</button></Dialog>}
  </>
}

function Pozycja({ x, nr, nazwa, blad, onClick }: { x: Wiersz; nr: number; nazwa: string; blad?: string; onClick?: () => void }) {
  const kg = kgWiersza(x), lots = x.lots.filter(l => kgPartii(l) > 0), sp = stanPartii(x)
  const srodek = <><i className="t-nr">{nr}</i><span><b>{nazwa || 'Bez receptury'}</b><small>{inneMiesoWiersza(x) || (kg > 0 && `wsady ${opisWsadow(kg)}`)}</small>
    <small>{lots.length ? `${ile(lots.length, 'partia', 'partie', 'partii')} ${lots.map(l => l.lotNo ?? '?').join(', ')}` : <em>bez partii mięsa</em>}{lots.length > 0 && sp === 'czesc' && <>, <em>brakuje {fmt(kg - sumaPartii(x))} kg</em></>}</small>
    {blad && <small className="zle">{blad}</small>}</span>
    <span className="r"><b>{fmt(kg)} kg</b><small className={x.status === 'done' ? 'dobrze' : ''}>{x.status === 'in_progress' ? `${fmt(x.kgDone ?? 0)} zrobione` : ETYKIETA_STATUSU[x.status].toLowerCase()}</small></span></>
  return onClick ? <button type="button" className="t-w" onClick={onClick}>{srodek}</button> : <div className="t-w">{srodek}</div>
}
