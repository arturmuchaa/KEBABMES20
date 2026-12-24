import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FileText, Share2 } from 'lucide-react'
import { useAuth } from '@/features/auth/AuthContext'
import { AppCtx, Dialog, useApp, type AppApi } from '../shell/context'
import { kg } from '../data/model'
import { ile } from '../data/tekst'
import { Kolko, Praca } from '../ui/Praca'
import { FakturaOdbiorcy, type Faktury } from '../modules/wysylki/FakturaSubiekt'
import { PodzialPozycji } from '../modules/wysylki/PodzialPozycji'
import { opisUkladu, usePapieryKursu, useRozklad } from '../modules/wysylki/usePapieryKursu'
import { calosc, doPola, dzieliPozycje, kgNaFakture, kgNaWz, kgSprzedazy, papieryPozycji, polaczPdf, PUSTA_DECYZJA, tylkoUsluga, uklad, wpiszKg, type Decyzja, type PapierKursu, type PozycjaKursu } from '../modules/wysylki/kurs'
import { PodgladPdf, wyslijPlik } from './PodgladPdf'
import { adresWyjazdu } from './Wyjazdy'

/** Okna z biura (faktura z Subiekta) potrzebują tylko komunikatów i przejścia do kursu. */
export function Wyjazd({ kursId }: { kursId: string }) {
  const [info, setInfo] = useState<{ title: string; detail?: string; kind?: string } | null>(null)
  const zegar = useRef<ReturnType<typeof setTimeout>>()
  const app = useMemo(() => ({
    toast: t => { setInfo(t); clearTimeout(zegar.current); zegar.current = setTimeout(() => setInfo(null), 6000) },
    openKurs: id => { location.hash = adresWyjazdu(id) },
  }) as Partial<AppApi> as AppApi, [])
  return <AppCtx.Provider value={app}><Ekran key={kursId} kursId={kursId} />
    {info && <div className={`t-info${info.kind === 'warn' ? ' uwaga' : ''}`} role="status"><b>{info.title}</b>{info.detail && <span>{info.detail}</span>}</div>}</AppCtx.Provider>
}

