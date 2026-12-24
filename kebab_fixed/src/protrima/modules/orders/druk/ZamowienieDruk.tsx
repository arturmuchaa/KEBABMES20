import React, { useEffect, useMemo, useState } from 'react'
import { drukuj } from '@/lib/print'
import { createPortal } from 'react-dom'
import { Printer, FileDown } from 'lucide-react'
import { Dialog, useApp, type AppApi } from '../../../shell/context'
import { zapiszPdf } from '@/lib/druk/zapis'
import { zBase64 } from '@/lib/druk/base64'
import { useApi } from '@/hooks/useApi'
import { useAuth } from '@/features/auth/AuthContext'
import { clientOrdersApi, clientsApi, orderPalletsApi, settingsApi, type OrderPallet } from '@/lib/api'
import { RozpisPalet } from './RozpisPalet'
import type { ClientOrder } from '@/lib/mockApi'
import { logoDokumentu, type Firma } from '../../../zaklad/zaklad'

/** Liczba po polsku z odstępem tysięcy także dla 4 cyfr („1 600”, jak w całej aplikacji). */
const nf = (n: number, d = 0) => new Intl.NumberFormat('pl-PL', { minimumFractionDigits: d, maximumFractionDigits: d === 0 ? 3 : d }).format(n)
  .replace(/^(-?\d)(\d{3})(?=,|$)/, '$1 $2')
const dataPl = (iso?: string) => { if (!iso) return '—'; const [y, m, d] = iso.slice(0, 10).split('-'); return d && m && y ? `${d}.${m}.${y}` : iso }

interface Klient { id: string; name: string; displayName?: string; address?: string; postalCode?: string; city?: string; nip?: string; destName?: string; destAddress?: string; destCity?: string }

