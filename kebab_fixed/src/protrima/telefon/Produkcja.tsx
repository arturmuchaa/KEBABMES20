import React, { useMemo, useState } from 'react'
import { Plus, Search, Trash2 } from 'lucide-react'
import { useAuth } from '@/features/auth/AuthContext'
import { Dialog } from '../shell/context'
import { ile } from '../data/tekst'
import { dataPl } from '../modules/plan-masowania/model'
import { grupujZamowienia, kolejnoscPalet, lezyGodzin, stanPlanu, sztukZPalety, ETYKIETA_STANU, type Paleta, type Pozycja } from '../modules/plan-produkcji/model'
import { usePlanProdukcji } from '../modules/plan-produkcji/usePlanProdukcji'
import { useStraz } from './Kontekst'
import { fmt } from './liczby'
import { PasekDnia } from './Plan'

const liczba = (s: string) => { const v = parseFloat(s.replace(',', '.')); return Number.isFinite(v) ? v : 0 }

/** Plan produkcji z telefonu: układasz dzień z palet w chłodni i wysyłasz na halę; etykiety drukuje się na miejscu. */
export function Produkcja({ dzien }: { dzien: string }) {
  const { user } = useAuth()
  const [sel, setSel] = useState<string | null>(null), [dodaje, setDodaje] = useState(false), [pyta, setPyta] = useState(false)
  const p = usePlanProdukcji({ start: dzien, pokazZamowienia: dodaje })
  useStraz(p.zmieniony)
  const stale = p.tylkoPodglad || user?.role === 'podglad'
  const x = p.pozycje.find(y => y.klucz === sel)
  const bezPalet = p.pozycje.filter(y => !y.palety.length && !y.zamrozona && y.recipeId)
  const saPalety = (y: Pozycja) => p.palety.some(q => q.status === 'in_cold' && q.recipeId === y.recipeId)
  const moznaDobrac = bezPalet.some(saPalety)
  const bledny = p.pokazBledy ? p.pierwszyBlad : undefined
  const stan = p.plan ? stanPlanu(p.plan) : null, s = p.plan?.summary
  return <><PasekDnia ekran="produkcja" dzien={dzien} />
    {p.blad ? <div className="pusto zle">Nie udało się pobrać planu. {p.blad}<button type="button" className="btn" onClick={() => void p.wczytaj(dzien)}>Spróbuj ponownie</button></div>
      : !p.wczytano ? <p className="pusto">Wczytuję plan…</p> : <>
        {p.plan && <section className="t-p" aria-label="Stan planu"><h2>{p.plan.planNo}<small>{ETYKIETA_STANU[stan!]}</small></h2>
          <dl className="t-dane">{p.plan.status === 'draft' ? <div><dt>Hala jeszcze go nie widzi</dt><dd /></div>
            : <><div><dt>Etykiety wydrukowane</dt><dd>{s ? `${s.labelsPrinted} z ${s.units}` : '—'}</dd></div><div><dt>Palety wywiezione na halę</dt><dd>{s ? `${s.palletsTaken} z ${s.pallets}` : '—'}</dd></div></>}</dl></section>}
        <section className="t-p" aria-label="Pozycje planu"><h2>Pozycje<b>{fmt(p.razem.szt)} szt., {fmt(p.razem.kg)} kg</b></h2>
          {!p.pozycje.length ? <p className="t-czeka">Na ten dzień nie ma jeszcze planu. Dodaj pozycje z zamówień albo ułóż szkic w Planie.</p> : p.pozycje.map((y, i) => {
            const pal = y.palety.map(id => p.mapaPalet.get(id)).filter((q): q is Paleta => !!q), e = p.bledy.get(y.klucz) ?? []
            const pilne = !!y.id && !!p.liniePlanu.get(y.id)?.priorytet
            const tresc = <><i className="t-nr">{i + 1}</i><span><b>{y.klient || 'Bez klienta'}</b>{pilne && <small className="zle">pilne</small>}
              <small className="t-wyrob">{[p.nazwaRodz(y.productTypeId), p.nazwaRec(y.recipeId)].filter(Boolean).join(' ') || 'Wybierz wyrób'}</small>
              <small>{p.tuleje.find(t => t.id === y.packagingId)?.name ?? 'bez tulei'}</small>
              <small>{pal.length ? `palety ${pal.map(q => q.palletNo).join(', ')}` : y.zamrozona ? '' : saPalety(y) ? <em>wybierz palety</em> : <em>nie ma jeszcze palet w chłodni</em>}</small>
              {pal.length > 0 && e[0] && <small className="zle">{e[0]}</small>}</span>
              <span className="r"><b>{y.qty} szt.</b><small className="t-wyrob">po {fmt(y.kgPerUnit)} kg</small></span></>
            return stale || y.zamrozona ? <div key={y.klucz} className="t-w">{tresc}</div> : <button key={y.klucz} type="button" className="t-w" onClick={() => setSel(y.klucz)}>{tresc}</button> })}
          {!stale && <div className="t-akcje">{moznaDobrac && <button type="button" className="btn" onClick={p.podpowiedzWszystkie}>Dobierz palety do wszystkich</button>}
            <button type="button" className="btn" onClick={() => setDodaje(true)}><Plus size={18} aria-hidden="true" />Dodaj z zamówień</button></div>}</section>
        {!stale && (p.zmieniony || p.plan) && <div className="t-dolna">
          {(p.bladZapisu || bledny) && <p className="zle" role="alert">{p.bladZapisu ?? `Pozycja ${p.pozycje.indexOf(bledny!) + 1}: ${(p.bledy.get(bledny!.klucz) ?? [])[0]}`}</p>}
          {p.zmieniony ? <button type="button" className="t-glowny" disabled={p.zapisuje} onClick={() => void p.zapisz()}>{p.zapisuje ? 'Zapisuję…' : 'Zapisz plan produkcji'}</button>
            : p.plan?.status === 'draft' ? <>{bezPalet.length > 0 && <p>{ile(bezPalet.length, 'pozycja nie ma', 'pozycje nie mają', 'pozycji nie ma')} jeszcze palet.</p>}
              <button type="button" className="t-glowny" disabled={p.wysyla || bezPalet.length > 0} onClick={() => setPyta(true)}>{p.wysyla ? 'Wysyłam…' : 'Wyślij na produkcję'}</button></>
              : <button type="button" className="t-glowny" disabled>Plan wysłany na produkcję</button>}</div>}</>}

    {pyta && <Dialog title="Wysłać plan na produkcję?" onClose={() => setPyta(false)} footer={<><button className="btn" onClick={() => setPyta(false)}>Wróć</button>
      <button className="btn primary" disabled={p.wysyla} onClick={async () => { await p.wyslij(); setPyta(false) }}>{p.wysyla ? 'Wysyłam…' : 'Wyślij'}</button></>}>
      <p>{ile(p.pozycje.length, 'pozycja', 'pozycje', 'pozycji')}, {fmt(p.razem.szt)} szt., {fmt(p.razem.kg)} kg na {dataPl(dzien)}.</p>
      <p className="muted">Hala zobaczy plan, mięso zostanie zarezerwowane, a etykiety będą gotowe do druku.</p></Dialog>}
    {dodaje && <ZZamowien p={p} onClose={() => setDodaje(false)} />}
    {x && <Edycja x={x} p={p} onClose={() => setSel(null)} />}
  </>
}

