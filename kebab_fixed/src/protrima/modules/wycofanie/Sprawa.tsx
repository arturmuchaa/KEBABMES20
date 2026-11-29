import React, { useEffect, useState } from 'react'
import { CheckCircle2, Copy, FileText, Lock, Phone, Plus, Send, Timer } from 'lucide-react'
import { Dialog, useApp } from '../../shell/context'
import { wycofanieApi, type OdbiorcaWycofania, type SprawaWycofania } from '@/lib/api'
import { dataPl, fmtIle } from '../karty-pk/model'
import { RaportWycofaniaDialog } from './RaportWycofania'

const PRZYCZYNY: Record<string, string> = { fizyczna: 'Zagrożenie fizyczne', biologiczna: 'Zagrożenie biologiczne', chemiczna: 'Zagrożenie chemiczne',
  kontrola_urzedowa: 'Wynik kontroli urzędowej', reklamacja: 'Reklamacja', inna: 'Inna' }
const INICJATORZY: Record<string, string> = { zaklad: 'Zakład', laboratorium: 'Laboratorium', reklamacja: 'Reklamacja klienta', z_urzedu: 'Z urzędu' }
const ZASIEGI: Record<string, string> = { hurt: 'Hurt', detal: 'Detal', hri: 'HRI (hotele, restauracje)', konsument: 'Konsument' }
/** Telefony służb z instrukcji oPRP 2.7 zakładu. */
export const SLUZBY = [
  { nazwa: 'Powiatowy Inspektorat Weterynarii w Krakowie', tel: '12 411 25 69 · 690 999 857 · 668 327 566' },
  { nazwa: 'WSSE w Krakowie', tel: '12 25 49 555 · 667 881 188 (15:00–7:30)' },
]
const godz = (iso?: string | null) => (iso ? `${dataPl(iso)} ${new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}` : '')
const czas = (min: number) => `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`

function Ilosc({ label, value, disabled, onZapisz }: { label: string; value: number; disabled?: boolean; onZapisz: (n: number) => void }) {
  const [t, setT] = useState(String(value))
  const [blad, setBlad] = useState(false)
  useEffect(() => { setT(String(value)) }, [value])
  return <input className={`field sm num wy-ilosc${blad ? ' blad' : ''}`} aria-label={label} value={t} disabled={disabled} inputMode="numeric"
    onChange={e => { setT(e.target.value); setBlad(false) }}
    onBlur={() => { const n = Number(t.trim() || '0'); if (!Number.isInteger(n) || n < 0) { setBlad(true); return } if (n !== value) onZapisz(n) }} />
}