function Ekran({ kursId }: { kursId: string }) {
  const app = useApp()
  const { user } = useAuth()
  const [otwarty, setOtwarty] = useState<PapierKursu | null>(null), [rozwiniety, setRozwiniety] = useState<string | null>(null)
  const k = usePapieryKursu(kursId, true)
  const { kurs, przed, czekajace, wynik, decyzje, transport, busy } = k
  const tylkoPodglad = user?.role === 'podglad'
  if (!kurs) return <p className="t-czeka" role="status">{k.bladWczytania ?? 'Wczytuję…'}{k.bladWczytania && <button type="button" className="btn" onClick={() => void k.wczytaj()}>Wczytaj ponownie</button>}</p>
  const gotowe = kurs.pozycje.filter(p => papieryPozycji(p).length > 0)
  const wystawia = czekajace.length > 0 && !tylkoPodglad
  const bezNumeru = czekajace.filter(p => { const d = decyzje[p.order_id] ?? PUSTA_DECYZJA; return uklad(p, d) !== 'wz' && !d.fakturaNr.trim() })
  return <>
    {k.blad && <div className="t-blad" role="alert"><b>Nie udało się.</b> {k.blad}</div>}
    {kurs.przeszkoda && <section className="t-p t-tekst"><p>{kurs.przeszkoda}</p>{kurs.kurs_id && <button type="button" className="btn primary" onClick={() => app.openKurs(kurs.kurs_id!)}>Otwórz dokumenty auta</button>}</section>}
    {kurs.pozycje.filter(p => p.ujecia?.some(u => u.decyzja === 'zmniejszony' || !u.decyzja)).map(p => <div key={p.order_id} className="t-uwaga" role="status"><b>{p.client_name}: niepełny karton {p.ujecia!.map(u => u.cartonNo).join(', ')}.</b> Sprawdź ilości, zanim wystawisz dokumenty.</div>)}
    {czekajace.map(p => <Odbiorca key={p.order_id} zwin={czekajace.length > 1 ? { otwarty: rozwiniety === p.order_id, przelacz: () => setRozwiniety(x => (x === p.order_id ? null : p.order_id)) } : undefined} p={p} d={decyzje[p.order_id] ?? PUSTA_DECYZJA} zmien={d => k.setDecyzje(s => ({ ...s, [p.order_id]: d }))} kursId={kursId} przed={przed} faktury={k.faktury} zablokowane={tylkoPodglad}
      vat={p.client_id ? k.vatUe[p.client_id]?.status : undefined} />)}
    {wystawia && <section className="t-p t-form" aria-label="Przewoźnik"><h2>Przewoźnik</h2>
      <label>Firma<select className="field" value={transport.carrier_id} onChange={e => k.wybierzPrzewoznika(e.target.value)} aria-label="Przewoźnik"><option value="">bez przewoźnika</option>
        {(k.carriers ?? []).map(c => <option key={c.id} value={c.id}>{c.name}{c.city ? `, ${c.city}` : ''}</option>)}</select></label>
      {transport.carrier_id && <label>Numer rejestracyjny<input className="field" autoCapitalize="characters" autoCorrect="off" value={transport.plate} onChange={e => k.setTransport(t => ({ ...t, plate: e.target.value }))} /></label>}
      <label>Instrukcje na CMR<input className="field" value={transport.instructions} onChange={e => k.setTransport(t => ({ ...t, instructions: e.target.value }))} /></label></section>}
    {gotowe.map(p => <Gotowe key={p.order_id} p={p} onOtworz={setOtwarty} />)}
    {przed && !kurs.przeszkoda && !tylkoPodglad && !wystawia && <div className="t-akcje">
      <button type="button" className="btn" disabled={!!busy} onClick={() => k.setPopraw(true)}>Popraw i wystaw ponownie</button>
      {kurs.pozycje.some(p => p.wz.length > 0) && <button type="button" className="btn" disabled={!!busy} onClick={() => k.setPytanie('anuluj')}>Anuluj WZ…</button>}</div>}
    {wystawia && <div className="t-dolna">{'blad' in wynik && <p>{wynik.blad}</p>}
      <button type="button" className="t-glowny" disabled={!!busy || 'blad' in wynik} onClick={() => k.setPytanie('wystaw')}>Wystaw dokumenty</button></div>}
    {k.pytanie === 'wystaw' && !('blad' in wynik) && <Dialog title="Wystawić dokumenty?" icon={<FileText size={20} />} onClose={() => k.setPytanie(false)}
      footer={<><button type="button" className="btn" onClick={() => k.setPytanie(false)} data-autofocus>Wróć</button><button type="button" className="btn primary" disabled={!!busy} onClick={() => void k.wystaw()}>Wystaw</button></>}>
      {czekajace.map(p => <p key={p.order_id}><b>{p.client_name}</b><br />{opisUkladu(p, decyzje[p.order_id] ?? PUSTA_DECYZJA, przed)}</p>)}
      {bezNumeru.length > 0 && <div className="note warn">Brak numeru faktury: {bezNumeru.map(p => p.client_name || p.order_no).join(', ')}. CMR wyjdzie bez niego.</div>}
      <p className="muted">{przed ? 'Stan magazynu się nie zmieni. Magazyn potem skanuje normalnie, a numery dokumentów zostaną te same.' : 'WZ wewnętrzny (WM) zdejmie towar ze stanu magazynu.'}</p></Dialog>}
    {k.pytanie === 'anuluj' && <Dialog title="Anulować WZ?" onClose={() => k.setPytanie(false)}
      footer={<><button type="button" className="btn" onClick={() => k.setPytanie(false)} data-autofocus>Wróć</button><button type="button" className="btn primary" disabled={!!busy} onClick={() => void k.anuluj()}>Anuluj WZ</button></>}>
      <p>WZ <b>{kurs.pozycje.flatMap(p => p.wz.map(w => w.number)).join(', ')}</b> zostanie anulowany i zamówienie będzie można zmienić. HDI i CMR zachowają numery.</p></Dialog>}
    {otwarty && <PodgladPdf tytul={`${otwarty.etykieta} ${otwarty.numer}`.trim()} url={otwarty.url} plik={otwarty.plik} onClose={() => setOtwarty(null)} />}
    {(busy === 'wystaw' || busy === 'anuluj') && <Praca nakladka tytul={busy === 'wystaw' ? 'Wystawiam dokumenty' : 'Anuluję WZ'} />}
  </>
}

