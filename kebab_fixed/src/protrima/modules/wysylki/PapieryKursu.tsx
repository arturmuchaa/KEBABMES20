import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Truck, FileText, Check, X, RefreshCw, Download, Printer, ListPlus, Pencil, Ban, ChevronDown, ChevronRight } from 'lucide-react'
import { useApp, CommandBar, Dialog, type Cmd } from '../../shell/context'
import { kg, num } from '../../data/model'
import { FlagIcon } from '../../ui/Glyphs'
import { VatUeBadge } from '../kontrahenci/VatUeBadge'
import { otworzKontrahenta } from '../kontrahenci/KontrahenciModule'
import {
  NAZWA_PRZED, PUSTA_DECYZJA, bezCenyNaWz, opisCenNaWz, calosc, dzieliPozycje, grupyPozycji, stronaGrupy, kgWpisane, sztukiFaktury, doPola, kiloFaktur, papieryKursu, kgNaFakture, kgNaWz, kgSprzedazy, tylkoUsluga, papieryPozycji, zSaldem, zCmr, wyborSalda, saldoPozycji, uklad, wpiszKg, type Decyzja, type Kurs, type PozycjaKursu,
} from './kurs'
import type { TowarKursu } from './kurs'
import { doPolaCeny } from '../kontrahenci/Cennik'
import { Kolko, Praca } from '../../ui/Praca'
import { PapierChip, PracaPapierow, useZaznaczonePapiery } from './Papiery'
import { PodzialPozycji } from './PodzialPozycji'
import { SaldoNaWz, zakresSalda, type ZakresSalda } from './SaldoNaWz'
import { PodzialFaktur } from './PodzialFaktur'
import { FakturaOdbiorcy, zamykaPapiery, PdfPonownie, StanSubiektaChip, useFakturyKursu } from './FakturaSubiekt'
import { opisUkladu, usePapieryKursu, useRozklad } from './usePapieryKursu'
import { TowaryOdbiorcy } from './TowaryOdbiorcy'
import { CenyNaWz } from './CenyNaWz'
import { mozeZmienicPodzial, PoZmianiePodzialu, ZmienPodzialDialog } from './ZmienPodzial'
import { bezPrzewoznika, NumerAutaDialog, PytaniaWystawienia } from './PytaniaWystawienia'
import { CenyWzDialog } from '../dokumenty/Okna'
import { ponizejZakupu } from '../inne-towary/marza'
import { DopiszPozycjeDialog } from '../orders/wz/DopiszPozycjeDialog'

const dzisIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const godz = (iso: string | null) => {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/**
 * Papiery kursu — wszystko, co wyjechało jednym autem, w jednym miejscu
 * (port `ZaladunekDrukPage`). Magazynier skanuje załadunek, ale nie ma drukarki
 * ani uprawnień: biuro wystawia komplet (WM/WZ, HDI, CMR) dla odbiorców
 * czekających na wystawienie i drukuje papiery dla kierowcy.
 *
 * `kursId` = „przed:<zamówienie>” otwiera ten sam ekran przed załadunkiem
 * („Wystaw dokumenty przed załadunkiem”): kilogramy z zamówienia, bez WM i bez ruchu stanu.
 */
export function PapieryKursu({ kursId, active, setCmds, onDone }: { kursId: string; active: boolean; setCmds: (c: Cmd[]) => void; onDone: () => void }) {
  const app = useApp()
  const { przed, orderId, kurs, blad, bladWczytania, popraw, setPopraw, decyzje, setDecyzje, transport, setTransport, carriers, pytanie, setPytanie, busy, setBusy, vatUe, vatUeLad, ponowVatUe, vatUeDlaWz, wczytaj, faktury, zmiany, czekajace: czekajaceSerwer, wynik, wystaw, anuluj, wydrukowane, wybierzPrzewoznika } = usePapieryKursu(kursId, active)
  /** Strona i cena innych towarów zmienione w oknie — do następnego wczytania z serwera. */
  const [zmianyTowarow, setZmianyTowarow] = useState<Record<string, Partial<TowarKursu>>>({})
  useEffect(() => setZmianyTowarow({}), [kurs])
  const czekajace = useMemo(() => czekajaceSerwer.map(p => (p.towary?.length ? { ...p, towary: p.towary.map(t => ({ ...t, ...zmianyTowarow[t.id] })) } : p)), [czekajaceSerwer, zmianyTowarow])
  /** Inne towary, które pójdą na WZ bez ceny albo taniej, niż kupiliśmy. */
  const zleCeny = czekajace.flatMap(p => (p.towary ?? []).filter(t => (t.strona === 'wz' || uklad(p, decyzje[p.order_id] ?? PUSTA_DECYZJA) === 'wz') && (t.waluta && t.cena == null || ponizejZakupu(t.cena, t.zakup)))
    .map(t => ({ id: t.id, tekst: `${p.client_name}: ${t.nazwa} ${t.cena == null ? 'bez ceny' : `po ${doPolaCeny(t.cena)} ${t.waluta === 'EUR' ? '€' : 'zł'}, zakup ${doPolaCeny(Math.round(t.zakup! * 100) / 100)}`}` })))
  const bezCen = czekajace.flatMap(p => { const n = bezCenyNaWz(p, decyzje[p.order_id] ?? PUSTA_DECYZJA); return n.length ? [{ id: p.order_id, tekst: `${p.client_name}: ${n.join(', ')}` }] : [] })
  const [cenyWz, setCenyWz] = useState<{ id: string; numer: string } | null>(null)
  const bladRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (blad) bladRef.current?.scrollIntoView?.({ block: 'nearest' }) }, [blad])
  const [numerAuta, setNumerAuta] = useState(false)
  const [podzial, setPodzial] = useState<PozycjaKursu | null>(null)
  const [dopisz, setDopisz] = useState<string | null>(null)
  /** Saldo na WZ — jeden stan na klienta (kilka zamówień tego samego klienta w kursie). */
  const [saldoWz, setSaldoWz] = useState<Record<string, ZakresSalda>>({})
  /** Kilku klientów na aucie: każdy w jednej linijce, szczegóły tylko u jednego naraz (właściciel 22.12.2026). */
  const [otwarty, setOtwarty] = useState<string | null>(null)
  const plakietka = (p: PozycjaKursu) => (p.client_id && vatUe[p.client_id]
    ? <VatUeBadge wynik={vatUe[p.client_id]} ladowanie={!!vatUeLad[p.client_id]} onPonow={() => ponowVatUe(p.client_id!)} /> : null)

  const wszystkiePapiery = useMemo(() => papieryKursu(kurs, dzisIso(), 'wszystkie'), [kurs])

  // Do zaznaczania: każdy papier kursu (raz), także zestawienie należności odbiorcy z WZ.
  const doZaznaczenia = useMemo(() => papieryKursu(kurs, dzisIso(), 'zaznaczanie'), [kurs])
  const z = useZaznaczonePapiery(doZaznaczenia, przed ? `${kurs?.pozycje[0]?.order_no ?? ''} — dokumenty` : `Kurs ${kurs?.plate ?? ''} — papiery`)

  /** Kto czeka na wystawienie, ma swoją kartę wyżej; na liście są dokumenty, które już istnieją. */
  const wLiscie = (kurs?.pozycje ?? []).filter(p => papieryPozycji(p).length > 0 || !czekajace.some(c => c.order_id === p.order_id))
  const naFakture = czekajace.filter(p => uklad(p, decyzje[p.order_id] ?? PUSTA_DECYZJA) !== 'wz')
  const bezNumeru = naFakture.filter(p => !decyzje[p.order_id]?.fakturaNr.trim())
  const wielu = czekajace.length > 1
  const maWz = !!kurs?.pozycje.some(p => p.wz.length > 0)
  const mozePoprawic = przed && !!kurs && !kurs.przeszkoda && !popraw && !czekajace.length
  const cmds = useMemo<Cmd[]>(() => [
    ...(czekajace.length ? [{ id: 'issue', group: 1, label: 'Wystaw komplet dokumentów', icon: <FileText size={17} />, primary: true, disabled: !!busy || 'blad' in wynik, tip: 'blad' in wynik ? wynik.blad : undefined, run: () => setPytanie('wystaw') }] : []),
    ...(mozePoprawic ? [{ id: 'popraw', group: 1, label: 'Popraw i wystaw ponownie', icon: <Pencil size={17} />, disabled: !!busy, tip: 'te same numery, nowa treść', run: () => setPopraw(true) }] : []),
    { id: 'print-sel', group: 2, label: `Drukuj zaznaczone${z.zaznaczone.length ? ` (${z.zaznaczone.length})` : ''}`, icon: <Printer size={17} />, primary: !czekajace.length, disabled: !!busy || !!z.busy || !z.zaznaczone.length,
      tip: z.zaznaczone.length ? 'okno druku ze wszystkimi zaznaczonymi' : 'zaznacz ptaszkiem dokumenty w tabeli', run: () => void z.drukuj() },
    { id: 'save-sel', group: 2, label: `Zapisz zaznaczone PDF${z.zaznaczone.length ? ` (${z.zaznaczone.length})` : ''}`, icon: <Download size={17} />, disabled: !!busy || !!z.busy || !z.zaznaczone.length,
      tip: 'każdy dokument w osobnym pliku, od razu do folderu Pobrane', run: () => void z.zapisz() },
    { id: 'all', group: 2, menuOnly: true, label: 'Zapisz wszystkie PDF', tip: 'każdy dokument w osobnym pliku, od razu do folderu Pobrane', icon: <Download size={17} />, disabled: !!busy || !!z.busy || !wszystkiePapiery.length, run: () => void z.zapiszTe(wszystkiePapiery) },
    ...(przed ? [] : [{ id: 'printed', group: 2, label: kurs?.printed_at ? 'Oznaczony jako wydrukowany' : 'Wydrukowane — zdejmij z pulpitu', icon: <Check size={17} />, disabled: !!busy || !kurs || !!kurs.printed_at || czekajace.length > 0, tip: czekajace.length ? 'najpierw wystaw dokumenty' : undefined, run: () => void wydrukowane() }]),
    { id: 'reload', group: 3, menuOnly: przed, label: 'Odśwież', icon: <RefreshCw size={17} />, opt: true, disabled: !!busy, run: () => void wczytaj() },
    { id: 'close', group: 3, label: 'Zamknij', icon: <X size={17} />, run: onDone },
  ], [przed, mozePoprawic, czekajace.length, busy, wynik, wszystkiePapiery.length, kurs, wczytaj, onDone, z.zaznaczone.length, z.busy, z.drukuj, z.zapisz, z.zapiszTe]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (active) setCmds(cmds) }, [cmds, setCmds, active])


  return (
    <>
      <CommandBar title={przed ? NAZWA_PRZED : `Kurs ${kurs?.plate || ''}`} count={przed ? undefined : kurs ? `załadunek ${godz(kurs.finished_at)} · ${kurs.pozycje.length} ${kurs.pozycje.length === 1 ? 'odbiorca' : 'odbiorców'}${kurs.printed_at ? ' · wydrukowany' : ''}` : 'wczytywanie…'} cmds={cmds} />
      <div className="praca-okno"><div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
        <div className="dock-pad" style={{ maxWidth: 1180 }}>
          {blad && <div ref={bladRef} className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie udało się:</b> {blad}</div></div>}
          {bladWczytania && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Nie wczytano danych:</b> {bladWczytania} <button type="button" className="btn sm" onClick={() => void wczytaj()}><RefreshCw size={14} />Wczytaj ponownie</button></div></div>}
          {!kurs && !bladWczytania && <p className="muted praca-linia" role="status"><Kolko maly />{przed ? 'Wczytuję zamówienie…' : 'Wczytuję kurs…'}</p>}
          {przed && kurs && (kurs.przeszkoda
            ? <div className="note warn"><FlagIcon level="warn" size={15} /><div>{kurs.przeszkoda}{kurs.kurs_id && <div style={{ marginTop: 6 }}><button className="btn sm primary" onClick={() => app.openKurs(kurs.kurs_id!)}><Truck size={14} />Otwórz papiery kursu</button></div>}</div></div>
            : <div className="note info"><FlagIcon level="info" size={15} /><div>Auto nie jest jeszcze załadowane: dokumenty powstaną z zamówienia, a stan magazynu się nie zmieni. Magazyn skanuje normalnie, potem papiery kursu zachowają te same numery{faktury.lista.length > 0 ? ' i fakturę' : ''}.</div></div>)}

          {(kurs?.pozycje ?? []).filter(p => p.ujecia?.length).map(p => <UjeciaKursu key={p.order_id} p={p} />)}
          {czekajace.length > 0 && <>
            <div className="sect-h"><h3><Truck size={16} style={{ verticalAlign: -3 }} /> {przed ? 'Do wystawienia' : `Do wystawienia · ${czekajace.length}`}</h3>
              <span className="sub">{wielu ? 'zaznacz, czy towar idzie na fakturę, czy na WZ; „Podział” otwiera szczegóły klienta' : 'wpisz kilogramy na fakturę albo na WZ — drugie pole policzy się samo'}</span>
              {wielu && naFakture.length > 0 && <span className={`tag ${bezNumeru.length ? 'outline' : 'ok'}`}>numery faktur: {naFakture.length - bezNumeru.length} z {naFakture.length}</span>}
              <span style={{ marginLeft: 'auto' }}><StanSubiektaChip stan={faktury.stan} onZmiana={faktury.odswiez} /></span></div>
            <div className={wielu ? 'ko-lista' : undefined}>{czekajace.map(p => <KartaOdbiorcy key={p.order_id} p={p} przed={przed} kursId={kursId} faktury={faktury} vatUe={plakietka(p)} vatOk={!!p.client_id && vatUe[p.client_id]?.status === 'aktywny'}
              zwin={wielu ? { otwarty: otwarty === p.order_id, ustaw: t => setOtwarty(o => (t ? p.order_id : o === p.order_id ? null : o)) } : undefined}
              zmienTowar={(id, z) => setZmianyTowarow(m => ({ ...m, [id]: { ...m[id], ...z } }))}
              d={decyzje[p.order_id] ?? PUSTA_DECYZJA} zmien={d => setDecyzje(s => ({ ...s, [p.order_id]: d }))} />)}</div>
            <div className="box ov-card">
              <h4>Przewoźnik i auto{przed ? '' : ' — wspólne dla kursu'}</h4>
              <div className="kurs-tr">
                <label className="fld"><span className="label">Przewoźnik (pole 16)</span>
                  <select className="field" value={transport.carrier_id} onChange={e => wybierzPrzewoznika(e.target.value)} aria-label="Przewoźnik">
                    <option value="">— bez przewoźnika —</option>
                    {(carriers ?? []).map(c => <option key={c.id} value={c.id}>{c.name}{c.city ? `, ${c.city}` : ''}</option>)}
                  </select></label>
                <label className="fld"><span className="label">Nr rejestracyjny</span><input className="field" value={transport.plate} onChange={e => setTransport(t => ({ ...t, plate: e.target.value }))} aria-label="Numer rejestracyjny" /></label>
                <label className="fld kurs-tr-wide"><span className="label">Instrukcje (pole 13)</span><input className="field" value={transport.instructions} onChange={e => setTransport(t => ({ ...t, instructions: e.target.value }))} aria-label="Instrukcje" /></label>
              </div>
              {!transport.carrier_id && <p className="muted" style={{ fontSize: 'var(--fs-sm)', margin: 0 }}>Numer auta trafi na HDI i WZ. Na CMR wchodzi razem z przewoźnikiem.</p>}
            </div>
            {'blad' in wynik && <div className="note warn ko-brak"><FlagIcon level="warn" size={15} /><div><b>Zanim wystawisz komplet:</b> {wynik.blad}</div></div>}
          </>}

          {kurs && wLiscie.length > 0 && <>
            <div className="sect-h"><h3>{przed ? 'Dokumenty zamówienia' : 'Dokumenty kursu'}</h3><span className="sub">zaznacz ptaszkiem, co drukujesz — „Drukuj zaznaczone” drukuje komplet, „Zapisz zaznaczone PDF” — każdy w osobnym pliku</span>
              <span style={{ marginLeft: 'auto' }} className="row-wrap">
                {!przed && <button className="btn sm ghost" disabled={!!busy} onClick={() => setNumerAuta(true)} data-tip="trafi na HDI, WZ i CMR tego kursu"><Truck size={14} />{kurs.plate ? `Auto ${kurs.plate}, zmień…` : 'Wpisz numer auta…'}</button>}
                {przed && maWz && !kurs.przeszkoda && <button className="btn sm ghost" disabled={!!busy} onClick={() => setPytanie('anuluj')} data-tip="żeby zmienić zamówienie"><Ban size={14} />Anuluj WZ…</button>}
                {doZaznaczenia.length > 0 && <button className="btn sm ghost" disabled={!!z.busy} onClick={() => z.ustaw(doZaznaczenia.map(d => d.key), z.zaznaczone.length !== doZaznaczenia.length)}>
                  {z.zaznaczone.length === doZaznaczenia.length ? 'Odznacz wszystkie' : 'Zaznacz wszystkie'}</button>}
              </span></div>
            <div className="box"><table className="tbl">
              <thead><tr><th>Odbiorca</th><th>Zamówienie</th><th className="num">{przed ? 'Do wysłania' : 'Wyjechało'}</th><th>Dokumenty</th></tr></thead>
              <tbody>{wLiscie.map((p, i) => {
                const papiery = papieryPozycji(p)
                const saldo = saldoPozycji(p, dzisIso())
                // Wybór salda stoi przy WZ klienta, nie przy WM na końcu.
                const ostatniaWz = papiery.filter(d => d.etykieta === 'WZ').pop()?.key
                const fv = zmiany[p.order_id]?.czeka ? undefined : faktury.lista.find(f => f.status === 'wystawiona' && (p.faktura ? f.id === p.faktura.id : f.orderId === p.order_id))
                return (
                  <tr key={p.order_id} className={`row${i % 2 ? ' zebra' : ''}`}>
                    <td className="strong">{p.client_id ? <button type="button" className="linkish" onClick={() => otworzKontrahenta(app.openModule, p.client_id!)} aria-label={`Karta kontrahenta: ${p.client_name || p.order_no}`}>{p.client_name || '—'}</button> : (p.client_name || '—')}{p.wz_status === 'rozjazd' && <span className="tag warn" style={{ marginLeft: 8 }}>rozjazd — sprawdź przed wydrukiem</span>}
                      {plakietka(p) && <div style={{ marginTop: 4, fontWeight: 400 }}>{plakietka(p)}</div>}</td>
                    <td className="code">{p.order_no}</td>
                    <td className="num">{kg(p.kg_zaladowane)}</td>
                    <td style={{ whiteSpace: 'normal' }}><div className="row-wrap">
                      {zSaldem(papiery, saldo).map(d => <React.Fragment key={d.key}><PapierChip p={d} z={z} zablokowany={!!busy} />
                        {saldo?.doWszystkich && d.key === saldo.key && <span className="tag warn">do wydruku — brak WZ</span>}
                      {wyborSalda(p) && d.key === ostatniaWz && <SaldoNaWz clientId={p.client_id!} klient={p.client_name || p.order_no || ''}
                        zakres={saldoWz[p.client_id!] ?? zakresSalda(p)} zablokowany={!!busy}
                        onZmiana={v => setSaldoWz(m => ({ ...m, [p.client_id!]: v }))} onZapisuje={t => setBusy(t ? 'saldo' : null)} />}</React.Fragment>)}
                      {p.wz.filter(w => w.doc_series !== 'WM' && w.valued === false).map(w => <button key={w.id} type="button" className="btn sm" disabled={!!busy} onClick={() => setCenyWz({ id: w.id, numer: w.number })}>Wpisz ceny na {w.number}</button>)}
                      {!papiery.length && <span className="muted">{p.wz_status === 'do_wystawienia' ? 'czeka na wystawienie' : 'brak dokumentów'}</span>}
                      {fv && <PdfPonownie faktura={fv} faktury={faktury} klient={p.client_name || p.order_no || ''} blad />}
                      {!przed && p.wz.length > 0 && <button className="btn sm ghost" disabled={!!busy} onClick={() => setDopisz((p.wz.find(w => w.doc_series !== 'WM') ?? p.wz[0]).id)}
                        data-tip="Zbiorczo albo wszystkie pozycje, własne nazwy, dopisanie towaru (np. jogurt)" aria-label={`Pozycje i nazwy — ${p.client_name || p.order_no}`}><ListPlus size={15} />Pozycje i nazwy…</button>}
                      {!przed && mozeZmienicPodzial(p) && <button type="button" className="btn sm ghost" disabled={!!busy} onClick={() => setPodzial(p)}
                        data-tip="zmienia fakturę, WZ, HDI i CMR naraz" aria-label={`Zmień podział, ${p.client_name || p.order_no}`}><Pencil size={14} />Zmień podział…</button>}
                      <PoZmianiePodzialu z={zmiany[p.order_id]} p={p} kursId={kursId} faktury={faktury} onZmiana={() => void wczytaj()} />
                    </div></td>
                  </tr>
                )
              })}</tbody>
            </table></div>
          </>}
        </div>
      </div>
        {(busy === 'wystaw' || busy === 'anuluj') && <Praca nakladka tytul={busy === 'wystaw' ? 'Wystawiam dokumenty' : 'Anuluję WZ'}
          opis={busy === 'wystaw' ? `${przed ? 'WZ' : 'WM, WZ'}, HDI${czekajace.some(p => zCmr(p, decyzje[p.order_id] ?? PUSTA_DECYZJA)) ? ', CMR' : ''}: ${czekajace.map(p => p.client_name).filter(Boolean).join(', ')}` : undefined} />}
        <PracaPapierow z={z} />
      </div>
      {dopisz && <DopiszPozycjeDialog wzId={dopisz} vatUe={vatUeDlaWz(dopisz)} onClose={() => setDopisz(null)} onZmiana={() => void wczytaj()} />}
      {podzial && <ZmienPodzialDialog p={podzial} kursId={kursId} onClose={() => setPodzial(null)} onZmiana={async () => { await Promise.all([wczytaj(), faktury.odswiez()]) }} />}
      {numerAuta && kurs && <NumerAutaDialog kursId={kursId} plate={kurs.plate || ''} onClose={() => setNumerAuta(false)} onZmiana={() => void wczytaj()} />}
      {cenyWz && <CenyWzDialog d={cenyWz} onClose={() => setCenyWz(null)} onZmiana={() => void wczytaj()} />}
      {pytanie === 'anuluj' && <Dialog title="Anulować WZ?" icon={<Ban size={20} />} onClose={() => setPytanie(false)}
        footer={<><button className="btn" onClick={() => setPytanie(false)} data-autofocus>Wróć</button><button className="btn primary" disabled={!!busy} onClick={() => void anuluj()}>Anuluj WZ</button></>}>
        <p>WZ <b>{kurs?.pozycje.flatMap(p => p.wz.map(w => w.number)).join(', ')}</b> zostanie anulowany i zamówienie będzie można zmienić.</p>
        <p>HDI i CMR zachowają numery, a ich treść odświeży się przy ponownym wystawieniu.</p>
      </Dialog>}
      {pytanie === 'wystaw' && !('blad' in wynik) && <Dialog title="Wystawić komplet dokumentów?" icon={<FileText size={20} />} onClose={() => setPytanie(false)}
        footer={<><button className="btn" onClick={() => setPytanie(false)} data-autofocus>Wróć</button><button className="btn primary" disabled={!!busy} onClick={() => void wystaw()}>{busy === 'wystaw' ? 'Wystawianie…' : bezPrzewoznika(czekajace, decyzje, transport) ? 'Wystaw bez przewoźnika' : 'Wystaw komplet'}</button></>}>
        <p>Dla {wynik.orders.length} {wynik.orders.length === 1 ? 'odbiorcy' : 'odbiorców'} powstaną {[przed ? 'WZ' : 'WM/WZ', 'HDI', czekajace.some(p => zCmr(p, decyzje[p.order_id] ?? PUSTA_DECYZJA)) && 'CMR'].filter(Boolean).join(', ')}.</p>
        <ul style={{ margin: 0, paddingLeft: 18 }}>{czekajace.map(p => { const d = decyzje[p.order_id] ?? PUSTA_DECYZJA; return <li key={p.order_id}><b>{p.client_name}</b>: {opisUkladu(p, d, przed)}{d.hdiFv && uklad(p, d) !== 'wz' ? ' · HDI także do faktury' : ''}{zCmr(p, d) ? '' : ' · bez CMR'}{opisCenNaWz(p, d) && <div className="muted">Ceny na WZ: {opisCenNaWz(p, d)}</div>}</li> })}</ul>
        <PytaniaWystawienia przed={przed} czekajace={czekajace} decyzje={decyzje} zmien={(id, d) => setDecyzje(s => ({ ...s, [id]: d }))} transport={transport} setTransport={setTransport} carriers={carriers} wybierzPrzewoznika={wybierzPrzewoznika} />
        {bezCen.length > 0 && <div className="note warn" role="alert"><FlagIcon level="warn" size={15} /><div><b>WZ wyjdzie bez cen:</b>{bezCen.map(x => <div key={x.id}>{x.tekst}</div>)}Wróć i wpisz ceny albo uzupełnij je później.</div></div>}
        {zleCeny.length > 0 && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Sprawdź ceny na WZ, zanim wystawisz.</b>{zleCeny.map(x => <div key={x.id}>{x.tekst}</div>)}</div></div>}
        {bezNumeru.length > 0 && <div className="note warn"><FlagIcon level="warn" size={15} /><div><b>Brak numeru faktury: {bezNumeru.map(p => p.client_name || p.order_no).join(', ')}.</b> CMR wyjdzie bez numeru{!przed && faktury.stan?.wlaczone && faktury.stan.skonfigurowany ? ', a po wystawieniu kompletu faktury nie da się już zrobić z PROTRIMY. Najpierw kliknij „Wystaw w Subiekcie”' : ''}.</div></div>}
        {przed ? <div className="note info"><FlagIcon level="info" size={15} /><div>Stan magazynu się nie zmieni. WZ wewnętrzny (WM) powstanie po załadunku, a reszta dokumentów zachowa te same numery.</div></div> : <div className="note warn"><FlagIcon level="warn" size={15} /><div>WZ wewnętrzny (WM) <b>zdejmie towar ze stanu magazynu</b> — do tej chwili towar wyjechał, ale magazyn go jeszcze pokazuje.</div></div>}
      </Dialog>}
    </>
  )
}

