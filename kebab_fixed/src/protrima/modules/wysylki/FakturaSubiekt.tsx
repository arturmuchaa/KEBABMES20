import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Check, FileText, Plug } from 'lucide-react'
import { useApp, Dialog } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import { kg, num } from '../../data/model'
import { fakturySubiektApi, type FakturaSubiekt, type PropozycjaFaktury, type StanSubiekta, type WalutaCennika } from '@/lib/api'
import { Kolko, useSekundy } from '../../ui/Praca'
import { cenaZPola, doPolaCeny } from '../kontrahenci/Cennik'
import { Marza } from '../inne-towary/marza'
import { ZalozTowaryDialog } from './ZalozTowary'
import { polaczTu, stanTu, type SubiektTu } from './subiektTu'

export const kwota = (n: number, w: string) => `${n.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' as never })} ${w === 'EUR' ? '€' : 'zł'}`
export const komunikat = (e: unknown, domyslny: string) => (e instanceof Error ? e.message : domyslny)
/** Zaokrąglenie pozycji do groszy jak na serwerze i w Subiekcie. */
export const wartosc = (kilo: number, cena: number) => Math.round((kilo * cena + Number.EPSILON) * 100) / 100

/** Kebab w kilogramach, inny towar w swojej jednostce. */
const ile = (l: { kg: number; ilosc?: number }) => l.ilosc ?? l.kg
export const dataZa = (dni: number) => { const d = new Date(); d.setDate(d.getDate() + dni); return d.toLocaleDateString('pl-PL') }

/** Faktury kursu i połączenie z Subiektem; częściej pytamy tylko, gdy coś się wystawia. */
export function useFakturyKursu(kursId: string, active: boolean) {
  const [lista, setLista] = useState<FakturaSubiekt[]>([])
  const [stan, setStan] = useState<StanSubiekta | null>(null)
  const odswiez = useCallback(async () => {
    const [f, s] = await Promise.all([fakturySubiektApi.kurs(kursId).catch(() => null), fakturySubiektApi.stan().catch(() => null)])
    if (f) setLista(f)
    if (s) setStan(s)
  }, [kursId])
  const trwa = lista.some(f => f.status === 'czeka' || f.status === 'w_toku' || f.pdfCzeka)
  useEffect(() => { if (active) void odswiez() }, [active, odswiez])
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => void odswiez(), trwa ? 2000 : 20000)
    return () => clearInterval(t)
  }, [active, trwa, odswiez])
  return { lista, stan, odswiez }
}
/** Z kilku faktur wysyłki choć jedna już jest, a innej Subiekt odmówił: zostaje ją tylko dokończyć. */
export const czescioweWystawiona = (f?: FakturaSubiekt) => f?.status === 'blad' && !!f.czesci?.some(c => c.invoiceNo)
/** Od zlecenia faktury jej kilogramów nie można już zmienić w papierach. */
export const zamykaPapiery = (f?: FakturaSubiekt) => !!f && (f.status !== 'blad' || czescioweWystawiona(f))
export type Faktury = ReturnType<typeof useFakturyKursu>

export function StanSubiektaChip({ stan, onZmiana }: { stan: StanSubiekta | null; onZmiana: () => Promise<void> }) {
  const [okno, setOkno] = useState(false)
  if (!stan?.wlaczone) return null
  return <>
    <button type="button" className="btn sm ghost" onClick={() => setOkno(true)}>
      <Plug size={14} />{stan.polaczony ? 'Subiekt połączony' : stan.skonfigurowany ? 'Subiekt niepołączony' : 'Połącz Subiekta'}</button>
    {okno && <PolaczenieDialog stan={stan} onClose={() => { setOkno(false); void onZmiana() }} />}
  </>
}