export function Sprawa({ s, onZmiana }: { s: SprawaWycofania; onZmiana: (s: SprawaWycofania) => void }) {
  const app = useApp()
  const zamknieta = s.status === 'zakonczona'
  const [potwierdz, setPotwierdz] = useState<{ o: OdbiorcaWycofania; kto: string } | null>(null)
  const [wysylka, setWysylka] = useState<{ o: OdbiorcaWycofania; jak: string } | null>(null)
  const [komunikat, setKomunikat] = useState<OdbiorcaWycofania | null>(null)
  const [koniec, setKoniec] = useState<{ uwagi: string; nierozliczone: number } | null>(null)
  const [dopisz, setDopisz] = useState<{ name: string; phone: string } | null>(null)
  const [raport, setRaport] = useState(false)
  const [teraz, setTeraz] = useState(Date.now())
  useEffect(() => { if (zamknieta || s.kind !== 'test') return; const t = window.setInterval(() => setTeraz(Date.now()), 30_000); return () => window.clearInterval(t) }, [zamknieta, s.kind])

  const blad = (e: unknown) => app.toast({ title: 'Nie udało się zapisać', detail: String((e as Error).message || e), kind: 'warn' })
  const zmien = (dto: Partial<SprawaWycofania>) => wycofanieApi.zmien(s.id, dto).then(onZmiana).catch(blad)
  const zmienO = (o: OdbiorcaWycofania, dto: Partial<OdbiorcaWycofania>) => wycofanieApi.zmienOdbiorce(s.id, o.id, dto).then(onZmiana).catch(blad)
  const b = s.bilans
  const minelo = zamknieta ? s.czasMin : Math.max(s.czasMin, Math.floor((teraz - new Date(s.startedAt).getTime()) / 60000))
  const partie = s.snapshot?.doPrzodu?.partie?.map(p => p.batchNo).join(', ') || s.startKlucz

  const zakoncz = async (uwagi?: string) => {
    try { onZmiana(await wycofanieApi.zakoncz(s.id, uwagi)); setKoniec(null); app.toast({ title: `Zakończono ${s.number}`, kind: 'ok' }) }
    catch (e) {
      const d = (e as { detail?: any }).detail
      if (d && typeof d === 'object' && 'nierozliczone' in d) setKoniec({ uwagi: '', nierozliczone: d.nierozliczone })
      else blad(e)
    }
  }
  const pole = (label: string, el: React.ReactNode, szerokie = false) => <label className={`kp-pole${szerokie ? ' kp-szeroke' : ''}`}><span className="k">{label}</span>{el}</label>
  const tekst = (k: keyof SprawaWycofania, label: string, wiersze = 0) => {
    const v = (s[k] as string | null) ?? ''
    const klucz = `${s.id}-${String(k)}-${v}`
    const props = { className: 'field sm', 'aria-label': label, defaultValue: v, disabled: zamknieta,
      onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => { if (e.target.value !== v) void zmien({ [k]: e.target.value } as Partial<SprawaWycofania>) } }
    return pole(label, wiersze ? <textarea key={klucz} rows={wiersze} {...props} /> : <input key={klucz} {...props} />, !!wiersze)
  }
  const wybor = (k: keyof SprawaWycofania, label: string, opcje: Record<string, string>) => pole(label,
    <select className="field sm" aria-label={label} disabled={zamknieta} value={(s[k] as string | null) ?? ''}
      onChange={e => void zmien({ [k]: e.target.value || null } as Partial<SprawaWycofania>)}>
      <option value="">— wybierz —</option>{Object.entries(opcje).map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>)

  return (
    <div className="wy-sprawa kp-karta" aria-label="Sprawa wycofania">
      <header className="kp-naglowek">
        <div>
          <div className="kp-form">oPRP 2.7 · {s.kind === 'test' ? 'Test wycofania z rynku' : 'Wycofanie z rynku'}</div>
          <h2>{s.number} <span className="kp-receptura">{s.productName}</span></h2>
          <div className="kp-meta">Partie <b>{partie}</b> · TPS <b>{dataPl(s.tps)}</b> · opakowanie <b>{s.packaging ?? '—'}</b> · rozpoczęto {godz(s.startedAt)}</div>
        </div>
        <div className="wy-stan">
          {zamknieta ? <span className="kp-status ok"><Lock size={14} />Zakończona {godz(s.closedAt)}</span> : <span className="kp-status">Otwarta</span>}
          {s.kind === 'test' && <span className={`kp-status ${minelo <= 240 ? 'ok' : ''}`}><Timer size={14} />{czas(minelo)} {minelo <= 240 ? '(limit 4 h)' : '— przekroczono 4 h'}</span>}
        </div>
      </header>

      <section className="sl-bilans" aria-label="Bilans wycofania">
        <div className="sl-bilans-liczby">
          <div><span className="k">Wyprodukowano</span><span className="v">{fmtIle(b.wyprodukowano)} szt</span><small>wysłano {fmtIle(b.wyslano)} · w zakładzie {fmtIle(b.wZakladzieStan)}</small></div>
          <span className="sl-op">=</span>
          <div><span className="k">Zwrócono</span><span className="v">{fmtIle(b.uOdbiorcowZwrocono)}</span></div><span className="sl-op">+</span>
          <div><span className="k">Zutylizowano</span><span className="v">{fmtIle(b.uOdbiorcowZutylizowano + b.wZakladzieZutylizowano)}</span></div><span className="sl-op">+</span>
          <div><span className="k">Nieodzyskiwalne</span><span className="v">{fmtIle(b.nieodzyskiwalne)}</span></div><span className="sl-op">+</span>
          <div><span className="k">Zablokowano w zakładzie</span><span className="v">{fmtIle(b.wZakladzieZablokowano)}</span></div><span className="sl-op">+</span>
          <div className={b.nierozliczone ? 'warn-ink' : 'ok-ink'}><span className="k">Nierozliczone</span><span className="v">{fmtIle(b.nierozliczone)}</span></div>
        </div>
      </section>

      <section className="kp-sekcja"><h3>Dane wycofania</h3>
        <div className="kp-pola-siatka">
          {wybor('reasonKind', 'Przyczyna', PRZYCZYNY)}{wybor('initiator', 'Inicjator', INICJATORZY)}{wybor('scope', 'Zasięg', ZASIEGI)}
          {tekst('responsible', 'Osoba odpowiedzialna (sztab)')}{tekst('phone24h', 'Telefon 24 h')}
          {tekst('reasonText', 'Opis przyczyny', 2)}
        </div>
      </section>

      <section className="kp-sekcja"><h3>Odbiorcy ({s.odbiorcy.length})</h3>
        <div className="wy-tabela"><table className="tbl kp-tbl wy-tbl">
          <thead><tr><th>Odbiorca</th><th>Kontakt</th><th className="num">Wysłano</th><th>Komunikat</th><th>Potwierdzenie</th>
            <th className="num">Zwrócono</th><th className="num">Zutyliz.</th><th className="num">Nieodz.</th></tr></thead>
          <tbody>{s.odbiorcy.map(o => (
            <tr key={o.id} className={o.poTerminie ? 'wy-po-terminie' : ''}>
              <td><b>{o.name}</b>{o.bezHdi && <span className="tag warn sl-bez">bez HDI</span>}<div className="sub">{o.documents.join(', ')}</div>
                <button type="button" className="btn sm ghost wy-komunikat-btn" onClick={() => setKomunikat(o)}><FileText size={13} />Komunikat</button></td>
              <td>{o.phone || o.email ? [o.contact, o.phone, o.email].filter(Boolean).map((x, i) => <div key={i}>{x}</div>) : <span className="crit-ink">brak kontaktu</span>}</td>
              <td className="num">{fmtIle(o.shippedSzt)}</td>
              <td>{o.notifiedAt ? <div>{godz(o.notifiedAt)} <span className="sub">{o.notifiedHow}</span></div>
                : !zamknieta && <button type="button" className="btn sm" onClick={() => setWysylka({ o, jak: 'telefon' })}><Send size={13} />Wysłano</button>}</td>
              <td>{o.confirmedAt ? <div className="ok-ink"><CheckCircle2 size={13} /> {godz(o.confirmedAt)}<div className="sub">{o.confirmedBy}</div></div>
                : <>{o.poTerminie && <div className="crit-ink wy-ponow">ponów komunikat (minęły 24 h)</div>}
                  {!zamknieta && <button type="button" className="btn sm" onClick={() => setPotwierdz({ o, kto: o.contact ?? '' })}><CheckCircle2 size={13} />Potwierdzono</button>}</>}</td>
              <td className="num"><Ilosc label={`Zwrócono: ${o.name}`} value={o.returnedSzt} disabled={zamknieta} onZapisz={n => void zmienO(o, { returnedSzt: n })} /></td>
              <td className="num"><Ilosc label={`Zutylizowano: ${o.name}`} value={o.utilizedSzt} disabled={zamknieta} onZapisz={n => void zmienO(o, { utilizedSzt: n })} /></td>
              <td className="num"><Ilosc label={`Nieodzyskiwalne: ${o.name}`} value={o.unrecoverableSzt} disabled={zamknieta} onZapisz={n => void zmienO(o, { unrecoverableSzt: n })} /></td>
            </tr>))}</tbody>
        </table></div>
        {!zamknieta && <div className="kp-dodaj"><button type="button" className="btn sm ghost" onClick={() => setDopisz({ name: '', phone: '' })}><Plus size={14} />Dopisz odbiorcę</button></div>}
      </section>

      <section className="kp-sekcja"><h3>Zakład i służby</h3>
        <div className="kp-pola-siatka">
          {pole('Zablokowano w zakładzie (szt)', <Ilosc label="Zablokowano w zakładzie" value={s.plantBlockedSzt} disabled={zamknieta} onZapisz={n => void zmien({ plantBlockedSzt: n })} />)}
          {pole('Zutylizowano w zakładzie (szt)', <Ilosc label="Zutylizowano w zakładzie" value={s.plantUtilizedSzt} disabled={zamknieta} onZapisz={n => void zmien({ plantUtilizedSzt: n })} />)}
          {pole('Powiadomienie PLW', s.plwNotifiedAt ? <span>{godz(s.plwNotifiedAt)}</span>
            : <button type="button" className="btn sm" disabled={zamknieta} onClick={() => void zmien({ plwNotifiedAt: new Date().toISOString() })}><Phone size={13} />Powiadomiono teraz</button>)}
          {tekst('plwNotes', 'Uwagi ze współpracy ze służbami', 2)}
        </div>
        <ul className="wy-sluzby">{SLUZBY.map(x => <li key={x.nazwa}><b>{x.nazwa}</b> · {x.tel}</li>)}</ul>
      </section>

      <section className="kp-sekcja"><h3>Analiza i ocena</h3>
        <div className="kp-pola-siatka">{tekst('causeAnalysis', 'Analiza przyczyn', 3)}{tekst('preventiveActions', 'Działania, by uniknąć zdarzenia w przyszłości', 3)}{tekst('assessment', 'Ocena przebiegu wycofania', 3)}</div>
      </section>

      <section className="kp-sekcja"><h3>Chronologia</h3>
        <ol className="wy-chrono">{s.zdarzenia.map((z, i) => <li key={i}><span className="tnum faint">{godz(z.at)}</span> {z.text} <span className="sub">{z.by}</span></li>)}</ol>
      </section>

      <footer className="kp-stopka">
        <button type="button" className="btn ghost" onClick={() => setRaport(true)}><FileText size={15} />Raport końcowy</button>
        {!zamknieta && <button type="button" className="btn primary" onClick={() => void zakoncz()}><Lock size={15} />Zakończ sprawę</button>}
      </footer>

      {wysylka && <Dialog title={`Komunikat wysłany — ${wysylka.o.name}`} icon={<Send size={18} />} onClose={() => setWysylka(null)}
        footer={<><button className="btn" onClick={() => setWysylka(null)}>Anuluj</button><button className="btn primary" onClick={() => { void zmienO(wysylka.o, { notifiedAt: new Date().toISOString(), notifiedHow: wysylka.jak }); setWysylka(null) }}>Zapisz wysłanie</button></>}>
        {pole('Jak wysłano', <select className="field sm" aria-label="Jak wysłano" data-autofocus value={wysylka.jak} onChange={e => setWysylka({ ...wysylka, jak: e.target.value })}>
          {['telefon', 'e-mail', 'list polecony', 'osobiście'].map(x => <option key={x}>{x}</option>)}</select>)}
        <p className="faint">Czas wysłania: teraz. Brak potwierdzenia przez 24 h podświetli odbiorcę na czerwono.</p>
      </Dialog>}

      {potwierdz && <Dialog title={`Potwierdzenie — ${potwierdz.o.name}`} icon={<CheckCircle2 size={18} />} onClose={() => setPotwierdz(null)}
        footer={<><button className="btn" onClick={() => setPotwierdz(null)}>Anuluj</button><button className="btn primary" onClick={() => { void zmienO(potwierdz.o, { confirmedAt: new Date().toISOString(), confirmedBy: potwierdz.kto.trim() || null }); setPotwierdz(null) }}>Zapisz potwierdzenie</button></>}>
        {pole('Kto potwierdził', <input className="field sm" aria-label="Kto potwierdził" data-autofocus value={potwierdz.kto} onChange={e => setPotwierdz({ ...potwierdz, kto: e.target.value })} />)}
      </Dialog>}

      {komunikat && <Dialog wide title={`Komunikat — ${komunikat.name}`} icon={<FileText size={18} />} onClose={() => setKomunikat(null)}
        footer={<><button className="btn" onClick={() => setKomunikat(null)}>Zamknij</button>
          <button className="btn primary" onClick={() => { navigator.clipboard?.writeText(komunikat.komunikat ?? '').then(() => app.toast({ title: 'Skopiowano komunikat', kind: 'ok' })).catch(() => undefined) }}><Copy size={15} />Kopiuj</button></>}>
        <textarea className="field wy-komunikat" aria-label="Treść komunikatu" readOnly value={komunikat.komunikat ?? ''} rows={14} />
      </Dialog>}

      {dopisz && <Dialog title="Dopisz odbiorcę" icon={<Plus size={18} />} onClose={() => setDopisz(null)}
        footer={<><button className="btn" onClick={() => setDopisz(null)}>Anuluj</button><button className="btn primary" disabled={dopisz.name.trim().length < 2}
          onClick={() => { wycofanieApi.dopisz(s.id, { name: dopisz.name.trim(), phone: dopisz.phone.trim() || undefined }).then(onZmiana).catch(blad); setDopisz(null) }}>Dopisz</button></>}>
        <div className="kp-pola-siatka">
          {pole('Nazwa', <input className="field sm" aria-label="Nazwa odbiorcy" data-autofocus value={dopisz.name} onChange={e => setDopisz({ ...dopisz, name: e.target.value })} />)}
          {pole('Telefon', <input className="field sm" aria-label="Telefon odbiorcy" value={dopisz.phone} onChange={e => setDopisz({ ...dopisz, phone: e.target.value })} />)}
        </div>
      </Dialog>}

      {koniec && <Dialog title={`Zakończ ${s.number}`} icon={<Lock size={18} />} onClose={() => setKoniec(null)}
        footer={<><button className="btn" onClick={() => setKoniec(null)}>Wróć</button><button className="btn primary" disabled={koniec.uwagi.trim().length < 3}
          onClick={() => void zakoncz(koniec.uwagi.trim())}>Zakończ z wyjaśnieniem</button></>}>
        <p>Nierozliczone: <b>{fmtIle(koniec.nierozliczone)} szt</b>. Procedura 2.7 uznaje wycofanie za zakończone po rozliczeniu ilości. Jeśli kończysz mimo to, wpisz wyjaśnienie — trafi do raportu.</p>
        {pole('Wyjaśnienie', <textarea className="field" rows={3} aria-label="Wyjaśnienie" data-autofocus value={koniec.uwagi} onChange={e => setKoniec({ ...koniec, uwagi: e.target.value })} />, true)}
      </Dialog>}

      {raport && <RaportWycofaniaDialog s={s} onClose={() => setRaport(false)} />}
    </div>
  )
}