/**
 * Jeden odbiorca kursu: szybki wybór (całość na fakturę / podział / całość na WZ)
 * i dwa połączone pola kg — wpis w jednym przelicza drugie z tego, co wyjechało.
 */
/** Magazyn rozstrzygnął niepełny karton przy załadunku — biuro ma to wiedzieć, zanim wystawi papiery. */
function UjeciaKursu({ p }: { p: PozycjaKursu }) {
  const co = (u: NonNullable<PozycjaKursu['ujecia']>[number]) => `${num(u.qty)} × ${u.recipeName} ${num(u.kgPerUnit)} kg`
  const wazne = p.ujecia!.some(u => u.decyzja === 'zmniejszony' || !u.decyzja)
  return <div className={`note ${wazne ? 'warn' : 'info'}`} role="status" aria-label={`Kartony ${p.client_name ?? ''}`}><FlagIcon level={wazne ? 'warn' : 'info'} size={15} /><div>
    <b>{p.client_name}</b>
    {p.ujecia!.map(u => <div key={u.id}>Karton {u.cartonNo}: {u.decyzja === 'zmniejszony' && u.gdzie === 'zaladunek' ? <><b>zmniejszony przy załadunku o {co(u)}</b>, nie było z czego dołożyć. {u.rozliczone ? 'Zważony ponownie. ' : <><b>Czeka na nową kartkę i ważenie.</b> </>}Zamówienie i kilogramy poniżej są już mniejsze.</>
      : u.decyzja === 'dolozone' ? <>przy załadunku dołożono {co(u)}, pojechał pełny bez ponownego ważenia.</>
        : u.tryb === 'dorob' ? <><b>jeszcze brakuje {co(u)}</b>. Jeśli magazyn nie dołoży, dokumenty na pełną ilość będą do poprawy.</> : <>zmniejszony o {co(u)}, czeka na ważenie i nową kartkę.</>}
      {u.rozliczyl && <span className="muted"> ({u.rozliczyl})</span>}</div>)}
  </div></div>
}