/** Pozycje dokumentu — DOKŁADNIE zapisane warianty i wagi (jak stary wydruk), masa liczona w gramach bez ogonów. */
export function pozycjeDokumentu(o: ClientOrder) {
  const rows = o.lines.map((l, i) => ({
    lp: i + 1, recipe: l.recipeName || l.productTypeName || 'Produkt', product: l.recipeName ? l.productTypeName : '',
    packaging: l.packagingName || '', kgPerUnit: l.kgPerUnit, qty: l.qty, kg: Math.round(l.qty * l.kgPerUnit * 1000) / 1000, notes: l.notes || '',
  }))
  return { rows, qty: rows.reduce((a, r) => a + r.qty, 0), kg: rows.reduce((a, r) => a + Math.round(r.kg * 1000), 0) / 1000 }
}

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
    palety={zPaletami && palety.length > 0 ? palety : undefined} /> : null
  return (
    <>
      <Dialog wide title={o ? `Zamówienie ${o.orderNo} — wydruk dla klienta` : 'Wydruk zamówienia'} icon={<Printer size={20} color="var(--accent)" />} onClose={onClose}
        footer={<>
          <span className="left" style={{ display: 'inline-flex', gap: 16, alignItems: 'center' }}>
            <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><input type="checkbox" className="cbx" checked={uwagiPoz} onChange={e => setUwagiPoz(e.target.checked)} />Uwagi przy pozycjach</label>
            <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}
              data-tip={palety.length ? 'Pod pozycjami, gdy się mieści — inaczej cała lista na następnej stronie' : 'Zamówienie nie ma jeszcze rozpisanych palet'}>
              <input type="checkbox" className="cbx" checked={zPaletami} disabled={!palety.length} onChange={e => setZPaletami(e.target.checked)} />Lista palet{palety.length ? ` (${palety.length})` : ''}</label>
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

export function DokumentZamowienia({ o, firma, klient, wystawil, uwagiPoz, palety }: { o: ClientOrder; firma: Firma; klient?: Klient; wystawil?: string; uwagiPoz: boolean; palety?: OrderPallet[] }) {
  const p = useMemo(() => pozycjeDokumentu(o), [o])
  const logo = logoDokumentu(firma)
  const dest = klient?.destName || klient?.destAddress
  return (
    <article className="doc-zam" aria-label="Zamówienie dla klienta">
      <header className="dz-head">
        <div className="dz-firm">
          {logo && <img src={logo} alt="" />}
          <div>
            <strong>{firma.name || 'Dane firmy nie zostały skonfigurowane'}</strong>
            {firma.address && <span>{firma.address}</span>}
            <span>{[firma.postalCode, firma.city].filter(Boolean).join(' ')}</span>
            <span>{[firma.nip && `NIP ${firma.nip}`, firma.vetNumber && `Wet. ${firma.vetNumber}`].filter(Boolean).join(' · ')}</span>
            <span>{[firma.phone, firma.email].filter(Boolean).join(' · ')}</span>
          </div>
        </div>
        <div className="dz-title">
          <span className="dz-kind">Zamówienie</span>
          <span className="dz-no">{o.orderNo}</span>
          <dl>
            <dt>Data zamówienia</dt><dd>{dataPl(o.orderDate)}</dd>
            <dt>Planowany wyjazd</dt><dd>{o.deliveryDate ? dataPl(o.deliveryDate) : 'do uzgodnienia'}</dd>
          </dl>
        </div>
      </header>

      <section className="dz-parties">
        <div><h3>Odbiorca</h3>
          <strong>{klient?.name || o.clientName}</strong>
          {klient?.address && <span>{klient.address}</span>}
          <span>{[klient?.postalCode, klient?.city].filter(Boolean).join(' ')}</span>
          {klient?.nip && <span>NIP / VAT: {klient.nip}</span>}
        </div>
        <div><h3>Miejsce dostawy</h3>
          {dest ? <><strong>{klient?.destName || klient?.name}</strong><span>{klient?.destAddress}</span><span>{klient?.destCity}</span></>
            : <><strong>{klient?.name || o.clientName}</strong><span>adres odbiorcy</span></>}
        </div>
      </section>

      <table className="dz-tbl">
        <thead><tr><th className="c-lp">Lp.</th><th>Produkt</th><th>Opakowanie</th><th className="r">Ilość</th><th className="r">Waga sztuki</th><th className="r">Masa</th></tr></thead>
        <tbody>{p.rows.map(r => (
          <tr key={r.lp}>
            <td className="c-lp">{r.lp}</td>
            <td><b>{r.recipe}</b>{r.product && <small>{r.product}</small>}{uwagiPoz && r.notes && <small className="dz-note">{r.notes}</small>}</td>
            <td>{r.packaging || '—'}</td>
            <td className="r"><b>{nf(r.qty)}</b> szt.</td>
            <td className="r">× {nf(r.kgPerUnit)} kg</td>
            <td className="r">{nf(r.kg)} kg</td>
          </tr>
        ))}{(o.towary ?? []).map((t, i) => (
          <tr key={t.id}>
            <td className="c-lp">{p.rows.length + i + 1}</td><td><b>{t.nazwa}</b></td><td>—</td>
            <td className="r"><b>{nf(t.ilosc)}</b> {t.jednostka === 'szt' ? 'szt.' : t.jednostka}</td><td className="r">—</td><td className="r">—</td>
          </tr>
        ))}</tbody>
      </table>

      <section className="dz-sum">
        <div className="dz-notes">{o.notes ? <><h3>Uwagi</h3><p>{o.notes}</p></> : null}</div>
        <dl className="dz-totals">
          <dt>Pozycji</dt><dd>{p.rows.length + (o.towary?.length ?? 0)}</dd>
          <dt>{o.towary?.length ? 'Sztuk kebabu' : 'Łącznie sztuk'}</dt><dd>{nf(p.qty)}</dd>
          <dt className="big">{o.towary?.length ? 'Masa kebabu' : 'Łączna masa'}</dt><dd className="big">{nf(p.kg)} kg</dd>
        </dl>
      </section>

      <footer className="dz-foot">
        <div className="dz-sign"><span>{wystawil || ' '}</span><small>wystawił(a)</small></div>
        <div className="dz-sign"><span> </span><small>potwierdzenie odbiorcy</small></div>
        <p>Dokument wygenerowany {new Date().toLocaleDateString('pl-PL')} · {firma.name ?? ''} · Zamówienie {o.orderNo}</p>
      </footer>
      {palety && palety.length > 0 && <RozpisPalet o={o} pallets={palety} dlaKlienta />}
    </article>
  )
}