type P = ReturnType<typeof usePlanProdukcji>

function ZZamowien({ p, onClose }: { p: P; onClose: () => void }) {
  const [q, setQ] = useState('')
  const grupy = grupujZamowienia(p.doWciagniecia, q, p.nazwaRec)
  return <Dialog title="Dodaj z zamówień" onClose={onClose} footer={<button className="btn primary" onClick={onClose}>Gotowe</button>}>
    <label className="t-lupa"><Search size={18} aria-hidden="true" /><input className="field" type="search" placeholder="Klient, numer, receptura" aria-label="Szukaj w zamówieniach" value={q} onChange={e => setQ(e.target.value)} /></label>
    {!grupy.length && <p className="t-czeka">{q ? 'Nic nie pasuje' : 'Potwierdzone zamówienia są już w planie albo zrobione'}</p>}
    {grupy.flatMap(k => k.zamowienia.map(z => <div key={z.orderId} className="t-lista"><h3>{k.clientName}<span>{z.orderNo}</span></h3>
      {z.linie.map(l => <button key={l.lineId} type="button" className="t-w" aria-label={`Dodaj ${k.clientName}, ${l.qtyRemaining} szt. ${p.nazwaRec(l.recipeId)}`} onClick={() => p.zZamowienia(l)}>
        <span><b>{[p.nazwaRodz(l.productTypeId), p.nazwaRec(l.recipeId)].filter(Boolean).join(' ')}</b><small>{l.qtyRemaining} szt. po {fmt(l.kgPerUnit)} kg{l.qtyOrdered > l.qtyRemaining ? ` (z ${l.qtyOrdered})` : ''}</small></span><Plus size={20} aria-hidden="true" /></button>)}
      {z.linie.length > 1 && <button type="button" className="btn" onClick={() => p.zZamowienia(...z.linie)}>Dodaj całe zamówienie</button>}</div>))}</Dialog>
}

