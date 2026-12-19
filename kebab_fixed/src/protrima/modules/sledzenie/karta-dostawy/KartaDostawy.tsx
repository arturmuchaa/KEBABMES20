import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Printer } from 'lucide-react'
import '@fontsource/fira-sans/latin-400.css'
import '@fontsource/fira-sans/latin-ext-400.css'
import '@fontsource/fira-sans/latin-600.css'
import '@fontsource/fira-sans/latin-ext-600.css'
import '@fontsource/fira-sans/latin-700.css'
import '@fontsource/fira-sans/latin-ext-700.css'
import '@fontsource/archivo/latin-700.css'
import '@fontsource/archivo/latin-ext-700.css'
import { Dialog } from '../../../shell/context'
import { drukuj } from '@/lib/print'
import { useFirma } from '../../../zaklad/firma'
import { logoDokumentu } from '../../../zaklad/zaklad'
import type { KartaDostawy, KdPartia } from '@/lib/api'
import { dataPl, fmtIle, fmtKg } from '../../karty-pk/model'
import { Schemat } from './Schemat'
import './karta-dostawy.css'

const kg = (n: number) => fmtKg(n)
const pr = (a: number, b: number) => (b ? fmtKg(a / b * 100) : '—')
const godz = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }) : '')

function Naglowek() {
  const firma = useFirma()
  const logo = logoDokumentu(firma)
  return (
    <div className="kd-gl">
      {logo ? <img src={logo} alt={firma?.name ?? ''} /> : <b>{firma?.name}</b>}
      <div className="kd-firma">{firma?.name}{firma?.address ? ` · ${firma.address}, ${[firma.postalCode, firma.city].filter(Boolean).join(' ')}` : ''}<br />
        Weterynaryjny nr identyfikacyjny {firma?.vetNumber ?? '—'}<br />oPRP 2.6.1 · Karta identyfikowalności dostawy · edycja 1</div>
    </div>
  )
}
function Stopka({ k, s, n, wydruk }: { k: KartaDostawy; s: number; n: number; wydruk: string }) {
  return <div className="kd-stopka"><span>Karta identyfikowalności dostawy {k.dostawa.nr} · wydruk z PROTRIMA {wydruk}</span><span>strona {s} z {n}</span></div>
}

