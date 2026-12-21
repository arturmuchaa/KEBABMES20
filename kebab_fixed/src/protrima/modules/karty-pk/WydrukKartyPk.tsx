import React, { useEffect, useState } from 'react'
import { ZrodloKarty } from './ZrodloKarty'
import { createPortal } from 'react-dom'
import { Printer } from 'lucide-react'
import { Dialog } from '../../shell/context'
import { drukuj } from '@/lib/print'
import { DokumentNadzorowany, PolaDokumentu, Podpisy, Sekcja, Zgodnosc } from '../../druk/Nadzorowany'
import type { KartaPk, WierszKarty } from '@/lib/api'
import { dataPl, fmtIle, fmtKg } from './model'

const dostawy = (w: WierszKarty) => w.bezDostawy ? 'nie dotyczy' : w.rozpis.map(r => r.dfNo).join('; ') || '—'
/** Przy kilku dostawach — ile z której (kolumna Uwagi). */
const rozpisDostaw = (w: WierszKarty) => (w.rozpis.length > 1 ? w.rozpis.map(r => fmtIle(r.qty)).join(' + ') + ` ${w.unit}` : '')
const godz = (iso?: string | null) => (iso ? `${dataPl(iso)} ${iso.slice(11, 16)}` : '')

/** Wymagania z księgi HACCP (oPRP 2.5 Produkcja kebaba): −18 °C wewnątrz szyszki w ciągu 24 h mrożenia. */
const TEMP_MAX = -18
const MROZENIE_H = 24

/** Jedna karta oPRP 2.5.1 na A4 — wzór dokumentu nadzorowanego (zaakceptowany 19.12.2026). */
function JednaKarta({ k }: { k: KartaPk }) {
  const szkic = k.status !== 'zatwierdzona'
  const p = k.pola
  const kontrola: Array<{ parametr: string; wymaganie: string; wynik: string | null; ok: boolean | null | 'nd' }> = [
    { parametr: 'Temperatura na koniec mrożenia, wewnątrz szyszki', wymaganie: `≤ ${fmtIle(TEMP_MAX).replace('-', '−')} °C`,
      wynik: p.freezeTempC != null ? `${fmtIle(p.freezeTempC).replace('-', '−')} °C` : null, ok: p.freezeTempC != null ? p.freezeTempC <= TEMP_MAX : null },
    { parametr: 'Czas trwania zamrażania', wymaganie: `${MROZENIE_H} h od ostatniego wózka`,
      wynik: p.freezeHours != null ? `${fmtIle(p.freezeHours)} h` : null, ok: p.freezeHours != null ? p.freezeHours >= MROZENIE_H : null },
    { parametr: 'Ocena organoleptyczna po wychłodzeniu', wymaganie: 'zgodna z recepturą',
      wynik: p.organoleptic, ok: p.organoleptic ? p.organoleptic === 'zgodna' : null },
    { parametr: 'Strata produkcyjna', wymaganie: '', wynik: p.lossKg != null ? `${fmtKg(p.lossKg)} kg` : null, ok: 'nd' },
  ]
  const uwagi = [p.organolepticNote, p.notes, k.confirmNote ? `Wyjaśnienie rozbieżności przy zatwierdzeniu: ${k.confirmNote}` : null].filter(Boolean).join('\n')
  return (
    <DokumentNadzorowany aria={`Wydruk ${k.cardNo}`} tytul="Karta realizacji produkcji" podtytul="Księga HACCP, program oPRP 2.5 Produkcja kebaba"
      symbol="oPRP 2.5.1" znak={szkic ? 'SZKIC – niezatwierdzona' : undefined}
      stopka={`Karta realizacji produkcji ${k.cardNo}${k.revision > 1 ? `, rewizja ${k.revision}` : ''}. Zapis należy do dokumentacji systemu HACCP.`}>
      <PolaDokumentu pola={[
        { opis: 'Numer karty', wartosc: k.cardNo, szer: 22 }, { opis: 'Data produkcji', wartosc: dataPl(k.date), szer: 18 },
        { opis: 'Nazwa wyrobu', wartosc: k.recipe.name }, { opis: 'Realizowana ilość', wartosc: `${fmtKg(k.kgWyrobu)} kg`, szer: 20 },
      ]} />

      <Sekcja tytul="Surowiec mięsny" uwaga="numer dostawy = numer przyjęcia surowca" />
      <table className="dn-tabela" aria-label="Surowiec mięsny">
        <thead><tr><th style={{ width: '24%' }}>Partia surowca</th><th style={{ width: '20%' }}>Numer dostawy</th><th>Dostawca, partie dostawcy</th><th className="r" style={{ width: '12%' }}>kg</th></tr></thead>
        <tbody>{k.mieso.map(m => <tr key={`${m.grupa}-${m.wsad}`}>
          <td>{m.wsad}{m.materialName ? ` ${m.materialName}` : ''}</td>
          <td>{m.receptionNo ?? 'brak w przyjęciach'}{m.receivedDate ? ` z ${dataPl(m.receivedDate)}` : ''}</td>
          <td>{m.supplierName ?? '—'}{m.supplierBatches.length > 0 ? `, ${m.supplierBatches.length > 1 ? 'partie' : 'partia'} ${m.supplierBatches.map(b => b.no).join(', ')}` : ''}</td>
          <td className="r">{fmtKg(m.kg)}</td></tr>)}</tbody>
        <tfoot><tr><td colSpan={3}>Razem surowiec mięsny <ZrodloKarty zrodlo={k.zrodlo} czescBezSkanu={k.czescBezSkanu} ubytekProdukcjiKg={k.ubytekProdukcjiKg} /></td><td className="r">{fmtKg(k.kgMiesa)}</td></tr></tfoot>
      </table>

      <Sekcja tytul="Składniki i opakowania" uwaga="numer dostawy z dokumentu przyjęcia (DF)" />
      <table className="dn-tabela" aria-label="Składniki i opakowania">
        <thead><tr><th style={{ width: '34%' }}>Nazwa</th><th style={{ width: '22%' }}>Numer dostawy</th><th className="r" style={{ width: '11%' }}>Ilość</th><th style={{ width: '6%' }}>j.m.</th><th>Uwagi</th></tr></thead>
        <tbody>{[...k.skladniki, ...k.opakowania].map(w => <tr key={`${w.kind}-${w.itemRef}`}>
          <td>{w.name}</td><td>{dostawy(w)}</td><td className="r">{fmtKg(w.qty, w.unit === 'szt' ? 0 : 2)}</td><td>{w.unit}</td><td className="drobne">{rozpisDostaw(w)}</td></tr>)}</tbody>
      </table>

      <Sekcja tytul="Wyroby gotowe, numery partii i terminy przydatności" />
      <table className="dn-tabela" aria-label="Wyroby gotowe">
        <thead><tr><th style={{ width: '18%' }}>Numer partii</th><th>Wyrób</th><th style={{ width: '20%' }}>Przeznaczenie</th><th className="r" style={{ width: '9%' }}>szt</th><th className="r" style={{ width: '12%' }}>kg</th><th style={{ width: '16%' }}>Termin, mrożony</th></tr></thead>
        <tbody>{k.wyroby.map((w, i) => <tr key={i}>
          <td>{w.batchNo}</td><td>{w.productTypeName ?? '—'}{w.kgPerUnit ? ` ${fmtIle(w.kgPerUnit)} kg` : ''}</td><td>{w.clientName ?? 'magazyn'}</td>
          <td className="r">{fmtIle(w.szt)}</td><td className="r">{fmtKg(w.kg)}</td><td>{dataPl(w.tps)}</td></tr>)}</tbody>
      </table>

      <Sekcja tytul="Kontrola procesu" />
      <table className="dn-tabela dn-kontrola" aria-label="Kontrola procesu">
        <thead><tr><th>Parametr</th><th style={{ width: '22%' }}>Wymaganie</th><th className="c" style={{ width: '16%' }}>Wynik</th><th className="c" style={{ width: '15%' }}>Zgodność</th><th style={{ width: '17%' }}>Wykonał</th></tr></thead>
        <tbody>{kontrola.map(r => <tr key={r.parametr}>
          <td>{r.parametr}</td><td>{r.wymaganie}</td><td className="wynik">{r.wynik ?? ''}</td>
          <td className="c">{r.ok === 'nd' ? <span className="dn-blad">nie dotyczy</span> : <Zgodnosc ok={r.ok} />}</td>
          <td>{p.doneBy ?? ''}</td></tr>)}</tbody>
      </table>

      <Sekcja tytul="Uwagi i działania korygujące" />
      <div className="dn-pole-tekstu">{uwagi || 'Brak.'}</div>

      <Podpisy pola={[
        { opis: 'Wykonał (imię i nazwisko)', wartosc: p.doneBy ?? undefined },
        { opis: 'Zatwierdził (data, imię i nazwisko)', wartosc: szkic ? undefined : `${godz(k.confirmedAt)}, ${k.confirmedBy ?? ''}` },
      ]} />
    </DokumentNadzorowany>
  )
}