function Edycja({ x, p, onClose }: { x: Pozycja; p: P; onClose: () => void }) {
  const teraz = useMemo(() => new Date(), [])
  const palety = p.palety.filter(q => x.palety.includes(q.id) || (q.status === 'in_cold' && q.recipeId === x.recipeId)).sort(kolejnoscPalet)
  const sklad = p.sklad(x), e = p.bledy.get(x.klucz) ?? []
  const pilne = !!x.id && !!p.liniePlanu.get(x.id)?.priorytet
  const wybor = (etyk: string, v: string, lista: Array<{ id: string; name: string }>, zmien: (v: string) => void, pusto = 'wybierz') => <label className="fld">{etyk}
    <select className="field" value={v} onChange={ev => zmien(ev.target.value)}><option value="">{pusto}</option>{[...lista].sort((a, b) => a.name.localeCompare(b.name, 'pl')).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
  return <Dialog title={x.klient || 'Pozycja planu'} onClose={onClose} footer={<button className="btn primary" onClick={onClose}>Gotowe</button>}>
    <div className="t-dwa"><label className="fld">Sztuk<input className="field num" inputMode="numeric" value={x.qty || ''} onFocus={ev => ev.target.select()} onChange={ev => p.ustaw(x.klucz, { qty: Math.max(0, Math.floor(liczba(ev.target.value))) })} /></label>
      <label className="fld">Waga sztuki, kg<WagaSztuki v={x.kgPerUnit} onChange={v => p.ustaw(x.klucz, { kgPerUnit: v })} /></label></div>
    {wybor('Rodzaj', x.productTypeId, p.rodzaje, v => p.ustaw(x.klucz, { productTypeId: v }))}
    {wybor('Receptura', x.recipeId, p.receptury, v => p.ustaw(x.klucz, { recipeId: v, palety: x.zKoncowek ? x.palety : [] }))}
    {wybor('Tuleja', x.packagingId ?? '', p.tuleje, v => p.ustaw(x.klucz, { packagingId: v || undefined }), 'bez tulei')}
    <div className="t-lista"><h3>Palety w chłodni{e[0] && x.palety.length > 0 ? <span className="zle">{e[0]}</span> : null}</h3>
      {sklad.length > 0 && <p className="muted">Mix: {sklad.map(s => `${s.nazwa} ${s.pct}%`).join(', ')}</p>}
      {!palety.length && <p className="t-czeka">Nie ma jeszcze palet tej receptury. Pojawią się po masowaniu.</p>}
      {palety.map(q => <label key={q.id} className="t-w"><input type="checkbox" className="cbx" checked={x.palety.includes(q.id)} onChange={ev => p.ustaw(x.klucz, { palety: ev.target.checked ? [...x.palety, q.id] : x.palety.filter(id => id !== q.id) })} />
        <span><b>Paleta {q.palletNo}</b><small>{[`partia ${q.batchNo}`, sklad.length ? q.materialName : '', q.isRemainder ? 'końcówka' : '', `leży ${lezyGodzin(q, teraz)} h`].filter(Boolean).join(', ')}</small></span>
        <span className="r"><b>{fmt(q.kgWeighed)} kg</b>{x.kgPerUnit > 0 && !sklad.length && <small>{sztukZPalety(q.kgWeighed, x.kgPerUnit)} szt.</small>}</span></label>)}</div>
    {palety.length > 0 && !x.zKoncowek && <button type="button" className="btn" onClick={() => p.podpowiedz(x)}>Dobierz palety za mnie</button>}
    {x.id && <button type="button" className="btn" disabled={p.zmieniony} onClick={() => void p.ustawPilne(x.id!, !pilne)}>{pilne ? 'Zdejmij pilne' : 'Oznacz jako pilne'}</button>}
    <button type="button" className="btn ghost usun" onClick={() => { p.setPozycje(s => s.filter(y => y.klucz !== x.klucz)); onClose() }}><Trash2 size={18} aria-hidden="true" />Usuń z planu</button></Dialog>
}

/** Pole trzyma własny tekst, żeby dało się wpisać przecinek (12,5). */
function WagaSztuki({ v, onChange }: { v: number; onChange: (v: number) => void }) {
  const [t, setT] = useState(v ? String(v).replace('.', ',') : '')
  return <input className="field num" inputMode="decimal" value={t} onFocus={e => e.target.select()} onChange={e => { const n = e.target.value.replace(/[^\d.,]/g, ''); setT(n); onChange(liczba(n)) }} />
}
