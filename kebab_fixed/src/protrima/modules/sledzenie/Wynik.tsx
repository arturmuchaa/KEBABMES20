import React from 'react'
import { AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2 } from 'lucide-react'
import type { SledzenieWynik } from '@/lib/api'
import { dataPl, fmtIle, fmtKg } from '../karty-pk/model'

const ROD: Record<string, string> = {
  partia_wyrobu: 'Partia wyrobu', wsad: 'Partia surowca', przyjecie: 'Przyjęcie surowca', partia_dostawcy: 'Partia dostawcy',
  dostawa_df: 'Dostawa DF', karta_pk: 'Karta produkcji', hdi: 'HDI', wydanie: 'Dokument wydania',
}
export const nazwaRodzaju = (t: string) => ROD[t] ?? t

export function Bilans({ w }: { w: SledzenieWynik }) {
  const b = w.doPrzodu.bilans
  return (
    <section className="sl-bilans" aria-label="Bilans ilości">
      <div className="sl-bilans-liczby">
        <div><span className="k">Wyprodukowano</span><span className="v">{fmtIle(b.wyprodukowanoSzt)} szt</span><small>{fmtKg(b.wyprodukowanoKg)} kg</small></div>
        <span className="sl-op">=</span>
        <div><span className="k">Wysłano</span><span className="v">{fmtIle(b.wyslanoSzt)} szt</span></div>
        <span className="sl-op">+</span>
        <div><span className="k">W mroźni</span><span className="v">{fmtIle(b.wMrozniSzt)} szt</span></div>
        {b.roznicaSzt !== 0 && <><span className="sl-op">+</span><div className="crit-ink"><span className="k">Różnica</span><span className="v">{fmtIle(b.roznicaSzt)} szt</span></div></>}
        <div className="sl-bilans-hdi"><span className="k">Na dokumentach HDI</span><span className="v">{fmtIle(b.naHdiSzt)} szt</span><small>{fmtKg(b.naHdiKg)} kg</small></div>
      </div>
      <div className="sl-uwagi">
        {b.roznicaSzt === 0 && b.wydanoBezHdiSzt === 0 && b.hdiMinusWyslaneSzt <= 0 &&
          <div className="sl-uwaga ok"><CheckCircle2 size={15} />Ilości się zgadzają — zakład rozlicza się z całej partii.</div>}
        {b.wydanoBezHdiSzt > 0 && <div className="sl-uwaga warn"><AlertTriangle size={15} />{fmtIle(b.wydanoBezHdiSzt)} szt wydano bez HDI — odbiorcy są na liście z oznaczeniem „bez HDI”.</div>}
        {b.hdiMinusWyslaneSzt > 0 && <div className="sl-uwaga info"><AlertTriangle size={15} />{fmtIle(b.hdiMinusWyslaneSzt)} szt jest już na HDI, ale jeszcze nie wyjechało (czeka w mroźni).</div>}
        {b.roznicaSzt !== 0 && <div className="sl-uwaga crit"><AlertTriangle size={15} />Wyprodukowano inaczej, niż wysłano i jest w mroźni — różnica {fmtIle(b.roznicaSzt)} szt do wyjaśnienia.</div>}
      </div>
    </section>
  )
}