function Strona1({ k, n, wydruk }: { k: KartaDostawy; n: number; wydruk: string }) {
  const d = k.dostawa
  const kon = d.kontrola
  const przyjeto = k.partie.reduce((a, p) => a + p.kg, 0)
  return (
    <section className="kd-a4" aria-label="Strona 1">
      <Naglowek />
      <h1>Karta identyfikowalności dostawy {d.nr}</h1>
      <div className="kd-pod">{d.surowiec ?? ''} · przyjęto <b>{dataPl(d.data)}</b> · dostawca <b>{d.dostawca}</b>{d.adres ? `, ${d.adres}` : ''}{d.wni ? `, ${d.wni}` : ''}</div>
      <h2>Przebieg dostawy <small>od przyjęcia do odbiorcy · szczegóły każdej partii na kolejnych stronach</small></h2>
      <div className="kd-schemat"><Schemat k={k} />
        <div className="kd-legenda"><span><i style={{ borderColor: '#1d1412' }} />podział surowca</span><span><i style={{ borderColor: '#d4562a' }} />przebieg z zapisem</span>
          <span><i className="p" style={{ borderColor: '#6b7077' }} />brak zapisu</span><span><i style={{ borderColor: '#b00020' }} />wydano bez ważnego HDI</span>
          {k.partie.some(p => p.produkcja.some(w => w.wspolnieZ.length)) && <span>* wyrób wspólny z inną partią</span>}</div></div>
      <div className="kd-dwie">
        <div><h2>Przyjęcie {d.nr}</h2>
          <table><tbody>
            <tr><td className="kd-sz" style={{ width: '26mm' }}>Dokumenty</td><td>{d.dokument ?? '—'}{d.hdi ? ` · HDI dostawcy ${d.hdi}` : ''}</td></tr>
            <tr><td className="kd-sz">Kontrola</td><td>{kon ? `komora ${fmtIle(kon.tempKomory ?? 0)} °C · mięso ${fmtIle(kon.tempMiesa ?? 0)} °C · wygląd ${kon.wygladZgodny ? 'zgodny' : 'niezgodny'} · masa ${kon.masaZgodna ? 'zgodna' : 'niezgodna'} · ${kon.przyjeto ? 'przyjęto' : 'NIE przyjęto'}` : <span className="kd-cz">brak zapisu kontroli</span>}</td></tr>
          </tbody></table>
          <h2>Bilans dostawy</h2>
          <table><thead><tr><th>Podział na partie</th><th className="kd-num">kg</th><th className="kd-num">udział</th></tr></thead><tbody>
            {k.partie.map(p => <tr key={p.nr}><td>Partia {p.nr}</td><td className="kd-num">{kg(p.kg)}</td><td className="kd-num">{pr(p.kg, przyjeto)} %</td></tr>)}
            <tr className="kd-razem"><td>Razem przyjęto</td><td className="kd-num">{kg(przyjeto)}</td><td className="kd-num">100,0 %</td></tr>
          </tbody></table>
          {d.kgDok != null && <div className={`kd-uwagi ${Math.abs(d.kgDok - przyjeto) > 0.05 ? 'kd-cz' : 'kd-sz'}`}>{Math.abs(d.kgDok - przyjeto) > 0.05
            ? `Dokument dostawcy: ${kg(d.kgDok)} kg — różnica ${kg(d.kgDok - przyjeto)} kg.` : `Zgodnie z dokumentem dostawcy (${kg(d.kgDok)} kg).`}</div>}
        </div>
        <div><h2>Partie dostawcy w partiach surowca</h2>
          <table><thead><tr><th>Partia</th><th>Partia dostawcy</th><th>Ubój</th><th>TPS</th><th className="kd-num">kg</th></tr></thead><tbody>
            {k.partie.map(p => <React.Fragment key={p.nr}>
              {p.dostawcy.map((s, i) => <tr key={s.nr}><td>{i === 0 ? <b>{p.nr}</b> : ''}</td><td>{s.nr}</td><td>{dataPl(s.uboj).slice(0, 5)}</td><td>{dataPl(s.tps).slice(0, 5)}</td><td className="kd-num">{kg(s.kg)}</td></tr>)}
              <tr><td /><td className="kd-sz" colSpan={3}>razem partia {p.nr}</td><td className="kd-num"><b>{kg(p.kg)}</b></td></tr>
            </React.Fragment>)}
          </tbody></table></div>
      </div>
      <div className="kd-panel"><div>Przyjęto<b>{kg(k.sumy.przyjeto)} kg</b></div><div>Mięso z/s<b>{kg(k.sumy.mieso)} kg</b></div>
        <div>Wyprodukowano<b>{fmtIle(k.sumy.wyprodukowanoSzt)} szt</b></div><div>Wysłano<b>{fmtIle(k.sumy.wyslanoSzt)} szt</b></div><div>W mroźni<b>{fmtIle(k.sumy.wMrozniSzt)} szt</b></div></div>
      <Stopka k={k} s={1} n={n} wydruk={wydruk} />
    </section>
  )
}