function KartaOdbiorcy({ p, d, zmien, zmienTowar, vatUe, vatOk, zwin, kursId, faktury, przed }: { /** VAT UE w porządku: w linijce nie zajmuje miejsca. */ vatOk?: boolean; /** Kilku odbiorców: linijka, którą się rozwija. */ zwin?: { otwarty: boolean; ustaw: (t: boolean) => void }; przed: boolean; p: PozycjaKursu; kursId: string; faktury: ReturnType<typeof useFakturyKursu>; d: Decyzja; zmien: (d: Decyzja) => void; zmienTowar: (id: string, z: Partial<TowarKursu>) => void; vatUe?: React.ReactNode }) {
  const kto = p.client_name ?? ''
  const u = uklad(p, d)
  const fv = kgNaFakture(p, d), wz = kgNaWz(p, d)
  const dzieli = dzieliPozycje(p, d)
  const { sztuki, blad: bladPodzialu, ponow } = useRozklad(p, d, zmien, kursId)
  const [pisze, setPisze] = useState(false)
  const pole = (x: string, n: number) => (x.trim() === '' && d.kgFv.trim() === '' && d.kgWz.trim() === '' ? String(n).replace('.', ',') : x)
  const baza = kgSprzedazy(p), usluga = p.kg_usluga ?? 0
  const procFv = baza > 0 ? Math.min(100, Math.max(0, (fv / baza) * 100)) : 0
  const ustaw = (patch: Partial<Decyzja>) => zmien({ ...d, ...patch })
  const faktura = faktury.lista.find(f => f.orderId === p.order_id)
  const zFaktury = !!sztukiFaktury(p, faktura?.szt)
  const zamkniete = zamykaPapiery(faktura)
  const kilo = d.czesci && !zamkniete ? kiloFaktur(fv, d.czesci) : undefined
  // Po odświeżeniu okna podział pokazujemy z wystawionych faktur.
  const czesci = zamkniete ? faktura?.czesci?.slice(0, -1).map(c => doPola(c.kg)) : d.czesci
  const podzialFaktur = (czesci || (faktury.stan?.wlaczone && faktury.stan.skonfigurowany)) && !(dzieli && !d.szt)
    ? <PodzialFaktur razem={fv} czesci={czesci} zamkniete={zamkniete} kto={kto} zmien={czesci => ustaw({ czesci })} /> : null
  const glowka = <div className="ko-h"><b>{p.client_name || '—'}</b><span className="muted">{p.order_no}</span>
    <span className="ko-kg">{przed ? 'do wysłania' : 'wyjechało'} <b>{kg(p.kg_zaladowane)}</b> · {num(p.zaladowano.length)} poz.
      {usluga > 0 && <> · <span className="tag info" data-tip="Towar usługobiorcy: WM i osobne HDI „usługa”, bez WZ i faktury">w tym usługa {kg(usluga)}</span></>}</span>
    {vatUe && <div className="ko-vatue">{vatUe}</div>}</div>
  const opisUslugi = `Sama usługa: ${przed ? 'powstaną' : 'powstanie WM (zdejmuje stan),'} HDI usługa i CMR — bez WZ i dokumentów do faktury. Usługobiorca fakturuje swój towar sam.`
  const notaUslugi = usluga > 0 && <div className="faint ko-nota ko-usluga">Na fakturę i WZ dzielisz tylko sprzedaż: {kg(baza)}. Usługa {kg(usluga)} dostaje osobne HDI usługa.</div>
  const wybor = (nazwy: [string, string]) => (
    <div className="seg" role="group" aria-label={`Faktura i WZ — ${kto}`}>
      <button type="button" aria-label="Całość na fakturę" aria-pressed={u === 'fv' && !dzieli} onClick={() => { zmien(calosc(p, d, 'fv')); zwin?.ustaw(false) }}>{nazwy[0]}</button>
      <button type="button" aria-pressed={u === 'podzial' || dzieli} onClick={() => { if (u !== 'podzial' && !dzieli) zmien(wpiszKg(p, d, 'fv', String(Math.round(baza / 2)))); zwin?.ustaw(true) }}>Podział</button>
      <button type="button" aria-label="Całość na WZ" aria-pressed={u === 'wz' && !dzieli} onClick={() => { const n = calosc(p, d, 'wz'); zmien(n); zwin?.ustaw(bezCenyNaWz(p, n).length > 0) }}>{nazwy[1]}</button>
    </div>)
  const polaKg = <>
        <label className="fld ko-kgpole"><span className="label">Na fakturę</span>
          <span className="ko-in"><input className="field num" inputMode="decimal" value={!pisze && dzieli && d.szt ? doPola(fv) : pole(d.kgFv, baza)} onFocus={e => { setPisze(true); e.currentTarget.select() }} onBlur={() => setPisze(false)}
            onChange={e => zmien(wpiszKg(p, d, 'fv', e.target.value))} aria-label={`kg na fakturę, ${kto}`} /><span className="unit">kg</span></span></label>
        <label className="fld ko-kgpole"><span className="label">Na WZ</span>
          <span className="ko-in"><input className="field num" inputMode="decimal" value={!pisze && dzieli && d.szt ? doPola(wz) : pole(d.kgWz, 0)} onFocus={e => { setPisze(true); e.currentTarget.select() }} onBlur={() => setPisze(false)}
            onChange={e => zmien(wpiszKg(p, d, 'wz', e.target.value))} aria-label={`kg na WZ, ${kto}`} /><span className="unit">kg</span></span></label>
        <div className="ko-pasek" aria-hidden>
          <div className="ko-bar"><span className="ko-bar-fv" style={{ width: `${procFv}%` }} /></div>
          <div className="ko-bar-l"><span>faktura {kg(fv)}</span><span>WZ {kg(wz)}</span></div>
        </div>
  </>
  const szczegoly = <>
      {dzieli && <PodzialPozycji p={p} d={d} zmien={zmien} sztuki={d.szt ?? sztuki} zamkniete={zamkniete} />}
      {dzieli && !!d.szt && Math.abs(kgWpisane(p, d) - fv) >= 0.01 && <div className="note info"><FlagIcon level="info" size={15} /><div>Wpisane na fakturę: {kg(kgWpisane(p, d))}. Z wybranych pozycji i pełnych sztuk wychodzi <b>{kg(fv)}</b>.</div></div>}
  </>
  const bladRozkladu = bladPodzialu && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{bladPodzialu} <button type="button" className="btn sm" onClick={ponow}>Przelicz ponownie</button></div></div>
  const nrFaktury = <input className="field" value={d.fakturaNr} readOnly={zamkniete && faktura?.status !== 'blad'} placeholder={zwin ? 'Nr faktury' : 'FV 11/10/2026'} onChange={e => ustaw({ fakturaNr: e.target.value })} aria-label={`Nr faktury, ${kto}`} />
  const zSubiekta = <>
            <FakturaOdbiorcy kursId={kursId} orderId={p.order_id} klient={kto} celKg={fv} szt={dzieli ? d.szt : undefined} czesci={kilo ?? undefined} liczy={(dzieli && !d.szt) || kilo === null} faktura={faktura} faktury={faktury} zwarta={!!zwin} onOdlaczona={przed ? () => ustaw({ fakturaNr: '' }) : undefined} />
            {faktura?.status === 'wystawiona' && (zFaktury ? faktura.kg > fv + 1e-3 : faktura.celKg > baza + 1e-3) && <div className="note warn" role="alert" style={{ flexBasis: '100%' }}><FlagIcon level="warn" size={15} /><div>Faktura <b>{faktura.invoiceNo}</b> jest na {kg(faktura.kg)}, a wyjechało z niej {kg(zFaktury ? fv : baza)}. Skoryguj ją w Subiekcie.</div></div>}
  </>
  const inne = p.towary?.length ? <TowaryOdbiorcy p={p} kursId={kursId} naFakture={u !== 'wz'} zamkniete={zamkniete} zmien={zmienTowar} /> : null
  const ceny = <CenyNaWz p={p} d={d} zmien={zmien} />
  const hdiFv = <label className="ko-chk"><input type="checkbox" className="cbx" checked={d.hdiFv} onChange={e => ustaw({ hdiFv: e.target.checked })} />HDI także do faktury <span className="faint">(drugie, obok HDI na całość)</span></label>

  if (zwin) {
    const cale = dzieli ? grupyPozycji(p).filter(g => stronaGrupy(g, d) === 'wz').map(g => g.nazwa) : []
    const skrot = [u === 'podzial' || dzieli ? `na fakturę ${kg(fv)}, na WZ ${kg(wz)}` : '', cale.length ? `w całości na WZ: ${cale.join(', ')}` : '', p.towary?.length ? `inne towary: ${p.towary.map(t => `${t.nazwa} ${num(t.ilosc)} ${t.jednostka}`).join(', ')}` : '', u !== 'wz' && d.hdiFv ? 'z HDI do faktury' : '', bezCenyNaWz(p, d).length ? 'WZ bez cen' : '', u !== 'wz' && kilo ? `faktury: ${kilo.map(k => kg(k)).join(' i ')}` : ''].filter(Boolean).join('; ')
    const sama = tylkoUsluga(p)
    return (
      <div className={`box kurs-odb ko-zw${zwin.otwarty ? ' otwarty' : ''}`} aria-label={`Odbiorca ${kto}`}>
        <div className="ko-wiersz">
          <button type="button" className="ko-kto" aria-expanded={zwin.otwarty} aria-label={`Szczegóły: ${kto}`} onClick={() => zwin.ustaw(!zwin.otwarty)}>
            {zwin.otwarty ? <ChevronDown size={16} /> : <ChevronRight size={16} />}<span><b>{kto || '—'}</b><span className="muted">{p.order_no}</span></span></button>
          <span className="ko-wkg"><b>{kg(p.kg_zaladowane)}</b>{usluga > 0 && !sama && <span className="muted">usługa {kg(usluga)}</span>}</span>
          {sama ? <span className="muted ko-nota">sama usługa: bez faktury i WZ</span> : <>
            <fieldset className="ko-fs" disabled={zamkniete}>{wybor(['Faktura', 'WZ'])}</fieldset>
            <span className="ko-wfv">{u !== 'wz' ? nrFaktury : <span className="muted">bez faktury</span>}</span>
            {u !== 'wz' ? zSubiekta : <span className="fs-stan" />}</>}
          {vatUe && !vatOk && !zwin.otwarty && <div className="ko-vatue">{vatUe}</div>}
          {!sama && !zwin.otwarty && skrot && <div className="ko-skrot">{skrot}</div>}
        </div>
        {bladRozkladu}
        {zwin.otwarty && <div className="ko-wiecej">
          {vatUe && <div className="ko-vatue">{vatUe}</div>}
          {sama ? <span className="muted ko-nota">{opisUslugi}</span> : <>
            {notaUslugi}
            <fieldset className="ko-podzial ko-fs ko-bez-wyboru" disabled={zamkniete}>{polaKg}</fieldset>
            {szczegoly}
            {ceny}
            {inne}
            {u !== 'wz' && podzialFaktur}
            {u !== 'wz' && hdiFv}</>}
        </div>}
      </div>
    )
  }
  if (tylkoUsluga(p)) return (
    <div className="box kurs-odb" aria-label={`Odbiorca ${kto}`}>
      {glowka}
      <div className="ko-f"><span className="muted ko-nota">{opisUslugi}</span></div>
    </div>
  )
  return (
    <div className="box kurs-odb" aria-label={`Odbiorca ${kto}`}>
      {glowka}
      {notaUslugi}
      <fieldset className="ko-podzial ko-fs" disabled={zamkniete}>{wybor(['Całość na fakturę', 'Całość na WZ'])}{polaKg}</fieldset>
      {szczegoly}
      {ceny}
      {inne}
      {bladRozkladu}
      <div className="ko-f">
        {u !== 'wz'
          ? <><label className="fld"><span className="label">Nr faktury (CMR, pole 5)</span>{nrFaktury}</label>{zSubiekta}{hdiFv}{podzialFaktur}</>
          : <span className="muted ko-nota">Całość na WZ: powstanie WZ dla klienta, HDI i CMR na całość — bez dokumentów do faktury.</span>}
        {u === 'podzial' && !dzieli && <span className="faint ko-nota">Podział idzie pełnymi sztukami — na dokumentach może wyjść kilka kg inaczej.</span>}
      </div>
    </div>
  )
}