function PolaczenieDialog({ stan, onClose }: { stan: StanSubiekta; onClose: () => void }) {
  /** undefined = jeszcze sprawdzamy, null = tu programu w środku nie ma (przeglądarka, starsza PROTRIMA). */
  const [tu, setTu] = useState<SubiektTu | null | undefined>(undefined)
  const [kod, setKod] = useState<string | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  useEffect(() => { void stanTu().then(setTu) }, [])
  const polacz = async () => {
    if (lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try {
      const { token } = await fakturySubiektApi.polacz()
      if (tu) { await polaczTu(token); setTu(await stanTu()) } else setKod(token)
    } catch (e) { setBlad(typeof e === 'string' ? e : komunikat(e, 'Nie udało się połączyć')) }
    finally { lock.current = false; setBusy(false) }
  }
  const przycisk = tu === undefined || kod ? null : tu === null ? (stan.skonfigurowany ? 'Nowy kod połączenia' : 'Utwórz kod połączenia')
    : tu.tu ? (tu.dziala ? null : 'Połącz jeszcze raz') : tu.jest ? 'Połącz ten komputer' : null
  return (
    <Dialog title="Połączenie z Subiektem" icon={<Plug size={20} />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose} data-autofocus>Zamknij</button>{przycisk && <button className="btn primary" disabled={busy} onClick={() => void polacz()}>{przycisk}</button>}</>}>
      {tu === undefined && <p className="muted">Sprawdzam połączenie…</p>}
      {tu?.tu && tu.dziala && <><p><b>Ten komputer wystawia faktury w Subiekcie.</b></p>
        <p>Program do faktur uruchamia się razem z PROTRIMĄ i działa w tle. Jego ikona jest przy zegarze, w prawym dolnym rogu ekranu.</p></>}
      {tu?.tu && !tu.dziala && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div><b>Program do faktur nie działa.</b> {tu.opis}</div></div>}
      {tu && !tu.tu && (tu.jest
        ? <><p>Kliknij „Połącz ten komputer”, a PROTRIMA będzie stąd wystawiać faktury w Subiekcie. Kodu nie trzeba wpisywać.</p>
          {stan.skonfigurowany && <p className="muted">Dotychczasowy program START FAKTURY przestanie działać i nie będzie już potrzebny.</p>}</>
        : <p>Na tym komputerze nie ma Subiekta. {stan.polaczony ? 'Faktury wystawia inny komputer i jest połączony.' : 'Włącz PROTRIMĘ na komputerze z Subiektem.'}</p>)}
      {tu === null && !kod && (stan.polaczony ? <p>Połączono{stan.podmiot ? <> z bazą <b>{stan.podmiot}</b></> : ''}. Faktury można wystawiać z papierów kursu.</p>
        : <p>Na komputerze z Subiektem musi być włączona <b>PROTRIMA</b>. Bez niej faktury nie da się wystawić stąd.</p>)}
      {blad && <div className="note crit" role="alert">{blad}</div>}
      {kod ? <><p>Skopiuj ten kod i wklej go w programie START FAKTURY na komputerze z Subiektem. Pokazujemy go tylko teraz.</p><div className="fs-kod" aria-label="Kod połączenia">{kod}</div></>
        : tu === null && stan.skonfigurowany && <p className="muted">Nowy kod odłącza komputer połączony poprzednim kodem.</p>}
    </Dialog>
  )
}

