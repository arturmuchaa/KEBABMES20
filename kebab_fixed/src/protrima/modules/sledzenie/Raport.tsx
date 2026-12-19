import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Printer } from 'lucide-react'
import { Dialog } from '../../shell/context'
import { drukuj } from '@/lib/print'
import { DokumentNadzorowany, PolaDokumentu, Podpisy, Sekcja } from '../../druk/Nadzorowany'
import type { SledzenieWynik } from '@/lib/api'
import { dataPl, fmtIle, fmtKg } from '../karty-pk/model'
import { nazwaRodzaju } from './Wynik'

/** Raport identyfikowalności dla PLW / audytu: wstecz, do przodu, bilans, odbiorcy z kontaktem. Wzór dokumentu nadzorowanego. */
export function RaportIdentyfikowalnosci({ w }: { w: SledzenieWynik }) {
  const b = w.doPrzodu.bilans
  return (
    <DokumentNadzorowany aria="Raport identyfikowalności" tytul="Raport identyfikowalności" podtytul="Księga HACCP, oPRP 2.6 Identyfikacja; rozporządzenie (WE) 178/2002 art. 18"
      symbol="oPRP 2.6" stopka={`Raport identyfikowalności ${w.start.klucz}. Zapis należy do dokumentacji systemu HACCP.`}>
      <PolaDokumentu pola={[
        { opis: 'Szukano', wartosc: nazwaRodzaju(w.start.typ), szer: 26 }, { opis: 'Numer', wartosc: w.start.klucz },
        { opis: 'Wyprodukowano', wartosc: `${fmtIle(b.wyprodukowanoSzt)} szt, ${fmtKg(b.wyprodukowanoKg)} kg`, szer: 26 },
      ]} />

      <Sekcja tytul="Bilans ilości" />
      <table className="dn-tabela" aria-label="Bilans ilości">
        <thead><tr><th>Wysłano</th><th>W mroźni</th><th>Na dokumentach HDI</th><th>Wydano bez HDI</th><th>Różnica</th></tr></thead>
        <tbody><tr><td className="r">{fmtIle(b.wyslanoSzt)} szt</td><td className="r">{fmtIle(b.wMrozniSzt)} szt</td>
          <td className="r">{fmtIle(b.naHdiSzt)} szt, {fmtKg(b.naHdiKg)} kg</td><td className="r">{fmtIle(b.wydanoBezHdiSzt)} szt</td><td className="r">{fmtIle(b.roznicaSzt)} szt</td></tr></tbody>
      </table>
      {b.wydanoBezHdiSzt > 0 && <div className="dn-pole-tekstu" style={{ minHeight: 0, marginTop: 6 }}>Uwaga: {fmtIle(b.wydanoBezHdiSzt)} szt wydano bez HDI — odbiorcy oznaczeni w tabeli Odbiorcy.</div>}

      <Sekcja tytul="Wstecz: pochodzenie surowca" uwaga="numer dostawy = numer przyjęcia surowca" />
      <table className="dn-tabela" aria-label="Pochodzenie surowca">
        <thead><tr><th style={{ width: '20%' }}>Partia surowca</th><th style={{ width: '24%' }}>Przyjęcie</th><th>Dostawca, partie dostawcy</th><th className="r" style={{ width: '12%' }}>Rozbiór kg</th></tr></thead>
        <tbody>{w.wstecz.surowiec.map(s => <tr key={s.wsad}>
          <td>{s.wsad}{s.material ? ` ${s.material}` : ''}</td>
          <td>{s.receptionNo ?? 'brak w przyjęciach'}{s.receivedDate ? ` z ${dataPl(s.receivedDate)}` : ''}{s.documentNo ? `, ${s.documentNo}` : ''}</td>
          <td>{s.supplier ?? '—'}{s.supplierBatches.length > 0 ? `, ${s.supplierBatches.map(x => `${x.no}${x.slaughterDate ? ` (ubój ${dataPl(x.slaughterDate)})` : ''}`).join(', ')}` : ''}</td>
          <td className="r">{fmtKg(s.rozbior.kgMiesa)}</td></tr>)}</tbody>
      </table>
      {w.wstecz.karty.length > 0 && <table className="dn-tabela" aria-label="Karty realizacji produkcji" style={{ marginTop: 6 }}>
        <thead><tr><th style={{ width: '30%' }}>Karta realizacji produkcji</th><th>Przyprawy i opakowania, numer dostawy</th></tr></thead>
        <tbody>{w.wstecz.karty.map(k => <tr key={`${k.date}-${k.recipeId}`}>
          <td>{k.cardNo ?? '—'}, {k.recipe}, {dataPl(k.date)}</td>
          <td>{k.status === 'zatwierdzona' ? k.dostawy.map(d => `${d.name}: ${d.dfNo}`).join('; ') : k.status === 'szkic' ? 'karta niezatwierdzona' : 'brak karty'}</td></tr>)}</tbody>
      </table>}

      <Sekcja tytul="Do przodu: partie i dokumenty" />
      <table className="dn-tabela" aria-label="Partie i dokumenty">
        <thead><tr><th style={{ width: '26%' }}>Partia wyrobu</th><th className="r" style={{ width: '8%' }}>szt</th><th className="r" style={{ width: '11%' }}>kg</th><th>Dokumenty (HDI, wydania)</th></tr></thead>
        <tbody>{w.doPrzodu.partie.map(p => <tr key={p.batchNo}>
          <td>{p.batchNo}{p.recipe ? `, ${p.recipe}` : ''}, {dataPl(p.producedDate)}</td>
          <td className="r">{fmtIle(p.szt)}</td><td className="r">{fmtKg(p.kg)}</td>
          <td>{[...p.hdi.filter(h => !h.wariant).map(h => `HDI ${h.number} ${h.client} ${fmtIle(h.szt)} szt`), ...p.wydania.map(d => `${d.number} ${fmtIle(d.szt)} szt`)].join('; ') || '—'}</td></tr>)}</tbody>
      </table>

      <Sekcja tytul="Odbiorcy" />
      <table className="dn-tabela" aria-label="Odbiorcy">
        <thead><tr><th style={{ width: '26%' }}>Odbiorca, dokumenty</th><th>Adres</th><th style={{ width: '24%' }}>Kontakt</th><th className="r" style={{ width: '8%' }}>szt</th><th className="r" style={{ width: '10%' }}>kg</th></tr></thead>
        <tbody>{w.doPrzodu.klienci.map(k => <tr key={k.clientId ?? k.name}>
          <td><b>{k.name}</b>{k.bezHdi && <b> (bez HDI)</b>}<div className="drobne">{k.dokumenty.join(', ')}</div></td>
          <td>{k.address ?? '—'}</td><td>{[k.contact, k.phone, k.email].filter(Boolean).join(', ') || '—'}</td>
          <td className="r">{fmtIle(k.szt)}</td><td className="r">{fmtKg(k.kg)}</td></tr>)}</tbody>
      </table>

      <Podpisy pola={[{ opis: 'Sporządził (data, imię i nazwisko)' }, { opis: 'Zatwierdził (data, imię i nazwisko)' }]} />
    </DokumentNadzorowany>
  )
}

