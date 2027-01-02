import { useEffect, useMemo, useRef, useState } from 'react'
import { Bell, FileText, Plus, RotateCcw, Trash2, X } from 'lucide-react'
import { CommandBar, Dialog, oknoOtwarte, useApp, type Cmd } from '../../../shell/context'
import { useApi } from '@/hooks/useApi'
import { clientsApi, productTypesApi, recipesApi, vehiclesApi, wyjazdySztukApi, type FirmaKlienta, type WyjazdSztuk } from '@/lib/api'
import { filterRecipesFor } from '@/features/orders/order-form/types'
import { num } from '@/features/orders/order-entry/model'
import { kg } from '../../../data/model'
import { FlagIcon } from '../../../ui/Glyphs'
import { SzkieletBloku } from '../../../ui/Szkielet'
import { MiejsceRozladunku } from './MiejsceRozladunku'
import { Wybor } from '../../../ui/Wybor'
import { dzisIso, poDniach } from '../edytor/model'
import { InneTowary } from '../edytor/InneTowary'
import { bledyTowarow, braki, doApi, nowaLinia, nowyWyjazd, pelnaLinia, pozycjeApi, suma, zWyjazdu, type FormSztuk, type WierszSztuk } from './model'

type Kartoteka = Array<{ id: string; name: string; productTypeId?: string; productTypeName?: string; active?: boolean }>