function StronaPartii({ k, p, s, n, wydruk }: { k: KartaDostawy; p: KdPartia; s: number; n: number; wydruk: string }) {
  const r = p.rozbior
  const b = p.bilans
  return (
    <section className="kd-a4 kd-partia" aria-label={`Partia ${p.nr}`}>
      <Naglowek />
      <h1>Partia {p.nr} <span className="kd-h1s">· {kg(p.kg)} kg z dostawy {k.dostawa.nr}</span></h1>

      <div className="kd-etap"><b>1. Rozbiór</b><span>{r.dni.map(d => dataPl(d.data)).join(', ') || 'brak zapisu'}</span></div>
      <div className="kd-dwie">
        <div>
          <table><thead><tr><th>Dzień</th><th className="kd-num">ćwiartka kg</th><th className="kd-num">mięso kg</th></tr></thead>
            <tbody>{r.dni.map(d => <tr key={d.data}><td>{dataPl(d.data)}</td><td className="kd-num">{kg(d.cwiartka)}</td><td className="kd-num">{kg(d.mieso)}</td></tr>)}</tbody></table>
          {Math.abs(r.roznicaPrzyjecie) > 0.05 && <div className="kd-uwagi kd-cz">Do rozbioru zważono {kg(r.zwazono)} kg — {kg(Math.abs(r.roznicaPrzyjecie))} kg {r.roznicaPrzyjecie > 0 ? 'mniej' : 'więcej'} niż przyjęto do partii.</div>}
          <table style={{ marginTop: '2mm' }}><thead><tr><th>Frakcja</th><th className="kd-num">kg</th><th className="kd-num">%</th></tr></thead><tbody>
            <tr><td>Mięso z/s</td><td className="kd-num">{kg(r.mieso)}</td><td className="kd-num">{pr(r.mieso, r.zwazono)}</td></tr>
            <tr><td>Grzbiety</td><td className="kd-num">{kg(r.grzbiety)}</td><td className="kd-num">{pr(r.grzbiety, r.zwazono)}</td></tr>
            <tr><td>Kości</td><td className="kd-num">{kg(r.kosci)}</td><td className="kd-num">{pr(r.kosci, r.zwazono)}</td></tr>
            <tr><td>{r.ubytek >= 0 ? 'Ubytek' : <span className="kd-cz">Nadwyżka — frakcje ważą więcej niż partia</span>}</td><td className={`kd-num${r.ubytek < 0 ? ' kd-cz' : ''}`}>{kg(Math.abs(r.ubytek))}</td><td className="kd-num">{pr(Math.abs(r.ubytek), r.zwazono)}</td></tr>
            <tr className="kd-razem"><td>Razem</td><td className="kd-num">{kg(r.zwazono)}</td><td className="kd-num">100,0</td></tr>
          </tbody></table>
        </div>
        <div>
          <table><thead><tr><th>Produkt uboczny</th><th className="kd-num">kg</th><th>Dokument</th><th>Odbiorca</th></tr></thead><tbody>
            {p.uboczne.length === 0 && <tr><td colSpan={4} className="kd-sz">brak wydań produktów ubocznych</td></tr>}
            {p.uboczne.map((u, i) => <tr key={i}><td>{u.rodzaj}</td><td className="kd-num">{kg(u.kg)}</td><td>{u.dokument}, {dataPl(u.data).slice(0, 5)}</td><td>{u.odbiorca}</td></tr>)}
          </tbody></table>
          <div className="kd-pod2">Palety mięsa po rozbiorze</div>
          {p.paletyMiesa.length
            ? <div className="kd-palety">{p.paletyMiesa.length} palet · {kg(p.paletyMiesa.reduce((a, x) => a + x.kg, 0))} kg — {p.paletyMiesa.map(x => `${x.nr.replace(/^PAL\//, '')}${x.wsad ? ` → wsad ${x.wsad}` : ''}`).join(', ')}</div>
            : <div className="kd-sz kd-uwagi">brak zapisu palet</div>}
        </div>
      </div>

      <div className="kd-etap"><b>2. Masowanie</b><span>{p.masowanie.length ? (p.masowanie[0].zrodlo === 'wsad' ? 'wsady z mieszalni' : 'zapis z tabletu masowania') : 'brak zapisu'}</span></div>
      {p.masowanie.length === 0 && <div className="kd-brak">Brak zapisu masowania w systemie — nie wiadomo, kiedy i na jaką recepturę mięso tej partii trafiło do masowni. Powiązanie z wyrobem wynika tylko z numeru partii na etykiecie.</div>}
      {p.masowanie.map((m, i) => (
        <div className="kd-dwie" key={i} style={{ marginBottom: '1.5mm' }}>
          <div><table><tbody>
            <tr><td className="kd-sz" style={{ width: '30mm' }}>Zlecenie</td><td><b>{m.zlecenie}</b></td></tr>
            <tr><td className="kd-sz">Masowanie</td><td>{dataPl(m.data)}{m.start ? `, ${godz(m.start)}–${godz(m.koniec)}` : ''}</td></tr>
            <tr><td className="kd-sz">Receptura</td><td>{m.receptura}</td></tr>
            <tr><td className="kd-sz">Mięso z partii {p.nr}</td><td>{kg(m.kgZPartii)} kg{m.kgMiesa > m.kgZPartii ? ` (wsad razem ${kg(m.kgMiesa)} kg)` : ''}{m.wodaL ? ` · woda ${fmtIle(m.wodaL)} L` : ''}</td></tr>
            <tr><td className="kd-sz">Mięso przyprawione</td><td><b>partia M {m.partiaM}</b> — {kg(m.kgM)} kg{m.paletyM.length ? ` · palety ${m.paletyM.map(x => x.nr).join(', ')}` : ''}</td></tr>
          </tbody></table></div>
          <div><table><thead><tr><th>Przyprawy i dodatki</th><th className="kd-num">ilość</th><th>dostawa DF</th></tr></thead><tbody>
            {m.przyprawy.map(x => <tr key={x.nazwa}><td>{x.nazwa}{x.odwazono && <span className="kd-sz"> · odważono</span>}</td><td className="kd-num">{fmtKg(x.ilosc, x.jednostka === 'L' ? 0 : 1)} {x.jednostka}</td><td>{x.dostawaDf ?? <span className="kd-sz">—</span>}</td></tr>)}
          </tbody></table>
            {m.przyprawy.some(x => !x.dostawaDf) && <div className="kd-uwagi kd-sz">„—” — brak zatwierdzonej karty realizacji produkcji 2.5.1 z numerem dostawy.</div>}
            {m.przyprawy.some(x => !x.odwazono) && <div className="kd-uwagi kd-sz">Ilości bez dopisku „odważono” wyliczone z receptury.</div>}</div>
        </div>
      ))}

      <div className="kd-etap"><b>3. Produkcja</b><span>{[...new Set(p.produkcja.map(w => dataPl(w.data)))].join(', ') || 'brak wyrobów'}</span></div>
      <table><thead><tr><th>Data</th><th>Wyrób</th><th>Partia wyrobu</th><th>Z masowania</th><th className="kd-num">szt</th><th className="kd-num">kg</th><th>TPS</th></tr></thead><tbody>
        {p.produkcja.map((w, i) => <tr key={i}><td>{dataPl(w.data).slice(0, 5)}</td><td>{w.receptura}{w.wyrob ? <span className="kd-sz"> · {w.wyrob}</span> : ''}</td><td><b>{w.partia}</b></td>
          <td>{w.zMasowania ?? (w.wspolnieZ.length ? `wspólnie z partią ${w.wspolnieZ.join(', ')}` : <span className="kd-sz">bez zapisu</span>)}</td>
          <td className="kd-num">{fmtIle(w.szt)}</td><td className="kd-num">{kg(w.kg)}</td><td>{dataPl(w.tps)}</td></tr>)}
      </tbody></table>

      <div className="kd-etap"><b>4. Odbiorcy</b><span>wysłano {fmtIle(p.wyprodukowanoSzt - p.wMrozniSzt)} szt · w mroźni {fmtIle(p.wMrozniSzt)} szt</span></div>
      <table><thead><tr><th>Odbiorca</th><th>Partia wyrobu</th><th>Dokument</th><th>Data</th><th className="kd-num">szt</th><th className="kd-num">kg</th></tr></thead><tbody>
        {p.odbiorcy.length === 0 && <tr><td colSpan={6} className="kd-sz">nic nie wysłano</td></tr>}
        {p.odbiorcy.map((o, i) => <tr key={i}><td><b>{o.odbiorca}</b></td><td>{o.partia}</td><td>{o.dokument}{o.bezHdi && <> — <span className="kd-cz">bez HDI</span></>}</td>
          <td>{dataPl(o.data).slice(0, 5)}</td><td className="kd-num">{fmtIle(o.szt)}</td><td className="kd-num">{kg(o.kg)}</td></tr>)}
      </tbody></table>

      <div className="kd-etap"><b>5. Bilans mięsa partii {p.nr}</b><span>kg</span></div>
      <table className="kd-bil"><tbody>
        <tr><td>Mięso z/s z rozbioru</td><td className="kd-num">{kg(b.mieso)}</td></tr>
        {b.doMasowania > 0 && <tr><td>do masowania ({p.masowanie.map(m => m.zlecenie).join(', ')})</td><td className="kd-num">{kg(b.doMasowania)}</td></tr>}
        {b.bezMasowania > 0 && <tr><td>w wyrobach bez zapisu masowania (wyliczone z receptur)</td><td className="kd-num">{kg(b.bezMasowania)}</td></tr>}
        {b.wspolne > 0 && <tr><td>w wyrobach wspólnych z innymi partiami (szacunek: podział po równo)</td><td className="kd-num">{kg(b.wspolne)}</td></tr>}
        <tr className="kd-razem"><td className={Math.abs(b.nierozliczone) > 0.05 ? 'kd-cz' : ''}>Nierozliczone</td><td className={`kd-num${Math.abs(b.nierozliczone) > 0.05 ? ' kd-cz' : ''}`}>{kg(b.nierozliczone)}</td></tr>
        {p.bilansM.map((m, i) => <tr key={i}><td colSpan={2} className="kd-sz kd-mbil">Partia mięsa przyprawionego M {m.partiaM}: {kg(m.kgM)} kg → wyroby {kg(m.wWyrobach)} kg; pozostało {kg(m.pozostalo)} kg{m.pozostalo > 0.05 ? ' bez zapisu (końcówka)' : ''}.</td></tr>)}
      </tbody></table>

      <div className="kd-podpisy"><div>sporządził</div><div>sprawdził</div><div>zatwierdził</div></div>
      <Stopka k={k} s={s} n={n} wydruk={wydruk} />
    </section>
  )
}