/** Gdzie jest teraz faktura — żeby było widać, że program pracuje, a nie stoi. */
export function PostepFaktury({ wToku, kolejka, zwarta, onWycofaj }: { wToku: boolean; /** Subiekt robi teraz fakturę innego klienta. */ kolejka?: boolean; zwarta?: boolean; onWycofaj: () => void }) {
  const s = useSekundy()
  const kroki = ['Wysłana do Subiekta', 'Subiekt wystawia…', 'Numer i wydruk wracają']
  const teraz = wToku ? 1 : 0
  // W linijce klienta tylko małe kółko; pełny opis wraca, gdy coś trwa podejrzanie długo.
  if (zwarta && (kolejka || s < (wToku ? 45 : 20))) return (
    <span className="fs-stan" role="status"><Kolko maly /><span>{wToku ? 'Subiekt wystawia…' : kolejka ? 'W kolejce' : 'Czeka na Subiekta'}{s >= 2 && <span className="muted" aria-hidden> {s} s</span>}</span>
      {!wToku && <button type="button" className="btn sm ghost" onClick={onWycofaj}>Wycofaj</button>}</span>)
  return (
    <div className="fs-postep" role="status">
      <Kolko />
      <div className="fs-postep-t">
        <ol>{kroki.map((k, i) => <li key={k} className={i < teraz ? 'ok' : i === teraz ? 'teraz' : ''}>{i < teraz && <Check size={14} aria-hidden />}<span>{k}</span></li>)}</ol>
        <span className="muted" aria-hidden>{!wToku && s >= 20 ? `Subiekt jeszcze jej nie odebrał (${s} s). Sprawdź, czy komputer z Subiektem jest włączony.`
          : wToku && s >= 45 ? `Trwa dłużej niż zwykle (${s} s). Zajrzyj do Subiekta, czy nie czeka tam pytanie.` : `Poczekaj na numer faktury, nie zamykaj Subiekta${s >= 2 ? ` (${s} s)` : ''}`}</span>
      </div>
      {!wToku && <button type="button" className="btn sm ghost" onClick={onWycofaj}>Wycofaj</button>}
    </div>
  )
}

/** Ten sam wydruk z Subiekta jeszcze raz. Jest też przy wystawionych papierach — wtedy najczęściej widać, że wydruk wyszedł źle. */
export function PdfPonownie(p: Parameters<typeof PdfJednej>[0]) {
  return <>{p.faktura.czesci?.length ? p.faktura.czesci.filter(c => c.invoiceNo).map(c => <PdfJednej key={c.id} {...p} faktura={{ ...p.faktura, ...c }} numer={c.invoiceNo} />) : <PdfJednej {...p} />}</>
}
function PdfJednej({ faktura, faktury, klient, blad, numer }: { faktura: FakturaSubiekt; faktury: Pick<Faktury, 'odswiez'>; klient?: string; /** Pokaż, dlaczego Subiekt nie dał wydruku. */ blad?: boolean; /** Jedna z kilku faktur: numer na przycisku. */ numer?: string }) {
  const app = useApp()
  const pobierz = () => { fakturySubiektApi.pdfPonownie(faktura.id).then(() => faktury.odswiez()).catch(e => app.toast({ kind: 'warn', title: 'Nie pobrano PDF', detail: komunikat(e, '') })) }
  const napis = `${numer ? `${numer}: ` : ''}${faktura.hasPdf ? 'Pobierz PDF ponownie' : 'Pobierz PDF z Subiekta'}`
  if (faktura.pdfCzeka) return <span className="fs-stan" role="status"><Kolko maly />Subiekt przygotowuje PDF…</span>
  return <>
    <button type="button" className="btn sm ghost" onClick={pobierz} aria-label={klient ? `${napis}, ${klient}` : undefined}
      data-tip="gdy wydruk faktury wyszedł źle; numer i kwota się nie zmienią">{napis}</button>
    {blad && faktura.error && <div className="note warn" role="alert" style={{ flexBasis: '100%' }}><FlagIcon level="warn" size={15} /><div>{faktura.error}</div></div>}
  </>
}