function Odbiorca({ p, d, zmien, kursId, przed, faktury, vat, zablokowane, zwin }: { /** Kilku klientów na aucie: każdy w jednym wierszu, szczegóły po dotknięciu. */ zwin?: { otwarty: boolean; przelacz: () => void }; p: PozycjaKursu; d: Decyzja; zmien: (d: Decyzja) => void; kursId: string; przed: boolean; faktury: Faktury; vat?: string; zablokowane: boolean }) {
  const kto = p.client_name ?? '', u = uklad(p, d), dzieli = dzieliPozycje(p, d)
  const { sztuki, blad, ponow } = useRozklad(p, d, zmien, kursId)
  const [pisze, setPisze] = useState(false)
  const faktura = faktury.lista.find(f => f.orderId === p.order_id)
  // Od zlecenia faktury jej kilogramów nie można już zmienić (jak w biurze).
  const zamkniete = zablokowane || (!!faktura && faktura.status !== 'blad')
  const baza = kgSprzedazy(p), fv = kgNaFakture(p, d), wz = kgNaWz(p, d), usluga = p.kg_usluga ?? 0
  const pole = (co: 'fv' | 'wz', n: number, wpis: string) => <label>{co === 'fv' ? 'Na fakturę, kg' : 'Na WZ, kg'}
    <input className="field num" inputMode="decimal" value={!pisze && d.szt ? doPola(n) : wpis} onFocus={e => { setPisze(true); e.currentTarget.select() }} onBlur={() => setPisze(false)} onChange={e => zmien(wpiszKg(p, d, co, e.target.value))} aria-label={`kg na ${co === 'fv' ? 'fakturę' : 'WZ'}, ${kto}`} /></label>
  const skrot = tylkoUsluga(p) ? 'sama usługa' : u === 'wz' ? 'całość na WZ' : `${u === 'podzial' || dzieli ? `faktura ${kg(fv)}, WZ ${kg(wz)}` : 'całość na fakturę'}${d.fakturaNr.trim() ? `, ${d.fakturaNr}` : ''}`
  const szczegoly = <div className={zwin ? 't-form' : 't-p t-form'} {...(zwin ? {} : { role: 'region', 'aria-label': `Odbiorca ${kto}` })}>
    <div className="t-kto">{!zwin && <><b className="t-klient">{kto || '—'}</b><span className="t-l"><small>{p.order_no}</small><b className="nw">{kg(p.kg_zaladowane)}</b></span></>}
      {usluga > 0 && !tylkoUsluga(p) && <small>w tym usługa {kg(usluga)}, bez faktury i WZ</small>}
      {vat === 'nieaktywny' && <em>VAT UE nieaktywny, faktura z VAT</em>}</div>
    {tylkoUsluga(p) ? <p className="t-tekst">Sama usługa: powstaną {przed ? '' : 'WM, '}HDI usługa i CMR, bez faktury i WZ.</p> : <>
      <fieldset disabled={zamkniete}><legend>Dokument sprzedaży</legend><div className="t-wybor" role="group" aria-label={`Faktura i WZ, ${kto}`}>
        <button type="button" aria-pressed={u === 'fv' && !dzieli} onClick={() => zmien(calosc(p, d, 'fv'))}>Faktura</button>
        <button type="button" aria-pressed={u === 'podzial' || dzieli} onClick={() => { if (u !== 'podzial' && !dzieli) zmien(wpiszKg(p, d, 'fv', String(Math.round(baza / 2)))) }}>Podział</button>
        <button type="button" aria-pressed={u === 'wz' && !dzieli} onClick={() => zmien(calosc(p, d, 'wz'))}>WZ</button></div></fieldset>
      {(u === 'podzial' || dzieli) && <fieldset disabled={zamkniete} className="t-dwa">{pole('fv', fv, d.kgFv)}{pole('wz', wz, d.kgWz)}</fieldset>}
      {dzieli && <PodzialPozycji p={p} d={d} zmien={zmien} sztuki={d.szt ?? sztuki} zamkniete={zamkniete} />}
      {blad && <div className="t-blad" role="alert">{blad} <button type="button" className="btn" onClick={ponow}>Przelicz ponownie</button></div>}
      {u !== 'wz' && !zablokowane && <>
        <FakturaOdbiorcy kursId={kursId} orderId={p.order_id} klient={kto} celKg={fv} szt={dzieli ? d.szt : undefined} liczy={dzieli && !d.szt} faktura={faktura} faktury={faktury} onOdlaczona={przed ? () => zmien({ ...d, fakturaNr: '' }) : undefined} />
        {faktury.stan?.wlaczone && faktury.stan.skonfigurowany && !faktury.stan.polaczony && !faktura && <p className="t-tekst">Żeby wystawić fakturę stąd, włącz PROTRIMĘ na komputerze z Subiektem.</p>}
        {faktura?.status === 'wystawiona' && faktura.kg > fv + 1e-3 && <div className="t-uwaga" role="alert">Faktura {faktura.invoiceNo} jest na {kg(faktura.kg)}, a towaru jest {kg(fv)}. Skoryguj ją w Subiekcie.</div>}
        <label>Numer faktury<input className="field" value={d.fakturaNr} readOnly={zamkniete} placeholder="wpisz albo wystaw w Subiekcie" onChange={e => zmien({ ...d, fakturaNr: e.target.value })} aria-label={`Nr faktury, ${kto}`} /></label>
        <label className="t-ptaszek"><input type="checkbox" checked={d.hdiFv} onChange={e => zmien({ ...d, hdiFv: e.target.checked })} />Osobne HDI do faktury</label></>}
    </>}
  </div>
  if (!zwin) return szczegoly
  return <section className="t-wiele" aria-label={`Odbiorca ${kto}`}><button type="button" className="t-zwin" aria-expanded={zwin.otwarty} onClick={zwin.przelacz}>
    <span><b>{kto || '—'}</b><small>{p.order_no}</small><small>{skrot}{u !== 'wz' && !tylkoUsluga(p) && !d.fakturaNr.trim() && <>, <em>{faktura?.status === 'czeka' || faktura?.status === 'w_toku' ? 'Subiekt wystawia…' : faktura?.status === 'do_sprawdzenia' ? 'sprawdź w Subiekcie' : faktura?.status === 'blad' ? 'faktura nie powstała' : 'brak numeru'}</em></>}</small></span><b className="nw">{kg(p.kg_zaladowane)}</b><ChevronDown size={20} aria-hidden="true" /></button>
    {zwin.otwarty && szczegoly}</section>
}

