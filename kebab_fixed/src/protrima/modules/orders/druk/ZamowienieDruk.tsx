import React, { useEffect, useMemo, useState } from 'react'
import { drukuj } from '@/lib/print'
import { createPortal } from 'react-dom'
import { Printer, FileDown } from 'lucide-react'
import { Dialog, useApp, type AppApi } from '../../../shell/context'
import { zapiszPdf } from '@/lib/druk/zapis'
import { zBase64 } from '@/lib/druk/base64'
import { useApi } from '@/hooks/useApi'
import { useAuth } from '@/features/auth/AuthContext'
import { clientOrdersApi, clientsApi, orderPalletsApi, settingsApi, type CompanySettings, type OrderPallet } from '@/lib/api'
import { RozpisPalet, wierszeRozpisu } from './RozpisPalet'
import type { ClientOrder } from '@/lib/mockApi'
import { NaglowekDruku } from '@/features/rozliczenia/NaglowekDruku'
import { Dw, jezykKlienta } from '@/features/rozliczenia/jezykDruku'
import type { Firma } from '../../../zaklad/zaklad'
import { ukladZCenami, ukladZamowienia } from './zamowienieModel'

/** Liczba po polsku z odstępem tysięcy także dla 4 cyfr („1 600”, jak w całej aplikacji). */
const nf = (n: number, d = 0) => new Intl.NumberFormat('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d === 0 ? 3 : d }).format(n)
  .replace(/^(-?\d)(\d{3})(?=,|$)/, '$1 $2')
const dataPl = (iso?: string) => { if (!iso) return '—'; const [y, m, d] = iso.slice(0, 10).split('-'); return d && m && y ? `${d}.${m}.${y}` : iso }

interface Klient { id: string; name: string; displayName?: string; address?: string; postalCode?: string; city?: string; nip?: string; language?: string; destName?: string; destAddress?: string; destCity?: string }

/**
 * Zamówienie dla klienta — podgląd i wydruk A4. „Drukuj” otwiera okno druku,
 * „Zapisz PDF” w aplikacji zapisuje plik ZAMOWIENIE_<klient>_<nr>.pdf od razu do
 * Pobranych, bez okna drukarki (20.11.2026); w przeglądarce — okno druku jak dawniej.
 */
export function ZamowienieDrukDialog({ orderId, onClose }: { orderId: string; onClose: () => void }) {
  const { user } = useAuth()
  const orderRes = useApi(() => clientOrdersApi.byId(orderId), [orderId])
  const firmaRes = useApi(() => settingsApi.getCompany() as Promise<Firma>)
  const klienciRes = useApi(() => clientsApi.list() as Promise<Klient[]>)
  const o = orderRes.data as ClientOrder | null
  const klient = (klienciRes.data ?? []).find(c => c.id === o?.clientId)
  const [uwagiPoz, setUwagiPoz] = useState(true)
  // Lista palet dla klienta — na życzenie (właściciel 27.11.2026); pod pozycjami,
  // gdy się mieści, inaczej cała na następnej stronie.
  const [zPaletami, setZPaletami] = useState(false)
  const paletyRes = useApi(() => orderPalletsApi.list(orderId), [orderId])
  const palety = (paletyRes.data ?? []) as OrderPallet[]
  // Miejsce na ceny wpisywane długopisem (właściciel 2.01.2027); wybór pamiętany osobno dla klienta.
  const kluczCen = o?.clientId ? `protrima.druk.zamowienie.ceny.${o.clientId}` : ''
  const [wybraneCeny, setWybraneCeny] = useState<boolean | null>(null)
  const ceny = wybraneCeny ?? (!!kluczCen && localStorage.getItem(kluczCen) === '1')
  const zmienCeny = (v: boolean) => { setWybraneCeny(v); if (kluczCen) localStorage.setItem(kluczCen, v ? '1' : '0') }
  const [druk, setDruk] = useState<false | 'druk' | 'pdf'>(false)
  const app = useApp()
  const err = orderRes.error || firmaRes.error || klienciRes.error
  const gotowe = !!o && !!firmaRes.data && !!klienciRes.data

  useEffect(() => {
    if (!druk || !o) return
    const prev = document.title
    document.title = `Zamowienie ${o.orderNo.replace(/\//g, '-')}`  // podpowiedź nazwy pliku PDF
    const done = () => { setDruk(false); document.title = prev }
    const t = window.setTimeout(() => {
      if (druk === 'pdf') void zapiszJakoPdf(o, klient?.name ?? o.clientName ?? '', app).finally(done)
      else void drukuj({ rodzaj: 'zamowienie', tytul: document.title }).finally(done)
    }, 60)
    return () => { window.clearTimeout(t); document.title = prev }
  }, [druk, o]) // eslint-disable-line react-hooks/exhaustive-deps

  const doc = gotowe ? <DokumentZamowienia o={o!} firma={firmaRes.data!} klient={klient} wystawil={user?.name} uwagiPoz={uwagiPoz}
    palety={palety} listaPalet={zPaletami} ceny={ceny} /> : null
  return (
    <>
      <Dialog wide title={o ? `Zamówienie ${o.orderNo} — wydruk dla klienta` : 'Wydruk zamówienia'} icon={<Printer size={20} color="var(--accent)" />} onClose={onClose}
        footer={<>
          <span className="left" style={{ display: 'inline-flex', gap: 16, alignItems: 'center' }}>
            <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><input type="checkbox" className="cbx" checked={uwagiPoz} onChange={e => setUwagiPoz(e.target.checked)} />Uwagi przy pozycjach</label>
            <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}
              data-tip={palety.length ? 'Pod pozycjami, gdy się mieści — inaczej cała lista na następnej stronie' : 'Zamówienie nie ma jeszcze rozpisanych palet'}>
              <input type="checkbox" className="cbx" checked={zPaletami} disabled={!palety.length} onChange={e => setZPaletami(e.target.checked)} />Lista palet{palety.length ? ` (${palety.length})` : ''}</label>
            <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }} data-tip="Puste kratki na cenę i sumę do wpisania długopisem. Program zapamięta wybór dla tego klienta.">
              <input type="checkbox" className="cbx" checked={ceny} onChange={e => zmienCeny(e.target.checked)} />Miejsce na ceny</label>
          </span>
          <button className="btn" onClick={onClose}>Zamknij</button>
          <button className="btn" disabled={!gotowe || !!druk} onClick={() => setDruk('pdf')} data-tip="Plik PDF od razu do folderu Pobrane"><FileDown size={15} />{druk === 'pdf' ? 'Zapisuję…' : 'Zapisz PDF'}</button>
          <button className="btn primary" disabled={!gotowe || !!druk} onClick={() => setDruk('druk')} data-autofocus><Printer size={15} />Drukuj</button>
        </>}>
        {err && <div className="note crit">Nie udało się pobrać danych: {err}</div>}
        {!gotowe && !err && <div className="note">Przygotowywanie dokumentu…</div>}
        {doc && <div className="doc-preview"><div className="doc-paper">{doc}</div></div>}
      </Dialog>
      {druk && doc && createPortal(<div className="print-sheet doc-print">{doc}</div>, document.body)}
    </>
  )
}