/** Mały wyjazd ze stanu (właściciel 31.12.2026): kebab, nasze towary i towar klienta na jednej kartce. */
export function WyjazdEditor({ tabId, wyjazdId, active, setCmds, onDone }: {
  tabId: string; wyjazdId?: string; active: boolean; setCmds: (c: Cmd[]) => void; onDone: (id?: string) => void
}) {
  const app = useApp()
  const klienciRes = useApi(() => clientsApi.list())
  const rodzajeRes = useApi(() => productTypesApi.list())
  const recepturyRes = useApi(() => recipesApi.list())
  const autaRes = useApi(() => vehiclesApi.list())
  const zrodlo = useApi(() => (wyjazdId ? wyjazdySztukApi.jeden(wyjazdId) : Promise.resolve(null)), [wyjazdId])
  const [f, setF] = useState<FormSztuk>(() => nowyWyjazd(poDniach(dzisIso(), 1)))
  const [proba, setProba] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [zmienione, setZmienione] = useState(false)
  const [pytaj, setPytaj] = useState(false)
  const [stan, setStan] = useState<Record<string, { na_stanie: number; u_innych: number }>>({})
  const [ostatni, setOstatni] = useState<WyjazdSztuk | null>(null)
  const [firmy, setFirmy] = useState<FirmaKlienta[]>([])
  const zasiane = useRef(false), lock = useRef(false)
  useEffect(() => {
    if (zasiane.current || !zrodlo.data) return
    zasiane.current = true; setF(zWyjazdu(zrodlo.data))
  }, [zrodlo.data])

  const upd = (p: Partial<FormSztuk>) => { setF(x => ({ ...x, ...p })); setZmienione(true) }
  const linia = (i: number, p: Partial<WierszSztuk>) => upd({ linie: f.linie.map((l, j) => (j === i ? { ...l, ...p } : l)) })
  const fokus = (id: string) => requestAnimationFrame(() => { const el = document.getElementById(`${tabId}-${id}`) as HTMLInputElement | null; el?.focus(); el?.select?.() })
  const dodaj = () => { upd({ linie: [...f.linie, nowaLinia(f.linie[f.linie.length - 1])] }); fokus(`${f.linie[f.linie.length - 1]?.recipeId ? 'q' : 'p'}-${f.linie.length}`) }

  const klienci = useMemo(() => [...(klienciRes.data ?? [])].filter(k => k.active !== false)
    .sort((a, b) => (a.displayName || a.name).localeCompare(b.displayName || b.name, 'pl')), [klienciRes.data])
  const klient = klienci.find(k => k.id === f.clientId)
  const pula = klient ? klient.groupId || klient.id : ''
  const rodzaje = ((rodzajeRes.data ?? []) as Kartoteka).filter(r => r.active !== false).map(r => ({ id: r.id, label: r.name }))
  const receptury = ((recepturyRes.data ?? []) as Kartoteka).filter(r => r.active !== false)

  useEffect(() => {
    let zywe = true
    setOstatni(null)
    if (!wyjazdId && f.clientId) wyjazdySztukApi.ostatni(f.clientId).then(w => { if (zywe) setOstatni(w) }).catch(() => {})
    return () => { zywe = false }
  }, [f.clientId, wyjazdId])

  useEffect(() => {
    let zywe = true
    if (!f.clientId) { setFirmy([]); return }
    wyjazdySztukApi.firmy(f.clientId).then(x => { if (zywe) setFirmy(x) }).catch(() => {})
    return () => { zywe = false }
  }, [f.clientId])

  // Stan pod palcami biura: ile sztuk leży dla tego klienta, zanim magazyn dostanie wyjazd.
  const klucz = (l: WierszSztuk) => `${f.clientId}|${l.productTypeId}|${l.recipeId}|${num(l.kg)}`
  const pytania = f.clientId ? f.linie.filter(l => l.productTypeId && l.recipeId && num(l.kg) > 0) : []
  const kluczPytan = pytania.map(klucz).join(';')
  useEffect(() => {
    if (!kluczPytan) return
    let zywe = true
    const t = setTimeout(() => {
      wyjazdySztukApi.stan(f.clientId, pozycjeApi(pytania), wyjazdId ?? '')
        .then(r => { if (zywe) setStan(s => ({ ...s, ...Object.fromEntries(pytania.map((l, i) => [klucz(l), r[i]])) })) }).catch(() => {})
    }, 300)
    return () => { zywe = false; clearTimeout(t) }
  }, [kluczPytan]) // eslint-disable-line react-hooks/exhaustive-deps

  const wyslany = zrodlo.data?.status === 'wyslany'
  const zamkniety = !!zrodlo.data && zrodlo.data.status !== 'szkic' && !wyslany
  const gotowy = !!klienciRes.data && !!rodzajeRes.data && !!recepturyRes.data && (!wyjazdId || !!zrodlo.data)
  const bladDanych = klienciRes.error || rodzajeRes.error || recepturyRes.error || zrodlo.error
  const lista = braki(f), bt = proba ? bledyTowarow(f.nasze) : {}, bk = proba ? bledyTowarow(f.klienta) : {}

  const zapisz = async (wyslij: boolean) => {
    setProba(true)
    if (lock.current || lista.length || zamkniety) return
    lock.current = true; setBusy(true); setBlad(null)
    try {
      let w = await wyjazdySztukApi.zapisz(doApi(f), wyjazdId)
      if (wyslij && w.status === 'szkic') w = await wyjazdySztukApi.wyslij(w.id)
      const zmiana = wyslany && w.dzwonek !== zrodlo.data!.dzwonek
      app.toast({ kind: 'ok', title: w.status === 'szkic' ? 'Zapisano szkic' : zmiana ? 'Magazyn dostał zmianę' : wyslany ? 'Zapisano bez zmian' : 'Wysłano na magazyn',
        detail: w.status === 'szkic' ? 'Magazyn go jeszcze nie widzi.' : `${w.klient}, ${w.szt} szt.${zmiana ? ' HMI zadzwoni jeszcze raz.' : ''}` })
      onDone(w.id)
    } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać wyjazdu') } finally { lock.current = false; setBusy(false) }
  }
  const zamknij = () => (zmienione ? setPytaj(true) : onDone())
  const akcje = useRef({ zapisz, zamknij }); akcje.current = { zapisz, zamknij }
  const cmds = useMemo<Cmd[]>(() => [
    { id: 'send', group: 1, label: wyslany ? 'Zapisz zmiany' : 'Wyślij na magazyn', icon: <Bell size={17} />, kbd: 'Ctrl+Enter', primary: true, disabled: busy || !gotowy || zamkniety, tip: 'Magazyn dostanie dzwonek na HMI', run: () => void akcje.current.zapisz(true) },
    ...(wyslany ? [] : [{ id: 'draft', group: 1, label: 'Zapisz szkic', icon: <FileText size={17} />, kbd: 'Ctrl+S', disabled: busy || !gotowy || zamkniety, run: () => void akcje.current.zapisz(false) }]),
    ...(wyjazdId ? [] : [{ id: 'repeat', group: 2, label: 'Powtórz ostatni wyjazd', icon: <RotateCcw size={17} />, disabled: !ostatni, tip: f.clientId ? 'Ten klient nie miał jeszcze wyjazdu sztuk' : 'Najpierw wybierz klienta',
      run: () => { if (!ostatni) return; setF(x => ({ ...zWyjazdu(ostatni), clientId: x.clientId, data: x.data })); setZmienione(true) } }]),
    { id: 'close', group: 4, label: 'Zamknij', icon: <X size={17} />, run: () => akcje.current.zamknij() },
  ], [busy, gotowy, zamkniety, wyslany, ostatni, wyjazdId, f.clientId])
  useEffect(() => { setCmds(cmds) }, [cmds, setCmds])
  useEffect(() => {
    if (!active) return
    const k = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || oknoOtwarte()) return
      if (e.key === 'Enter') { e.preventDefault(); void akcje.current.zapisz(true) }
      if (e.key.toLowerCase() === 's') { e.preventDefault(); void akcje.current.zapisz(wyslany) }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [active, wyslany])

  const t = suma(f)
  return (
    <>
      <CommandBar title={wyjazdId ? 'Zmiana wyjazdu sztuk' : 'Nowy wyjazd sztuk'} showKbd cmds={cmds} count={t.n ? `${t.n} poz. · ${t.szt} szt. · ${kg(t.kg)}` : undefined} />
      <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}><div className="dock-pad">
        {bladDanych && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>Nie udało się pobrać danych: {bladDanych}</div></div>}
        {!gotowy && !bladDanych && <SzkieletBloku linie={6} opis="Pobieranie kartotek…" />}
        {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie zapisano wyjazdu:</b> {blad}</div></div>}
        {proba && lista.length > 0 && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Do zapisu brakuje:</b> {lista.join(', ')}.</div></div>}
        {zamkniety && <div className="note warn" role="alert"><FlagIcon level="warn" size={15} /><div>Ten wyjazd jest już załadowany, więc nie da się go zmienić.</div></div>}
        {wyslany && <div className="note info"><FlagIcon level="info" size={15} /><div>Magazyn ma już ten wyjazd. Po zapisaniu HMI zadzwoni jeszcze raz i pokaże, co się zmieniło.</div></div>}
        <div className="box ws-head">
          <div className="fld" style={{ flex: '1 1 260px' }}><label className="label" htmlFor={`${tabId}-client`}>Klient (firma na WM i HDI)</label>
            <Wybor id={`${tabId}-client`} label="Klient" items={klienci.map(k => ({ id: k.id, label: k.displayName || k.name, sub: k.city }))} value={f.clientId} placeholder="Wpisz nazwę klienta…" autoFocus={!wyjazdId}
              invalid={proba && !f.clientId} disabled={zamkniety} onChange={v => {
                const n = klienci.find(k => k.id === v)
                upd({ clientId: v, ...(n && (n.groupId || n.id) === pula ? {} : { klienta: [], rozladunek: '' }) })
              }} onDalej={() => fokus('p-0')} /></div>
          <div className="fld"><label className="label" htmlFor={`${tabId}-data`}>Wyjazd</label><input id={`${tabId}-data`} type="date" className="field" value={f.data} disabled={zamkniety} onChange={e => upd({ data: e.target.value })} /></div>
          <div className="fld" style={{ width: 150 }}><label className="label" htmlFor={`${tabId}-auto`}>Auto</label><input id={`${tabId}-auto`} className="field" list={`${tabId}-auta`} maxLength={20} value={f.plate} disabled={zamkniety} placeholder="nr rej." onChange={e => upd({ plate: e.target.value })} />
            <datalist id={`${tabId}-auta`}>{(autaRes.data ?? []).filter(a => a.active && a.plate).map(a => <option key={a.id} value={a.plate}>{a.name}</option>)}</datalist></div>
          <div className="fld"><span className="label">Faktura</span><div className="seg" role="group" aria-label="Kiedy faktura">
            {([['pozniej', 'Później, z kilku dostaw'], ['od_razu', 'Od razu']] as const).map(([v, l]) => <button key={v} type="button" aria-pressed={f.faktura === v} disabled={zamkniety} onClick={() => upd({ faktura: v })}>{l}</button>)}</div></div>
          <div className="fld" style={{ flex: '1 1 220px' }}><label className="label" htmlFor={`${tabId}-uwagi`}>Uwagi dla magazynu</label><input id={`${tabId}-uwagi`} className="field" maxLength={200} value={f.uwagi} disabled={zamkniety} onChange={e => upd({ uwagi: e.target.value })} /></div>
          {f.clientId && <MiejsceRozladunku firmy={firmy} clientId={f.clientId} value={f.rozladunek} disabled={zamkniety} onChange={rozladunek => upd({ rozladunek })} />}
        </div>

        <div className="sect-h"><h3>Kebab</h3><span className="sub">ze stanu, bez planowania produkcji</span><div className="tools"><button className="btn sm" disabled={zamkniety} onClick={dodaj}><Plus size={15} />Dodaj pozycję</button></div></div>
        <div className="box"><table className="tbl editor-tbl" aria-label="Kebab w wyjeździe">
          <thead><tr><th>Rodzaj</th><th>Receptura</th><th className="num" style={{ width: 128 }}>Ilość</th><th className="num" style={{ width: 120 }}>Sztuka</th><th className="num" style={{ width: 100 }}>Masa</th><th style={{ width: 210 }}>Na stanie</th><th style={{ width: 44 }} /></tr></thead>
          <tbody>{f.linie.map((l, i) => {
            const s = stan[klucz(l)], ile = Number(l.qty) || 0
            return <tr key={i} className="row editing">
              <td><Wybor id={`${tabId}-p-${i}`} label={`Rodzaj, pozycja ${i + 1}`} items={rodzaje} value={l.productTypeId} disabled={zamkniety} placeholder="Rodzaj…"
                onChange={v => linia(i, { productTypeId: v, recipeId: receptury.some(r => r.id === l.recipeId && (!r.productTypeId || r.productTypeId === v)) ? l.recipeId : '' })} onDalej={() => fokus(`r-${i}`)} /></td>
              <td><Wybor id={`${tabId}-r-${i}`} label={`Receptura, pozycja ${i + 1}`} value={l.recipeId} disabled={zamkniety} placeholder="Receptura…" pusto={l.productTypeId ? 'Brak receptur dla tego rodzaju' : 'Najpierw wybierz rodzaj'}
                items={filterRecipesFor(receptury, l as never).map(r => ({ id: r.id, label: r.name }))} onChange={v => linia(i, { recipeId: v })} onDalej={() => fokus(`q-${i}`)} /></td>
              <td className="num"><input id={`${tabId}-q-${i}`} className="field num w-num" inputMode="numeric" placeholder="0" value={l.qty} disabled={zamkniety} aria-label={`Ilość sztuk, pozycja ${i + 1}`}
                onChange={e => linia(i, { qty: e.target.value })} onKeyDown={e => { if (e.key === 'Enter' && !e.ctrlKey) { e.preventDefault(); fokus(`k-${i}`) } }} /> <span className="sub">szt.</span></td>
              <td className="num"><input id={`${tabId}-k-${i}`} className="field num w-num" inputMode="decimal" placeholder="0" value={l.kg} disabled={zamkniety} aria-label={`Waga sztuki, pozycja ${i + 1}`}
                onChange={e => linia(i, { kg: e.target.value })} onKeyDown={e => { if (e.key === 'Enter' && !e.ctrlKey && pelnaLinia(l)) { e.preventDefault(); if (i === f.linie.length - 1) dodaj(); else fokus(`q-${i + 1}`) } }} /> <span className="sub">kg</span></td>
              <td className="num">{pelnaLinia(l) ? kg(ile * num(l.kg)) : <span className="faint">—</span>}</td>
              <td style={{ whiteSpace: 'normal' }}>{!s ? '' : <>{ile > s.na_stanie ? <span className="tag warn">brakuje {ile - s.na_stanie} szt.</span> : `${s.na_stanie} szt.`}
                {s.u_innych > 0 && ile > s.na_stanie && <div className="sub">dla innych klientów leży {s.u_innych} szt.</div>}</>}</td>
              <td><button className="btn ghost icon sm" style={{ width: 28 }} disabled={zamkniety} aria-label={`Usuń pozycję ${i + 1}`} onClick={() => upd({ linie: f.linie.length > 1 ? f.linie.filter((_, j) => j !== i) : [nowaLinia()] })}><Trash2 size={15} /></button></td>
            </tr>
          })}</tbody></table></div>
        {gotowy && <InneTowary tabId={tabId} wiersze={f.nasze} errors={bt} disabled={zamkniety} onZmiana={nasze => upd({ nasze })} />}
        {gotowy && klient && <InneTowary key={pula} tabId={`${tabId}-kl`} klient={{ id: klient.id, pula }} wiersze={f.klienta} errors={bk} disabled={zamkniety} onZmiana={klienta => upd({ klienta })} />}
      </div></div>
      {pytaj && <Dialog title="Zamknąć bez zapisu?" onClose={() => setPytaj(false)}
        footer={<><button className="btn" onClick={() => setPytaj(false)} data-autofocus>Wróć do wyjazdu</button><button className="btn primary" style={{ background: 'var(--crit)', borderColor: 'var(--crit)' }} onClick={() => { setPytaj(false); onDone() }}>Zamknij bez zapisu</button></>}>
        <p>Niezapisane zmiany przepadną.</p></Dialog>}
    </>
  )
}