/** Przy odbiorcy: przycisk „Wystaw w Subiekcie” albo stan jego faktury. */
export function FakturaOdbiorcy({ kursId, orderId, klient, celKg, szt, czesci, liczy, zwarta, faktura, faktury, onOdlaczona }: { kursId: string; orderId: string; klient: string; celKg: number; /** Sztuki na fakturę przy podziale pozycji. */ szt?: Record<string, number>; /** Kilogramy kilku faktur. */ czesci?: number[]; /** Podział jeszcze się liczy. */ liczy?: boolean; /** Linijka jednego z kilku odbiorców. */ zwarta?: boolean; faktura?: FakturaSubiekt; faktury: Faktury; /** Tylko przed załadunkiem: pozwala odłączyć fakturę usuniętą w Subiekcie. */ onOdlaczona?: () => void }) {
  const app = useApp()
  const [okno, setOkno] = useState<'wystaw' | 'sprawdz' | 'odlacz' | 'zaloz' | null>(null)
  if (!(faktury.stan?.wlaczone && faktury.stan.skonfigurowany) && !faktura) return null
  const zamknij = () => { setOkno(null); void faktury.odswiez() }
  const wycofaj = () => { fakturySubiektApi.anuluj(faktura!.id).then(() => faktury.odswiez()).catch(e => { app.toast({ kind: 'warn', title: 'Nie wycofano faktury', detail: komunikat(e, '') }); void faktury.odswiez() }) }
  const st = faktura?.status
  const brakuje = st === 'blad' && !!faktura!.brakTowarow?.length
  return <>
    {st !== 'czeka' && st !== 'w_toku' && <span className="fs-stan" aria-live="polite">
      {(!faktura || st === 'blad') && <button type="button" className="btn" disabled={!faktury.stan?.polaczony || liczy} onClick={() => setOkno('wystaw')} aria-label={`Wystaw fakturę w Subiekcie, ${klient}`}
        data-tip={faktury.stan?.polaczony ? 'ceny z cennika klienta, można je zmienić' : 'na komputerze z Subiektem włącz PROTRIMĘ'}><FileText size={15} />{st === 'blad' ? 'Wystaw ponownie' : 'Wystaw w Subiekcie'}</button>}
      {st === 'wystawiona' && <span className="tag ok fs-gotowa">wystawiona{faktura!.gross != null && `, ${kwota(faktura!.gross, faktura!.currency)}`}{!faktura!.hasPdf && ' (bez PDF)'}</span>}
      {st === 'wystawiona' && <PdfPonownie faktura={faktura!} faktury={faktury} />}
      {st === 'wystawiona' && onOdlaczona && <button type="button" className="btn sm ghost" onClick={() => setOkno('odlacz')} data-tip="gdy fakturę trzeba wystawić od nowa, np. zmieniło się zamówienie">Odłącz fakturę…</button>}
      {st === 'do_sprawdzenia' && <button type="button" className="btn" onClick={() => setOkno('sprawdz')}><FlagIcon level="warn" size={15} />Sprawdź fakturę w Subiekcie</button>}
    </span>}
    {!!faktura?.czesci && st !== 'wystawiona' && <span className="muted">faktury gotowe: {faktura.czesci.filter(c => c.invoiceNo).length} z {faktura.czesci.length}</span>}
    {(st === 'czeka' || st === 'w_toku') && <PostepFaktury key={st} wToku={st === 'w_toku'} kolejka={st === 'czeka' && faktury.lista.some(f => f.status === 'w_toku')} zwarta={zwarta} onWycofaj={wycofaj} />}
    {st === 'wystawiona' && faktura!.error && <div className="note warn" role="alert" style={{ flexBasis: '100%' }}><FlagIcon level="warn" size={15} /><div>{faktura!.error}</div></div>}
    {brakuje && <div className="note warn" role="alert" style={{ flexBasis: '100%' }}><FlagIcon level="warn" size={15} /><div><b>Faktura nie powstała.</b> {faktura!.error}. <button type="button" className="btn sm primary" disabled={!faktury.stan?.polaczony || liczy} onClick={() => setOkno('zaloz')}>Załóż w Subiekcie…</button></div></div>}
    {st === 'blad' && !brakuje && <div className="note crit" role="alert" style={{ flexBasis: '100%' }}><FlagIcon level="crit" size={15} /><div><b>Faktura nie powstała.</b> {faktura!.error}</div></div>}
    {okno === 'wystaw' && <WystawDialog kursId={kursId} orderId={orderId} klient={klient} celKg={celKg} szt={szt} czesci={czesci} onClose={zamknij} />}
    {okno === 'zaloz' && faktura && <ZalozTowaryDialog f={faktura} celKg={celKg} szt={szt} onClose={zamknij} />}
    {okno === 'odlacz' && faktura && <OdlaczDialog f={faktura} onOdlaczona={() => { onOdlaczona?.(); zamknij() }} onClose={zamknij} />}
    {okno === 'sprawdz' && faktura && <SprawdzDialog f={faktura} onClose={zamknij} />}
  </>
}