export function Wynik({ w }: { w: SledzenieWynik }) {
  const { surowiec, karty } = w.wstecz
  const { partie, klienci } = w.doPrzodu
  return (
    <div className="sl-wynik" aria-label="Wynik śledzenia">
      <header className="sl-naglowek">
        <div><span className="sl-rodzaj">{nazwaRodzaju(w.start.typ)}</span><h2>{w.start.klucz}</h2><div className="faint">{w.start.opis}</div></div>
        <span className="faint sl-czas">odpowiedź w {fmtIle(Math.round(w.czasMs / 10) / 100)} s</span>
      </header>
      <Bilans w={w} />
      <div className="sl-kolumny">
        <section className="sl-kol" aria-label="Wstecz">
          <h3><ArrowLeft size={15} />Wstecz — skąd</h3>
          {surowiec.length === 0 && <p className="faint">Brak powiązanego surowca.</p>}
          {surowiec.map(s => (
            <article key={s.wsad} className={`sl-karta${s.znaleziona ? '' : ' brak'}`}>
              <div className="sl-k1"><b>Partia surowca {s.wsad}</b><span className="faint">{s.material ?? ''}</span></div>
              {s.znaleziona ? <>
                <div>Przyjęcie <b>{s.receptionNo ?? '—'}</b> · {dataPl(s.receivedDate)}{s.documentNo ? ` · dok. ${s.documentNo}` : ''}</div>
                <div>{s.supplier ?? '—'}</div>
                {s.supplierBatches.length > 0 && <div className="sub">Partie dostawcy: {s.supplierBatches.map(b => `${b.no}${b.slaughterDate ? ` (ubój ${dataPl(b.slaughterDate)})` : ''}`).join(', ')}</div>}
                {s.rozbior.dni.length > 0 && <div className="sub">Rozbiór: {s.rozbior.dni.map(d => `${dataPl(d.date)} ${fmtKg(d.kg)} kg`).join(', ')}</div>}
              </> : <div className="crit-ink">Brak w przyjęciach</div>}
            </article>
          ))}
          {karty.map(k => (
            <article key={`${k.date}-${k.recipeId}`} className="sl-karta">
              <div className="sl-k1"><b>{k.cardNo ?? 'Karta nieotwarta'}</b><span className="faint">{k.recipe} · {dataPl(k.date)}</span></div>
              {k.status === 'zatwierdzona'
                ? <ul className="sl-dostawy">{k.dostawy.map((d, i) => <li key={i}>{d.name} <b>{d.dfNo}</b> <span className="sub">{fmtIle(d.qty)} {d.unit}</span></li>)}</ul>
                : <div className="warn-ink">{k.status === 'szkic' ? 'Karta niezatwierdzona — dostawy przypraw i opakowań jeszcze nie przypisane.' : 'Brak karty realizacji produkcji.'}</div>}
            </article>
          ))}
        </section>
        <section className="sl-kol sl-srodek" aria-label="Partie wyrobu">
          <h3>Partie wyrobu</h3>
          {partie.length === 0 && <p className="faint">Brak wyrobów z tej partii.</p>}
          {partie.map(p => (
            <article key={p.batchNo} className="sl-karta">
              <div className="sl-k1"><b className="tnum">{p.batchNo}</b><span className="faint">{p.recipe ?? ''}</span></div>
              <div>{dataPl(p.producedDate)} · <b>{fmtIle(p.szt)} szt</b> · {fmtKg(p.kg)} kg</div>
              <div className="sub">wysłano {fmtIle(p.wyslanoSzt)} · w mroźni {fmtIle(p.wMrozniSzt)}</div>
            </article>
          ))}
        </section>
        <section className="sl-kol" aria-label="Do przodu">
          <h3>Do przodu — dokąd<ArrowRight size={15} /></h3>
          {partie.every(p => p.hdi.length === 0 && p.wydania.length === 0) && <p className="faint">Nic nie wysłano.</p>}
          {partie.filter(p => p.hdi.length || p.wydania.length).map(p => (
            <article key={p.batchNo} className="sl-karta">
              <div className="sl-k1"><b className="tnum">{p.batchNo}</b></div>
              <ul className="sl-dokumenty">
                {p.hdi.map(h => <li key={h.number} className={h.wariant ? 'sl-pominiete' : ''}>
                  HDI <b>{h.number}</b> · {h.client} · {dataPl(h.dateIso)} · {fmtIle(h.szt)} szt{h.powod && <span className="sub"> — {h.powod}</span>}</li>)}
                {p.wydania.map(d => <li key={d.number} className="sub">{d.number} · {dataPl(d.date)} · {fmtIle(d.szt)} szt</li>)}
              </ul>
            </article>
          ))}
        </section>
      </div>
      <section aria-label="Odbiorcy">
        <h3>Odbiorcy ({klienci.length})</h3>
        {klienci.length === 0 ? <p className="faint">Brak odbiorców — nic nie wyjechało.</p> : (
          <div className="box"><table className="tbl sl-tbl">
            <thead><tr><th>Odbiorca</th><th className="hide-s">Adres</th><th>Kontakt</th><th>Dokumenty</th><th className="num">szt</th><th className="num">kg</th></tr></thead>
            <tbody>{klienci.map(k => (
              <tr key={k.clientId ?? k.name}>
                <td><b>{k.name}</b>{k.bezHdi && <span className="tag warn sl-bez">bez HDI</span>}</td>
                <td className="hide-s">{k.address ?? <span className="faint">—</span>}</td>
                <td>{[k.contact, k.phone, k.email].filter(Boolean).map((x, i) => <div key={i}>{x}</div>)}{!k.phone && !k.email && <span className="faint">brak kontaktu</span>}</td>
                <td>{k.dokumenty.join(', ')}</td>
                <td className="num tnum"><b>{fmtIle(k.szt)}</b></td>
                <td className="num tnum">{fmtKg(k.kg)}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </section>
    </div>
  )
}