/** Do wysłania klientowi: jego dokumenty, każdy raz, bez wewnętrznego WM (dwa egzemplarze faktury są tylko do druku). */
export const kompletDlaKlienta = (p: PozycjaKursu): PapierKursu[] => papieryPozycji({ ...p, wz: p.wz.filter(d => d.doc_series !== 'WM') }).map(d => ({ ...d, kopie: 1 }))

function Gotowe({ p, onOtworz }: { p: PozycjaKursu; onOtworz: (d: PapierKursu) => void }) {
  const [plik, setPlik] = useState<File | null>(null), [n, setN] = useState<number | null>(null), [blad, setBlad] = useState('')
  const papiery = kompletDlaKlienta(p), klucz = papiery.map(x => x.key).join()
  useEffect(() => setPlik(null), [klucz])
  const przygotuj = async () => {
    setBlad(''); setN(0)
    try { setPlik(new File([await polaczPdf(papiery, setN)], `${`${p.client_name ?? ''} ${p.order_no ?? ''}`.replace(/[^\p{L}\p{N}]+/gu, '_')}.pdf`, { type: 'application/pdf' })) }
    catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się przygotować PDF') } finally { setN(null) }
  }
  return <section className="t-p" aria-label={`Dokumenty ${p.client_name ?? ''}`}><h2>{p.client_name}<small>{kg(p.kg_zaladowane)}</small></h2>
    {papieryPozycji(p).map(d => <button type="button" key={d.key} className="t-w" onClick={() => onOtworz(d)}><span><b>{d.etykieta}</b><small>{d.numer}</small></span><ChevronRight size={20} aria-hidden="true" /></button>)}
    {papiery.length > 0 && <div className="t-akcje">{blad && <div className="t-blad" role="alert">{blad}</div>}
      {plik ? <button type="button" className="t-glowny" onClick={() => wyslijPlik(plik).catch(e => setBlad((e as Error).message))}><Share2 size={18} aria-hidden="true" />Wyślij komplet</button>
        : <button type="button" className="btn" disabled={n !== null} onClick={() => void przygotuj()}>{n !== null ? <><Kolko maly />Przygotowuję {n} z {papiery.length}</> : `Komplet do wysłania (${ile(papiery.length, 'dokument', 'dokumenty', 'dokumentów')})`}</button>}</div>}</section>
}