function WystawDialog({ kursId, orderId, klient, celKg, szt, czesci, onClose }: { kursId: string; orderId: string; klient: string; celKg: number; szt?: Record<string, number>; czesci?: number[]; onClose: () => void }) {
  const [p, setP] = useState<PropozycjaFaktury | null>(null)
  const [waluta, setWaluta] = useState<WalutaCennika>('PLN')
  const [ceny, setCeny] = useState<string[]>([])
  const [zapisz, setZapisz] = useState(true)
  const [gotowka, setGotowka] = useState(false)
  const [dni, setDni] = useState('7')
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const klucz = czesci?.join()
  useEffect(() => {
    fakturySubiektApi.propozycja(kursId, orderId, celKg, szt, ...(czesci ? [czesci] : [])).then(r => { setP(r); setWaluta(r.currency); setDni(String(r.terminDni)); setCeny(r.lines.map(l => doPolaCeny(l.price))) })
      .catch(e => setBlad(komunikat(e, 'Nie udało się przygotować faktury')))
  }, [kursId, orderId, celKg, szt, klucz]) // eslint-disable-line react-hooks/exhaustive-deps
  const wpisane = ceny.map(cenaZPola)
  const terminDni = /^\d{1,3}$/.test(dni.trim()) && Number(dni) <= 365 ? Number(dni) : null
  const zlyTermin = !gotowka && terminDni === null
  const cenyWpisane = !!p && wpisane.every(c => typeof c === 'number')
  const komplet = cenyWpisane && !zlyTermin
  const suma = (linie: PropozycjaFaktury['lines']) => linie.reduce((s, l) => {
    const c = wpisane[p!.lines.findIndex(x => x.productTypeId === l.productTypeId && x.recipeId === l.recipeId)]
    return s + (typeof c === 'number' ? wartosc(ile(l), c) : 0)
  }, 0)
  const wiele = p?.faktury ?? [], nowe = wiele.filter(f => !f.numer)
  const netto = !p ? 0 : wiele.length ? nowe.reduce((s, f) => s + suma(f.lines), 0) : suma(p.lines)
  // Ceny innej niż cennikowa waluty nie porównujemy z cennikiem.
  const inne = !!p && p.lines.some((l, i) => typeof wpisane[i] === 'number' && (waluta !== p.currency || wpisane[i] !== l.price))
  const zmienWalute = (w: WalutaCennika) => { if (w === waluta || !p) return; setWaluta(w); setCeny(p.lines.map(l => (w === p.currency ? doPolaCeny(l.price) : ''))) }
  const wystaw = async () => {
    if (!p || !komplet || lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try {
      await fakturySubiektApi.zlec(kursId, orderId, celKg, waluta, p.lines.map((l, i) => ({ productTypeId: l.productTypeId, recipeId: l.recipeId, price: wpisane[i] as number, zapisz: zapisz && inne })), { gotowka, terminDni: gotowka ? 0 : terminDni! }, ...((czesci ? [szt, czesci] : szt ? [szt] : []) as [Record<string, number>?, number[]?]))
      onClose()
    } catch (e) { setBlad(komunikat(e, 'Nie udało się zlecić faktury')); lock.current = false; setBusy(false) }
  }
  return (
    <Dialog title={`${wiele.length ? 'Faktury' : 'Faktura'}: ${klient}`} icon={<FileText size={20} />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Wróć</button><button className="btn primary" disabled={!komplet || busy} onClick={() => void wystaw()}>{busy ? 'Wysyłam…' : nowe.length > 1 ? `Wystaw ${nowe.length} faktury w Subiekcie` : 'Wystaw w Subiekcie'}</button></>}>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      {!p && !blad && <p className="muted praca-linia" role="status"><Kolko maly />Przygotowuję fakturę…</p>}
      {p && <>
        <div className="row-wrap">
          <div className="seg" role="group" aria-label="Waluta faktury">{(['PLN', 'EUR'] as const).map(w => <button key={w} type="button" aria-pressed={waluta === w} onClick={() => zmienWalute(w)}>{w}</button>)}</div>
          <span className={p.wdt ? 'tag info' : 'tag outline'}>{p.wdt ? 'WDT, VAT 0 %' : 'z VAT'}</span>
          {p.powod && <span className="tag warn">{p.powod}</span>}
        </div>
        <table className="tbl fs-tbl" aria-label="Pozycje faktury">
          <thead><tr><th>{p.lines.some(l => l.jm) ? 'Pozycja' : 'Rodzaj kebabu'}</th>{wiele.length ? wiele.map((_, i) => <th key={i} className="num">Faktura {i + 1}</th>) : <th className="num">Ilość</th>}<th className="num">Cena netto</th><th className="num">Wartość netto</th></tr></thead>
          <tbody>{p.lines.map((l, i) => {
            const c = wpisane[i], zla = c === undefined
            return (
              <tr key={`${l.productTypeId}|${l.recipeId}`} className="row">
                <td><b>{l.name}</b><div className="fs-nazwa">{l.invoiceName}</div>{l.zakup && typeof c === 'number' && <div className="fs-marza"><Marza cena={c} zakup={l.zakup[waluta]} waluta={waluta} /></div>}</td>
                {(wiele.length ? wiele.map(f => f.lines.find(x => x.productTypeId === l.productTypeId && x.recipeId === l.recipeId)) : [l]).map((x, j) => <td key={j} className="num">{!x ? '—' : x.jm ? `${num(ile(x))} ${x.jm}` : kg(x.kg)}</td>)}
                <td className="num"><span className="wz-p-in"><input className={`field num${zla ? ' invalid' : ''}`} inputMode="decimal" value={ceny[i]} placeholder="wpisz" aria-label={`Cena za ${l.jm ?? 'kg'}: ${l.name}`} aria-invalid={zla}
                  {...(i === 0 ? { 'data-autofocus': true } : {})} onFocus={e => e.currentTarget.select()} onChange={e => { const v = e.target.value; setCeny(s => s.map((x, j) => (j === i ? v : x))) }} /><span>{waluta === 'EUR' ? '€' : 'zł'}/{l.jm ?? 'kg'}</span></span></td>
                <td className="num">{typeof c === 'number' ? kwota(wartosc(ile(l), c), waluta) : '—'}</td>
              </tr>)
          })}</tbody>
        </table>
        <div className="row-wrap fs-plat">
          <span className="label">Płatność</span>
          <div className="seg" role="group" aria-label="Płatność">{([[false, 'Przelew'], [true, 'Gotówka']] as const).map(([g, n]) => <button key={n} type="button" aria-pressed={gotowka === g} onClick={() => setGotowka(g)}>{n}</button>)}</div>
          {gotowka ? <span className="muted">zapłacona dzisiaj</span>
            : <><span className="wz-p-in"><input className={`field num${zlyTermin ? ' invalid' : ''}`} inputMode="numeric" value={dni} aria-label="Termin płatności w dniach" aria-invalid={zlyTermin} onFocus={e => e.currentTarget.select()} onChange={e => setDni(e.target.value)} /><span>dni</span></span>
              <span className="muted">{zlyTermin ? 'wpisz od 0 do 365' : `termin ${dataZa(terminDni!)}`}</span></>}
        </div>
        {wiele.map((f, i) => <div key={i} className="fs-czesc"><span>Faktura {i + 1}{f.numer && ` (${f.numer}, już wystawiona)`}</span><span className="muted">{kg(f.kg)}</span><b>{kwota(suma(f.lines), waluta)}</b></div>)}
        <div className="fs-suma"><span className="muted">{wiele.length ? `do wystawienia ${kg(nowe.reduce((s, f) => s + f.kg, 0))}` : kg(p.kg)}, razem netto</span><b>{kwota(netto, waluta)}</b></div>
        {inne && <label className="ko-chk"><input type="checkbox" className="cbx" checked={zapisz} onChange={e => setZapisz(e.target.checked)} /> Zapisz te ceny w cenniku klienta</label>}
        {!cenyWpisane && <p className="muted">Wpisz cenę przy każdej pozycji.</p>}
      </>}
    </Dialog>
  )
}

/** Przed załadunkiem: zamówienie się zmieniło, fakturę usunięto w Subiekcie i trzeba wystawić nową. */
export function OdlaczDialog({ f, onOdlaczona, onClose }: { f: FakturaSubiekt; onOdlaczona: () => void; onClose: () => void }) {
  const [blad, setBlad] = useState<string | null>(null); const [busy, setBusy] = useState(false)
  const odlacz = () => { setBusy(true); setBlad(null); Promise.all((f.czesci?.filter(c => c.invoiceNo).map(c => c.id) ?? [f.id]).map(id => fakturySubiektApi.odlacz(id))).then(onOdlaczona).catch(e => { setBlad(komunikat(e, 'Nie odłączono faktury')); setBusy(false) }) }
  return (
    <Dialog title={`Odłączyć fakturę ${f.invoiceNo}?`} icon={<FlagIcon level="warn" size={20} />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose} data-autofocus>Wróć</button><button className="btn primary" disabled={busy} onClick={odlacz}>Usunięta w Subiekcie, odłącz</button></>}>
      <p>Najpierw usuń fakturę <b>{f.invoiceNo}</b> w Subiekcie. PROTRIMA tego nie zrobi za Ciebie.</p>
      <p>Po odłączeniu można zmienić kilogramy i wystawić nową fakturę.</p>
      {blad && <div className="note crit" role="alert">{blad}</div>}
    </Dialog>
  )
}