/** Pełna karta dostawy: strona przebiegu + strona na każdą partię. */
export function KartaDostawyDokument({ k }: { k: KartaDostawy }) {
  const n = 1 + k.partie.length
  const wydruk = new Date().toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  return (
    <div className="kd-dok">
      <Strona1 k={k} n={n} wydruk={wydruk} />
      {k.partie.map((p, i) => <StronaPartii key={p.nr} k={k} p={p} s={i + 2} n={n} wydruk={wydruk} />)}
    </div>
  )
}

export function KartaDostawyDialog({ karty, onClose }: { karty: KartaDostawy[]; onClose: () => void }) {
  const [druk, setDruk] = useState(false)
  const tytul = `Karta dostawy ${karty.map(k => k.dostawa.nr.replace(/\//g, '-')).join(' ')}`
  useEffect(() => {
    if (!druk) return
    const prev = document.title
    document.title = tytul
    const done = () => { setDruk(false); document.title = prev }
    const t = window.setTimeout(() => { void drukuj({ rodzaj: 'karta-dostawy', tytul }).finally(done) }, 80)
    return () => { window.clearTimeout(t); document.title = prev }
  }, [druk, tytul])
  return (
    <>
      <Dialog xl title={karty.length === 1 ? `Karta identyfikowalności dostawy ${karty[0].dostawa.nr}` : `Karty dostaw: ${karty.map(k => k.dostawa.nr).join(', ')}`}
        icon={<Printer size={20} />} onClose={onClose}
        footer={<><span className="left muted">A4 · strona przebiegu + strona na każdą partię</span><button className="btn" onClick={onClose}>Zamknij</button>
          <button className="btn primary" data-autofocus onClick={() => setDruk(true)}><Printer size={15} />Drukuj</button></>}>
        <div className="doc-preview kd-podglad">{karty.map(k => <KartaDostawyDokument key={k.dostawa.nr} k={k} />)}</div>
      </Dialog>
      {druk && createPortal(<div className="print-sheet doc-print kd-druk">{karty.map(k => <KartaDostawyDokument key={k.dostawa.nr} k={k} />)}</div>, document.body)}
    </>
  )
}