export function RaportDialog({ w, onClose }: { w: SledzenieWynik; onClose: () => void }) {
  const [druk, setDruk] = useState(false)
  const tytul = `Raport identyfikowalnosci ${w.start.klucz.replace(/[/ ]/g, '-')}`
  useEffect(() => {
    if (!druk) return
    const prev = document.title
    document.title = tytul
    const done = () => { setDruk(false); document.title = prev }
    const t = window.setTimeout(() => { void drukuj({ rodzaj: 'raport-sledzenia', tytul }).finally(done) }, 60)
    return () => { window.clearTimeout(t); document.title = prev }
  }, [druk, tytul])
  return (
    <>
      <Dialog wide title={`Raport identyfikowalności — ${w.start.klucz}`} icon={<Printer size={20} />} onClose={onClose}
        footer={<><span className="left muted">A4 · dla PLW i audytu</span><button className="btn" onClick={onClose}>Zamknij</button>
          <button className="btn primary" data-autofocus onClick={() => setDruk(true)}><Printer size={15} />Drukuj</button></>}>
        <div className="doc-preview"><div className="doc-paper"><RaportIdentyfikowalnosci w={w} /></div></div>
      </Dialog>
      {druk && createPortal(<div className="print-sheet doc-print"><RaportIdentyfikowalnosci w={w} /></div>, document.body)}
    </>
  )
}