export function WydrukKartyPk({ karty }: { karty: KartaPk[] }) {
  return <>{karty.map(k => <JednaKarta key={k.cardId} k={k} />)}</>
}

/** Podgląd przed drukiem i druk przez okno druku (rodzaj „karta-pk” w rejestrze wydruków). */
export function WydrukKartDialog({ karty, onClose }: { karty: KartaPk[]; onClose: () => void }) {
  const [druk, setDruk] = useState(false)
  const tytul = karty.length === 1 ? `Karta ${karty[0].cardNo.replace(/\//g, '-')}` : `Karty produkcji ${karty[0]?.date ?? ''}`
  useEffect(() => {
    if (!druk) return
    const prev = document.title
    document.title = tytul
    const done = () => { setDruk(false); document.title = prev }
    const t = window.setTimeout(() => { void drukuj({ rodzaj: 'karta-pk', tytul }).finally(done) }, 60)
    return () => { window.clearTimeout(t); document.title = prev }
  }, [druk, tytul])
  return (
    <>
      <Dialog wide title={karty.length === 1 ? `Wydruk — ${karty[0].cardNo}` : `Wydruk — ${karty.length} karty`} icon={<Printer size={20} />} onClose={onClose}
        footer={<><span className="left muted">A4, jedna karta na stronę</span><button className="btn" onClick={onClose}>Zamknij</button>
          <button className="btn primary" data-autofocus onClick={() => setDruk(true)}><Printer size={15} />Drukuj</button></>}>
        <div className="doc-preview">{karty.map(k => <div key={k.cardId} className="doc-paper kp-papier"><WydrukKartyPk karty={[k]} /></div>)}</div>
      </Dialog>
      {druk && createPortal(<div className="print-sheet doc-print"><WydrukKartyPk karty={karty} /></div>, document.body)}
    </>
  )
}