/** Strona z arkuszem → PDF (ten sam co do drukarki) → Pobrane. Bez aplikacji: okno druku. */
export async function zapiszJakoPdf(o: ClientOrder, klient: string, app: Pick<AppApi, 'toast'>) {
  const { natywny } = await import('@/lib/druk/natywny')
  if (!(await natywny.dostepny())) { await drukuj({ rodzaj: 'zamowienie', tytul: document.title }); return }
  const nazwa = `ZAMOWIENIE_${klient.toUpperCase()}_${o.orderNo.replace(/\//g, '-')}.pdf`.replace(/\s+/g, ' ')
  try {
    const z = await zapiszPdf(nazwa, zBase64(await natywny.stronaPdf()))
    app.toast({ kind: 'ok', title: 'Zapisano PDF zamówienia', detail: z.sciezka ?? nazwa })
  } catch (e) { app.toast({ kind: 'warn', title: 'Nie udało się zapisać PDF', detail: e instanceof Error ? e.message : String(e) }) }
}

/** „1 700 kg × ____ € = ____ €” — do wpisania długopisem. */
const Kratki = ({ ile, waluta }: { ile: string; waluta: string }) => (
  <div className="zk-cena"><span>{ile}</span><i>×</i><u /><span>{waluta}</span><i>=</i><u className="w" /><span>{waluta}</span></div>
)