/** Nie wiadomo, czy faktura powstała (np. zgasł komputer) — rozstrzyga człowiek po sprawdzeniu w Subiekcie. */
export function SprawdzDialog({ f, onClose }: { f: FakturaSubiekt; onClose: () => void }) {
  const [numer, setNumer] = useState(''); const [brutto, setBrutto] = useState('')
  const [blad, setBlad] = useState<string | null>(null); const [busy, setBusy] = useState(false)
  const b = Number(brutto.replace(/\s/g, '').replace(',', '.'))
  const zapisz = (n: string | null) => { setBusy(true); setBlad(null); fakturySubiektApi.rozstrzygnij(f.id, n, n ? b : null).then(onClose).catch(e => { setBlad(komunikat(e, 'Nie zapisano')); setBusy(false) }) }
  return (
    <Dialog title={`Sprawdź fakturę: ${f.clientName}`} icon={<FlagIcon level="warn" size={20} />} onClose={onClose}
      footer={<><button className="btn" disabled={busy} onClick={() => zapisz(null)}>Nie ma jej w Subiekcie</button><button className="btn primary" disabled={busy || !numer.trim() || !(b > 0)} onClick={() => zapisz(numer.trim())}>Jest, zapisz numer</button></>}>
      <p>{f.error}</p>
      <p>Otwórz Subiekta i poszukaj faktury dla tego klienta na <b>{kwota(f.netValue, f.currency)}</b> netto. Dopiero potem wybierz, żeby nie powstały dwie.</p>
      {blad && <div className="note crit" role="alert">{blad}</div>}
      <div className="row-wrap">
        <label className="fld"><span className="label">Numer z Subiekta</span><input className="field" value={numer} placeholder="FS 11/12/2026" onChange={e => setNumer(e.target.value)} data-autofocus /></label>
        <label className="fld"><span className="label">Kwota brutto ({f.currency})</span><input className="field num" inputMode="decimal" value={brutto} onChange={e => setBrutto(e.target.value)} /></label>
      </div>
    </Dialog>
  )
}
