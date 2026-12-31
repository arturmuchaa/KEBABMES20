import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, RefreshCw, SlidersHorizontal, FilePlus2, AlertTriangle, CalendarRange, Truck, Beef, Factory, FastForward, Layers } from 'lucide-react'
import { inneMieso } from '../plan-masowania/model'
import { useApp, CommandBar, Dialog, type Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { useNaZywo } from '@/hooks/useNaZywo'
import { planowanieApi, type PlanDzien, type PlanWidok, type PlanWskazniki, type PlanWyjazd } from '@/lib/api'
import { KalendarzMiesiaca } from './KalendarzMiesiaca'
import { WyjazdAkcje } from './WyjazdAkcje'
import { DoPrzodu } from './DoPrzodu'
import { WAGA, akcjeWyjazdu, ddmm, dodajDni, dzienTyg, isoDnia, jestCoRobic, kg, paskiMasowania, proc } from './model'

type Widok = 'dni' | 'kalendarz'

/**
 * Planowanie produkcji i masowania na kilka dni (19.12.2026).
 * Wylicza wstecz od wyjazdu (masowanie D → produkcja D+1 → wyjazd D+2),
 * pilnuje celu masowni, pokazuje zagrożenia i wykonanie planu; szkic
 * zakłada zlecenia masowania i plan produkcji, które biuro poprawia
 * i zatwierdza w swoich modułach. Hala widzi dopiero zatwierdzone.
 */
export function PlanowanieModule({ active, setCtx, setCmds }: { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }) {
  const app = useApp()
  const [od, setOd] = useState(() => isoDnia(new Date()))
  const [widok, setWidok] = useState<Widok>('dni')
  const [dane, setDane] = useState<PlanWidok | null>(null)
  const [wsk, setWsk] = useState<PlanWskazniki | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [wybrany, setWybrany] = useState<string | null>(null)
  const [ustawienia, setUstawienia] = useState(false)
  const [akcje, setAkcje] = useState<{ w: PlanWyjazd; data: string } | null>(null)
  const [przod, setPrzod] = useState(false)
  const [szkicDla, setSzkicDla] = useState<PlanDzien | null>(null)

  const wczytaj = useCallback(() => {
    setBlad(null)
    planowanieApi.widok(od, 5).then(setDane).catch(e => setBlad(e instanceof Error ? e.message : 'Nie udało się policzyć planu'))
    planowanieApi.wskazniki().then(setWsk).catch(() => setWsk(null))
  }, [od])
  useEffect(() => { wczytaj() }, [wczytaj])
  useNaZywo(['plan', 'zamowienia', 'wyrob'], wczytaj, { aktywny: active })

  const cmds = useMemo<Cmd[]>(() => [
    { id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: wczytaj },
    { id: 'kal', group: 2, label: widok === 'dni' ? 'Kalendarz działów' : 'Plan dni', icon: widok === 'dni' ? <CalendarRange size={17} /> : <CalendarDays size={17} />,
      run: () => setWidok(w => (w === 'dni' ? 'kalendarz' : 'dni')) },
    { id: 'przod', group: 2, label: 'Produkcja do przodu', icon: <FastForward size={17} />, run: () => setPrzod(true) },
    { id: 'ust', group: 3, label: 'Cel masowni…', icon: <SlidersHorizontal size={17} />, run: () => setUstawienia(true) },
  ], [wczytaj, widok])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  const zag = wsk?.zagrozenia ?? []
  useEffect(() => {
    if (active) setCtx(<span>Cel masowni <b>{kg(dane?.ustawienia.celKg)}</b> · maks. <b>{kg(dane?.ustawienia.maxKg)}</b> · zagrożeń <b>{zag.length}</b></span>)
  }, [active, dane?.ustawienia.celKg, dane?.ustawienia.maxKg, zag.length, setCtx])

  const przydzialyDnia = useMemo(() => (dane?.przydzialy ?? []).filter(p => p.dzienMasowania === wybrany || p.dzienProdukcji === wybrany), [dane, wybrany])

  return (
    <>
      <CommandBar title="Planer" count="masowanie i produkcja na najbliższe dni — z zamówień i dat wyjazdu" cmds={cmds} />
      {widok === 'kalendarz'
        ? <KalendarzMiesiaca onZmiana={wczytaj} />
        : (
          <div className="pl-wrap">
            <Wskazniki w={wsk} />
            <div className="toolbar" role="toolbar" aria-label="Zakres dni">
              <button className="btn sm ghost icon" aria-label="Dzień wcześniej" onClick={() => setOd(d => dodajDni(d, -1))}><ChevronLeft size={16} /></button>
              <button className="btn sm" onClick={() => setOd(isoDnia(new Date()))}>Od dziś</button>
              <button className="btn sm ghost icon" aria-label="Dzień później" onClick={() => setOd(d => dodajDni(d, 1))}><ChevronRight size={16} /></button>
              <span className="muted" style={{ marginLeft: 8 }}>{dane ? `${ddmm(dane.dni[0].data)} – ${ddmm(dane.dni[dane.dni.length - 1].data)}` : ''}</span>
              <span style={{ flex: 1 }} />
              <span className="pl-legenda"><i className="z" />zatwierdzone <i className="d" />do zaplanowania <i className="c" />cel</span>
            </div>
            {blad && <Pusto ikona={<AlertTriangle size={20} />} tytul="Nie udało się policzyć planu" akcja={<button className="btn sm" onClick={wczytaj}>Spróbuj ponownie</button>}>{blad}</Pusto>}
            {dane && (
              <div className="pl-dni" role="grid" aria-label="Plan najbliższych dni" style={{ gridTemplateColumns: `128px repeat(${dane.dni.length}, minmax(0, 1fr))` }}>
                <div className="pl-rh" />
                {dane.dni.map(d => (
                  <button key={d.data} className={`pl-dh${d.data === dane.dzis ? ' dzis' : ''}${wybrany === d.data ? ' sel' : ''}`}
                    onClick={() => setWybrany(w => (w === d.data ? null : d.data))} data-testid={`dzien-${d.data}`} aria-pressed={wybrany === d.data}>
                    <span className="t">{dzienTyg(d.data)}</span><span className="d">{ddmm(d.data)}</span>
                    {d.data === dane.dzis && <span className="badge">dziś</span>}
                  </button>
                ))}

                <div className="pl-rh"><Truck size={15} />Wyjazdy</div>
                {dane.dni.map(d => (
                  <div key={d.data} className={`pl-c${!d.pracuje.wyjazdy ? ' wolne' : ''}`}>
                    {d.wyjazdy.length === 0 ? <span className="faint">—</span> : d.wyjazdy.slice(0, 4).map(w => (
                      <div key={w.orderId} className="pl-wyjazd" title={`${w.orderNo} · ${w.klient}`}>
                        <div className="pl-wyj"><b>{w.klient || w.orderNo}</b><span className="tnum">{kg(w.kg)}</span></div>
                        {akcjeWyjazdu(w).map(a => <div key={a.tekst} className={`pl-akcja ${a.ton}`}>{a.tekst}</div>)}
                        {jestCoRobic(w) && <button className="btn sm pl-co" onClick={() => setAkcje({ w, data: d.data })} aria-label={`Co zrobić: ${w.klient || w.orderNo}`}>Co zrobić?</button>}
                      </div>
                    ))}
                    {d.wyjazdy.length > 4 && <div className="faint">+{d.wyjazdy.length - 4} więcej</div>}
                  </div>
                ))}

                <div className="pl-rh"><Factory size={15} />Produkcja</div>
                {dane.dni.map(d => {
                  const razem = d.produkcjaZaplanowanaKg + d.produkcjaDoZaplanowaniaKg
                  const ponad = d.limitProdukcjiKg != null && razem > d.limitProdukcjiKg
                  return (
                    <div key={d.data} className={`pl-c${!d.pracuje.produkcja ? ' wolne' : ''}`} data-testid={`produkcja-${d.data}`}>
                      {!d.pracuje.produkcja ? <span className="faint">wolne</span> : <>
                        <div className="pl-fig tnum">{kg(razem)}</div>
                        <div className="pl-sub">{d.produkcjaZaplanowanaKg > 0 && <>w planie <span className="nowrap">{kg(d.produkcjaZaplanowanaKg)}</span></>}{d.produkcjaDoZaplanowaniaKg > 0 && <>{d.produkcjaZaplanowanaKg > 0 && ' · '}do zaplanowania <span className="nowrap">{kg(d.produkcjaDoZaplanowaniaKg)}</span></>}</div>
                        {d.limitProdukcjiKg != null && <div className={ponad ? 'pl-alarm' : 'pl-sub'}>możliwości {kg(d.limitProdukcjiKg)}{ponad ? ` — przejdzie dalej ${kg(razem - d.limitProdukcjiKg)}` : ''}</div>}
                      </>}
                    </div>
                  )
                })}

                <div className="pl-rh"><Layers size={15} />Masowanie</div>
                {dane.dni.map(d => {
                  const p = paskiMasowania(d.masowanieZaplanowaneKg, d.masowanieDoZaplanowaniaKg, dane.ustawienia.celKg, dane.ustawienia.maxKg)
                  const przeszly = d.data < dane.dzis
                  return (
                    <div key={d.data} className={`pl-c${!d.pracuje.masownia ? ' wolne' : ''}`} data-testid={`masowanie-${d.data}`}>
                      {!d.pracuje.masownia ? <span className="faint">wolne</span> : <>
                        <div className={`pl-fig tnum${d.ponadCel ? ' ponad' : ''}`}>{kg(p.razem)}</div>
                        <div className="pl-bar" aria-hidden>
                          <span className="z" style={{ width: `${p.zaplanowane}%` }} />
                          <span className="d" style={{ width: `${p.doZaplanowania}%` }} />
                          <i className="c" style={{ left: `${p.cel}%` }} />
                        </div>
                        <div className="pl-sub">{d.ponadCel ? <b className="pl-alarm" data-testid="ponad-cel">ponad cel</b> : p.razem > 0 ? `${Math.round((p.razem / dane.ustawienia.celKg) * 100)}% celu` : 'nic do masowania'}
                          {d.masowanieSzkicKg > 0 && <> · szkic {kg(d.masowanieSzkicKg)}</>}</div>
                        {(dane.masowanieDnia ?? []).some(x => x.dzien === d.data) && (
                          <ul className="pl-wsady" data-testid={`wsady-${d.data}`}>
                            {(dane.masowanieDnia ?? []).filter(x => x.dzien === d.data).map(x => (
                              <li key={`${x.recipeId}|${x.materialTypeId ?? ''}`} className={x.grupa === 1 ? 'biale' : x.grupa === 2 ? 'zolte' : ''}>
                                <div className="n"><b>{x.recipeName}</b> <span className="tnum">{kg(x.kgMiesa)}</span></div>{inneMieso(x) && <div className="w muted">{inneMieso(x)}</div>}
                              </li>))}
                          </ul>)}
                        {d.masowanieDoZaplanowaniaKg > 0 && !przeszly && (
                          <button className="btn sm primary pl-szkic" onClick={() => setSzkicDla(d)} data-testid={`szkic-${d.data}`}>
                            <FilePlus2 size={14} />{d.masowanieSzkicKg > 0 ? 'Utwórz szkic ponownie' : 'Utwórz szkic'}</button>
                        )}
                      </>}
                    </div>
                  )
                })}

                <div className="pl-rh"><Beef size={15} />Mięso</div>
                {dane.dni.map(d => (
                  <div key={d.data} className="pl-c">
                    {!d.mieso || d.mieso.rodzaje.length === 0 ? <span className="faint">—</span> : d.mieso.rodzaje.map(r => (
                      <div key={r.rodzaj} className={r.brak > 0 ? (d.mieso!.twarde ? 'pl-alarm' : 'pl-sub') : 'pl-sub'}>
                        {r.nazwa}: <span className="nowrap">{r.brak > 0 ? (d.mieso!.twarde ? `brakuje ${kg(r.brak)}` : `z dostaw ${kg(r.brak)}`) : `ok (${kg(r.potrzeba)})`}</span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}

            <div className={`pl-dol${wybrany ? ' z-dniem' : ''}`}>
              <section className="panel" aria-label="Zagrożenia">
                <div className="panel-h"><h2>Zagrożenia</h2><span className="sub">od najpilniejszych · liczone na bieżąco z zamówień, masowni i produkcji</span></div>
                {zag.length === 0
                  ? <div className="pl-pusto">Brak zagrożeń — plan idzie zgodnie z zamówieniami.</div>
                  : <ul className="pl-zag" data-testid="zagrozenia">{zag.map((z, i) => (
                      <li key={i} style={{ borderLeftColor: WAGA[z.waga]?.kolor }}>
                        <span className="w" style={{ color: WAGA[z.waga]?.kolor, background: WAGA[z.waga]?.tlo }}>{WAGA[z.waga]?.etykieta}</span>{z.tekst}
                      </li>))}</ul>}
              </section>
              <section className="panel" aria-label="Zamówienia dnia">
                <div className="panel-h"><h2>{wybrany ? `${dzienTyg(wybrany)} ${ddmm(wybrany)}` : 'Wybierz dzień'}</h2>
                  <span className="sub">{wybrany ? 'co system proponuje zamasować i wyprodukować' : 'dotknij nagłówka dnia, żeby zobaczyć zamówienia'}</span></div>
                {wybrany && (przydzialyDnia.length === 0 ? <div className="pl-pusto">Na ten dzień nic do zaplanowania.</div> : (
                  <table className="tbl" aria-label="Propozycja dnia">
                    <thead><tr><th>Zamówienie</th><th>Receptura</th><th>Masowanie → produkcja</th><th>Wyjazd</th><th className="num">Mięso</th><th className="num">Wyrób</th></tr></thead>
                    <tbody>{przydzialyDnia.map((p, i) => (
                      <tr key={i} className={i % 2 ? 'zebra' : ''}>
                        <td className="pl-zam" title={`${p.orderNo} · ${p.klient}`}><b className="code">{p.orderNo}</b> <span className="muted">{p.klient}</span></td>
                        <td>{p.recipeName}</td>
                        <td className="tnum nowrap">{ddmm(p.dzienMasowania)} → {ddmm(p.dzienProdukcji)}</td>
                        <td className="tnum">{p.wyjazd ? ddmm(p.wyjazd) : 'bez terminu'}</td>
                        <td className="num">{kg(p.kgMiesa)}{p.ponadCel && <span className="pl-alarm"> ↑</span>}</td>
                        <td className="num">{kg(p.kgWyrobu)}</td>
                      </tr>))}</tbody>
                  </table>))}
                {dane && dane.ostrzezenia.length > 0 && !wybrany && <div className="pl-pusto">Ostrzeżenia w planie: {dane.ostrzezenia.length} — szczegóły w Zagrożeniach.</div>}
              </section>
            </div>
          </div>
        )}
      {przod && <DoPrzodu onClose={() => setPrzod(false)} onZmiana={wczytaj} />}
      {akcje && <WyjazdAkcje w={akcje.w} data={akcje.data} onClose={() => setAkcje(null)} onZmiana={wczytaj}
        onEdytuj={() => app.editOrder(akcje.w.orderId)} onKartony={() => app.gotoOrders({ select: akcje.w.orderId, tab: 'pallets' })} />}
      {ustawienia && dane && <UstawieniaDialog cel={dane.ustawienia.celKg} maks={dane.ustawienia.maxKg} onClose={() => setUstawienia(false)}
        onZapis={() => { app.toast({ kind: 'ok', title: 'Zapisano cel masowni' }); wczytaj() }} />}
      {szkicDla && <SzkicDialog d={szkicDla} onClose={() => setSzkicDla(null)}
        onGotowe={r => { app.toast({ kind: 'ok', title: 'Szkic utworzony', detail: `Masowanie ${ddmm(r.dzienMasowania)}, plan produkcji ${ddmm(r.dzienProdukcji)} — popraw i zatwierdź w Planie masowania i Planie produkcji.` }); wczytaj() }} />}
    </>
  )
}

function Wskazniki({ w }: { w: PlanWskazniki | null }) {
  if (!w) return null
  const tempo = (t: string | null) => t === 'zagrożone' ? <span className="pl-alarm">tempo zagrożone</span> : t === 'zdąży' ? <span className="pl-ok">zdąży</span> : null
  const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—')
  return (
    <div className="pl-kpi raw-kpis" role="group" aria-label="Wykonanie planu">
      <div className="kpi" data-testid="kpi-masowanie"><span className="k">Masowanie dziś</span>
        <span className="v fig">{pct(w.dzis.masowanie.wykonaneKg, w.dzis.masowanie.planKg)}</span>
        <span className="s">{kg(w.dzis.masowanie.wykonaneKg)} z {kg(w.dzis.masowanie.planKg)} {tempo(w.dzis.masowanie.tempo)}</span></div>
      <div className="kpi" data-testid="kpi-produkcja"><span className="k">Produkcja dziś (zeskanowane)</span>
        <span className="v fig">{pct(w.dzis.produkcja.wykonaneKg, w.dzis.produkcja.planKg)}</span>
        <span className="s">{kg(w.dzis.produkcja.wykonaneKg)} z {kg(w.dzis.produkcja.planKg)} {tempo(w.dzis.produkcja.tempo)}</span></div>
      <div className="kpi"><span className="k">Wykonanie planu — 7 dni</span>
        <span className="v fig">{proc(w.okres7.produkcja ?? w.okres7.masowanie)}</span><span className="s">masowanie {proc(w.okres7.masowanie)} · produkcja {proc(w.okres7.produkcja)}</span></div>
      <div className="kpi"><span className="k">Wykonanie planu — 30 dni</span>
        <span className="v fig">{proc(w.okres30.produkcja ?? w.okres30.masowanie)}</span><span className="s">masowanie {proc(w.okres30.masowanie)} · produkcja {proc(w.okres30.produkcja)}</span></div>
      <div className="kpi pl-wykres"><span className="k">Ostatnie dni</span>
        <span className="pl-slupki" aria-label="Wykonanie planu z ostatnich dni">{w.dni.map(d => {
          const v = d.produkcja ?? d.masowanie
          return <i key={d.data} title={`${ddmm(d.data)}: masowanie ${proc(d.masowanie)} · produkcja ${proc(d.produkcja)}`}
            style={{ height: `${Math.max(4, (v ?? 0) * 100)}%`, background: v == null ? 'var(--line)' : v >= 0.95 ? 'var(--ok)' : v >= 0.8 ? 'var(--warn)' : 'var(--crit)' }} />
        })}</span></div>
    </div>
  )
}

function UstawieniaDialog({ cel, maks, onClose, onZapis }: { cel: number; maks: number; onClose: () => void; onZapis: () => void }) {
  const [c, setC] = useState(String(cel)), [m, setM] = useState(String(maks))
  const [blad, setBlad] = useState<string | null>(null)
  const zapisz = async () => {
    try { await planowanieApi.ustawienia(Number(c.replace(',', '.')), Number(m.replace(',', '.'))); onZapis(); onClose() }
    catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać') }
  }
  return (
    <Dialog title="Cel masowni" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" onClick={() => void zapisz()}>Zapisz</button></>}>
      <p className="muted">Planowanie wypełnia dzień do celu. Ponad cel — aż do maksimum — tylko gdy inaczej zamówienie nie zdąży na wyjazd.</p>
      <label className="pl-pole">Cel dzienny (kg mięsa)<input className="field" inputMode="decimal" value={c} onChange={e => setC(e.target.value)} aria-label="Cel dzienny" /></label>
      <label className="pl-pole">Maksimum (kg mięsa)<input className="field" inputMode="decimal" value={m} onChange={e => setM(e.target.value)} aria-label="Maksimum" /></label>
      {blad && <div className="pl-alarm">{blad}</div>}
    </Dialog>
  )
}

function SzkicDialog({ d, onClose, onGotowe }: { d: PlanDzien; onClose: () => void; onGotowe: (r: { dzienMasowania: string; dzienProdukcji: string }) => void }) {
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const utworz = async () => {
    setBusy(true)
    try { onGotowe(await planowanieApi.szkic(d.data)); onClose() }
    catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się utworzyć szkicu') }
    finally { setBusy(false) }
  }
  return (
    <Dialog title={`Szkic na ${dzienTyg(d.data)} ${ddmm(d.data)}`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={busy} onClick={() => void utworz()} data-testid="szkic-potwierdz">{d.masowanieSzkicKg > 0 ? 'Zastąp szkic' : 'Utwórz szkic'}</button></>}>
      <p>System założy <b>szkic zleceń masowania</b> ({kg(d.masowanieDoZaplanowaniaKg)} mięsa) i <b>szkic planu produkcji</b> na następny dzień produkcji — kolejność: pilne, potem białe, kirmizi i reszta.</p>
      <p className="muted">Hala nic nie zobaczy, dopóki nie zatwierdzisz szkicu w Planie masowania i Planie produkcji. Tam możesz wszystko zmienić.</p>
      {d.masowanieSzkicKg > 0 && <p className="pl-alarm">Na ten dzień jest już szkic ({kg(d.masowanieSzkicKg)}) — zostanie zastąpiony.</p>}
      {blad && <div className="pl-alarm">{blad}</div>}
    </Dialog>
  )
}