/**
 * Kartka z rodziny WZ i WM (ten sam nagłówek, drugi język wg klienta). Wzór właściciela z 2.01.2027:
 * receptura raz, pod nią ilość × waga, palety (gdy pozycja jest już rozpisana), tuleja, waga pozycji.
 */
export function DokumentZamowienia({ o, firma, klient, wystawil, uwagiPoz, palety, listaPalet = false, ceny = false }: {
  o: ClientOrder; firma: Firma; klient?: Klient; wystawil?: string; uwagiPoz: boolean
  palety?: OrderPallet[]
  /** Dołącz karty wszystkich palet (na życzenie); sama liczba palet w wierszach jest zawsze. */
  listaPalet?: boolean
  /** Puste miejsce na cenę i sumę przy każdym rodzaju oraz na sumę zamówienia. */
  ceny?: boolean
}) {
  const u = useMemo(() => {
    const x = ukladZamowienia(o, { palety, uwagi: uwagiPoz })
    return ceny ? ukladZCenami(x) : x
  }, [o, palety, uwagiPoz, ceny])
  const j = jezykKlienta(klient?.language, klient?.nip)
  const waluta = j === 'pl' ? 'zł' : '€'
  const towary = o.towary ?? []
  const miejsce = klient?.destName || klient?.destAddress
    ? [klient.destName || klient.name, klient.destAddress, klient.destCity].filter(Boolean).join(', ') : ''
  const zPal = u.znanePalety
  const lista = listaPalet && palety && palety.length > 0 ? palety : null
  const wierszy = u.grupy.reduce((s, g) => s + g.wiersze.length, 0)
  const gesto = wierszy + 2 * u.grupy.length > (ceny ? 11 : 17)
  // Wysokość treści w mm (strona ma 268): karty palet pod pozycjami tylko wtedy, gdy zmieszczą się z podpisami.
  const mm = 112 + wierszy * (gesto ? 5.9 : 7) + u.grupy.length * (gesto ? 15 : 18.5) + (towary.length ? 12 + towary.length * 7 : 0) + (o.notes ? 15 : 0) + (miejsce ? 8 : 0) + (ceny ? 14 + u.grupy.length * 5 : 0)
  const osobno = !!lista && mm + wierszeRozpisu(lista) * 5 > 268
  const rozpis = lista && <RozpisPalet o={o} pallets={lista} dlaKlienta nowaStrona={osobno} />
  return (
    <article className="doc-zk" aria-label="Zamówienie dla klienta">
      <div className={`zk-strona${gesto ? ' zk-gesto' : ''}`}>
        <NaglowekDruku firma={firma as CompanySettings} jezyk={j} strona="odbiorca" tytul="m_zamowienie" numer={o.orderNo}
          klient={{ nazwa: klient?.name || o.clientName || '', adres: [klient?.address, [klient?.postalCode, klient?.city].filter(Boolean).join(' ')].filter(Boolean).join('\n'), nip: klient?.nip ?? '' }}
          dane={[['z_data', dataPl(o.orderDate)], ['z_wyjazd', o.deliveryDate ? dataPl(o.deliveryDate) : <Dw k="z_uzgodnic" j={j} />]]} />
        {miejsce && <p className="zk-miejsce"><Dw k="z_miejsce" j={j} /><b>{miejsce}</b></p>}

        {u.grupy.length > 0 && <table className="zk-tbl">
          <colgroup><col style={{ width: '66mm' }} />{zPal && <col style={{ width: '20mm' }} />}<col /><col style={{ width: '34mm' }} /></colgroup>
          <thead><tr>
            <th><Dw k="z_ile" j={j} pod /></th>{zPal && <th className="r"><Dw k="z_palety" j={j} pod /></th>}
            <th className="t"><Dw k="z_tuleja" j={j} pod /></th><th className="r"><Dw k="d_razem_kg" j={j} pod /></th>
          </tr></thead>
          {u.grupy.map(g => (
            <tbody key={g.id}>
              <tr className="zk-g"><td colSpan={zPal ? 4 : 3}><b>{g.nazwa}</b>{g.rodzaj && <span>{g.rodzaj}</span>}</td></tr>
              {g.wiersze.map(w => (
                <tr key={w.id}>
                  <td><span className="zk-il">{nf(w.qty)}</span><span className="zk-x">×</span><span className="zk-kg">{nf(w.kgPerUnit)} kg</span>{w.uwaga && <small>{w.uwaga}</small>}</td>
                  {zPal && <td className="r">{w.palety == null ? '—' : <span className="zk-pal">{w.palety}{w.wspolna && <sup>*</sup>}</span>}</td>}
                  <td className="t">{w.tuleja || '—'}</td>
                  <td className="r">{nf(w.kg)} kg</td>
                </tr>
              ))}
              {ceny && <tr className="zk-suma zk-wycena">
                <td>{g.wiersze.length > 1 && <><span className="zk-il">{nf(g.qty)}</span> szt.</>}</td>{zPal && <td className="r">{g.wiersze.length > 1 ? g.palety ?? '' : ''}</td>}
                <td colSpan={2}><Kratki ile={`${nf(g.kg)} kg`} waluta={waluta} /></td>
              </tr>}
              {!ceny && u.grupy.length > 1 && g.wiersze.length > 1 && <tr className="zk-suma">
                <td><span className="zk-il">{nf(g.qty)}</span> szt.</td>{zPal && <td className="r">{g.palety ?? ''}</td>}<td /><td className="r">{nf(g.kg)} kg</td>
              </tr>}
            </tbody>
          ))}
          <tfoot><tr className="zk-razem">
            <td><Dw k="razem" j={j} /><b>{nf(u.qty)} szt.</b></td>{zPal && <td className="r">{u.palety ?? ''}</td>}<td /><td className="r">{nf(u.kg)} kg</td>
          </tr></tfoot>
        </table>}
        {u.wspolne && <p className="zk-przypis">* <Dw k="z_wspolna" j={j} /></p>}

        {towary.length > 0 && <section className="zk-towary">
          <h3><Dw k="z_towary" j={j} /></h3>
          {towary.map(t => <div key={t.id}><b>{t.nazwa}</b>{ceny
            ? <Kratki ile={`${nf(t.ilosc)} ${t.jednostka === 'szt' ? 'szt.' : t.jednostka}`} waluta={waluta} />
            : <b>{nf(t.ilosc)} {t.jednostka === 'szt' ? 'szt.' : t.jednostka}</b>}</div>)}
        </section>}
        {ceny && <div className="zk-cena-razem"><Dw k="z_suma" j={j} /><u /><span>{waluta}</span></div>}
        {o.notes && <section className="zk-uwagi"><h3><Dw k="p_uwagi" j={j} /></h3><p>{o.notes}</p></section>}
        {!osobno && rozpis}

        <footer className="zk-podpisy">
          <div><span>{wystawil || '\u00a0'}</span><small><Dw k="z_wystawil" j={j} /></small></div>
          <div><Dw k="z_potwierdzam" j={j} pod /></div>
        </footer>
      </div>
      {osobno && rozpis}
    </article>
  )
}
