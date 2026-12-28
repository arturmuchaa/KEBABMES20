import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Banknote, Coins, Printer, RefreshCw, ShoppingBasket, Trash2, Undo2, Weight, X } from 'lucide-react'
import { useApp, CommandBar, Dialog, type Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { SzkieletWierszy } from '../../ui/Szkielet'
import { FlagIcon } from '../../ui/Glyphs'
import { useNaZywo } from '@/hooks/useNaZywo'
import { zalogaApi, type DzienPlacy, type GrupaPracy, type OsobaPlacy, type PotraceniePlacy, type RozliczeniePlacy } from '@/lib/api'
import { drukujPdfZSerwera } from '@/lib/druk/pdfZSerwera'
import { GRUPA, JM, STATUS, bezKonca, dataPl, doZaplaty, dodajDni, domyslny, ileOsob, dzienTyg, dzisIso, koniec, krotko, liczba, poczMies, policz, przeszkoda, zakresPl, zl, type Tryb, type Wybor, type Wynik } from './model'
import { Grupy, Tydzien, tenTydzien } from './Tydzien'
import { ZakupPracownika } from './ZakupPracownika'

type Props = { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }
type Okno = { typ: 'rozlicz'; ids: string[] } | { typ: 'potracenie' | 'korekta'; id: string } | { typ: 'cofnij'; id: string; r: RozliczeniePlacy } | { typ: 'zakup'; id?: string } | null
const tekstBledu = (e: unknown, z = 'Nie udało się zapisać') => (e instanceof Error ? e.message : z)
const KOLUMNY = <colgroup><col style={{ width: 40 }} /><col style={{ width: 92 }} /><col /><col style={{ width: 112 }} /><col style={{ width: 84 }} /></colgroup>
const suma = (l: number[]) => Math.round(l.reduce((s, x) => s + x, 0) * 100) / 100
const stawka = (o: OsobaPlacy) => (o.stawka ? `${o.stawka.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: 4 })} zł/${o.podstawa === 'daily' ? 'dzień' : JM[o.podstawa]}` : '')

/**
 * Wypłaty (24.12.2026): kwoty tygodnia dla całej grupy (rozbiór, produkcja, na godziny) na jednym ekranie. Zaległe dni
 * i potrącenia widać przy osobie, ale do wypłaty dołącza je dopiero biuro.
 */
export function WyplatyModule({ active, setCtx, setCmds }: Props) {
  const app = useApp()
  const [tryb, setTryb] = useState<Tryb>('tydzien')
  const poprzedni = tryb === 'tydzien' ? dodajDni(tenTydzien(), -7) : poczMies(dodajDni(poczMies(dzisIso()), -1))
  const [od, setOd] = useState(poprzedni)
  const do_ = koniec(od, tryb)
  const [dane, setDane] = useState<{ okres: string; osoby: OsobaPlacy[] } | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [grupa, setGrupa] = useState<GrupaPracy>('WORKER_DEBONING')
  const [id, setId] = useState<string | null>(null)
  const [wybory, setWybory] = useState<Record<string, Wybor>>({})
  const [zaznaczenia, setZaznaczenia] = useState<Record<string, boolean>>({})
  const [okno, setOkno] = useState<Okno>(null)
  const nr = useRef(0)
  const wczytaj = useCallback(async () => {
    const n = ++nr.current
    try { const d = await zalogaApi.tydzien(od, do_); if (n === nr.current) { setDane({ okres: `${od}|${do_}`, osoby: d.osoby }); setBlad(null) } }
    catch (e) { if (n === nr.current) setBlad(tekstBledu(e, 'Nie udało się pobrać wypłat')) }
  }, [od, do_])
  useEffect(() => { void wczytaj() }, [wczytaj])
  useNaZywo(['zaloga', 'rozbior'], () => void wczytaj(), { aktywny: active, minOdstepMs: 3000 })
  const zmienOkres = (n: string) => { setWybory({}); setZaznaczenia({}); setOd(n) }
  const zmienTryb = (t: Tryb) => { if (t !== tryb) { setTryb(t); zmienOkres(t === 'tydzien' ? dodajDni(tenTydzien(), -7) : poczMies(dodajDni(poczMies(dzisIso()), -1))) } }

  const osoby = useMemo(() => (dane?.okres === `${od}|${do_}` ? dane.osoby : null), [dane, od, do_])
  const wiersze = useMemo(() => (osoby ?? []).map(o => { const wybor = wybory[o.id] ?? domyslny(o); return { o, wybor, w: policz(o, wybor) } }), [osoby, wybory])
  const maCos = (x: typeof wiersze[number]) => !!(x.o.dni.length || x.o.zalegle.length || x.o.rozliczenia.length || x.o.potracenia.length || x.o.zaleglePotracenia.length || x.o.innyAkord.dni)
  const zPraca = wiersze.filter(maCos)
  const widoczne = zPraca.filter(x => x.o.rola === grupa)
  // Samo zaznacza się tylko to, co należy do tego okresu: miesięczni w miesiącu, reszta w tygodniu.
  const swojOkres = (o: OsobaPlacy) => !!o.miesiecznie === (tryb === 'miesiac')
  const zazn = (x: typeof wiersze[number]) => !przeszkoda(x.o, x.w) && (zaznaczenia[x.o.id] ?? (swojOkres(x.o) && !bezKonca(x.o).length))
  const doRozl = widoczne.filter(zazn)
  const razem = suma(doRozl.map(x => x.w.netto))
  const rozliczone = widoczne.flatMap(x => x.o.rozliczenia)
  const wybrany = widoczne.find(x => x.o.id === id) ?? null
  // Przy otwartym panelu stawka i zarobek są w panelu, a kwota do wypłaty zostaje widoczna.
  const COLS = wybrany ? 6 : 8
  const tygTrwa = do_ >= dzisIso()

  const drukuj = useCallback(async (ids: string[]) => {
    try { await drukujPdfZSerwera({ url: zalogaApi.paskiPdfUrl(ids), nazwa: 'Paski.pdf', tytul: 'Paski wypłat', rodzaj: 'paski-wyplat' }) }
    catch (e) { app.toast({ kind: 'warn', title: 'Nie udało się przygotować pasków', detail: tekstBledu(e, '') }) }
  }, [app])
  const klucz = doRozl.map(x => x.o.id).join(), paski = rozliczone.map(r => r.id).join()
  const cmds = useMemo<Cmd[]>(() => [
    { id: 'rozlicz', group: 1, primary: true, label: klucz ? `Rozlicz ${ileOsob(klucz.split(',').length)}…` : 'Rozlicz…', icon: <Banknote size={17} />, disabled: !klucz, tip: 'nikt nie jest zaznaczony', run: () => setOkno({ typ: 'rozlicz', ids: klucz.split(',') }) },
    { id: 'zakup', group: 2, label: 'Zakup pracownika…', icon: <ShoppingBasket size={17} />, disabled: !osoby, run: () => setOkno({ typ: 'zakup', id: id ?? undefined }) },
    { id: 'paski', group: 2, label: 'Drukuj paski', icon: <Printer size={17} />, disabled: !paski, tip: 'w tym okresie nikt nie jest jeszcze rozliczony', run: () => void drukuj(paski.split(',')) },
    { id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: () => void wczytaj() },
  ], [klucz, paski, drukuj, wczytaj, osoby, id])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  useEffect(() => { if (active) setCtx(<span>Zaznaczone do wypłaty: <b>{zl(razem)}</b></span>) }, [active, razem, setCtx])
  const ustaw = (o: OsobaPlacy, f: (w: Wybor) => Wybor) => setWybory(s => ({ ...s, [o.id]: f(s[o.id] ?? domyslny(o)) }))

  return (
    <>
      <CommandBar title="Wypłaty" cmds={cmds} />
      <div className="toolbar" role="toolbar" aria-label="Tydzień i grupa">
        <div className="seg" role="group" aria-label="Okres wypłaty"><button aria-pressed={tryb === 'tydzien'} onClick={() => zmienTryb('tydzien')}>Tydzień</button><button aria-pressed={tryb === 'miesiac'} onClick={() => zmienTryb('miesiac')}>Miesiąc</button></div>
        <Tydzien tryb={tryb} od={od} onZmiana={zmienOkres} domyslny={poprzedni} powrot={tryb === 'tydzien' ? 'Ostatni pełny tydzień' : 'Ostatni pełny miesiąc'} />
        <Grupy grupa={grupa} onZmiana={setGrupa} ile={g => zPraca.filter(x => x.o.rola === g).length} />
        <span className="grow" />
        <dl className="pr-sumy">
          <div><dt>Do wypłaty</dt><dd>{osoby ? zl(razem) : '—'}</dd></div>
          <div><dt>Rozliczone</dt><dd>{osoby ? zl(suma(rozliczone.map(r => r.netto))) : '—'}</dd></div>
        </dl>
      </div>
      {tygTrwa && osoby && <div className="note info pr-uwaga"><FlagIcon level="warn" size={15} /><div>{tryb === 'tydzien' ? 'Ten tydzień' : 'Ten miesiąc'} jeszcze trwa. Kto dostanie wypłatę teraz, resztę dni będzie miał w osobnym rozliczeniu.</div></div>}
      <div className="workarea side">
        <div className="list-pane" style={{ flex: wybrany ? '1 1 62%' : 1 }}><div className="tbl-wrap">
          <table className="tbl pr-wyp" role="grid" aria-label="Wypłaty tygodnia">
            <thead><tr><th className="pr-ch" /><th>Pracownik</th><th className="num">Dni</th><th className="num">Praca</th>{!wybrany && <><th className="num">Stawka</th><th className="num">Zarobek</th></>}<th className="num">Dodatki i potrącenia</th><th className="num">Do wypłaty</th></tr></thead>
            {!osoby && <tbody>{blad ? <tr><td colSpan={COLS}><Pusto ikona={<Banknote size={20} />} tytul="Nie udało się pobrać wypłat" akcja={<button className="btn sm" onClick={() => void wczytaj()}>Spróbuj ponownie</button>}>{blad}</Pusto></td></tr> : <SzkieletWierszy kolumny={COLS} wiersze={9} />}</tbody>}
            {osoby && !widoczne.length && <tbody><tr><td colSpan={COLS}><Pusto ikona={<Banknote size={20} />} tytul={`${GRUPA[grupa]}: w tym okresie nie ma nic do rozliczenia`}>Godziny wpisuje się w module Godziny pracy, a kilogramy przychodzą z rozbioru.</Pusto></td></tr></tbody>}
            {osoby && !!widoczne.length && <tbody>{widoczne.map(x => <Wiersz key={x.o.id} {...x} waski={!!wybrany} tryb={tryb} zazn={zazn(x)} sel={wybrany?.o.id === x.o.id} onWybierz={() => setId(x.o.id)} onZazn={v => setZaznaczenia(s => ({ ...s, [x.o.id]: v }))} />)}</tbody>}
          </table></div></div>
        {wybrany && <div className="dock" aria-label={`Wypłata: ${wybrany.o.nazwa}`} style={{ flex: '1 1 38%', minWidth: 440 }}>
          <Szczegoly key={wybrany.o.id} {...wybrany} onZamknij={() => setId(null)} onUstaw={f => ustaw(wybrany.o, f)} onOkno={setOkno} onDruk={drukuj} onZmiana={wczytaj} />
        </div>}
      </div>
      {okno?.typ === 'rozlicz' && <RozliczDialog od={od} do_={do_} osoby={wiersze.filter(x => okno.ids.includes(x.o.id))} onClose={() => setOkno(null)} onDruk={drukuj}
        onGotowe={ids => { setWybory(s => Object.fromEntries(Object.entries(s).filter(([k]) => !ids.includes(k)))); void wczytaj() }} />}
      {okno?.typ === 'zakup' && osoby && <ZakupPracownika osoby={osoby} start={okno.id} onClose={() => setOkno(null)} onZapis={() => { setWybory({}); void wczytaj() }} />}
      {okno?.typ === 'potracenie' && <PotracenieDialog o={wiersze.find(x => x.o.id === okno.id)!.o} data={tygTrwa ? dzisIso() : do_} onClose={() => setOkno(null)}
        onZapis={() => { setWybory(({ [okno.id]: _, ...r }) => r); void wczytaj() }} />}
      {okno?.typ === 'korekta' && <KorektaDialog o={wiersze.find(x => x.o.id === okno.id)!.o} onClose={() => setOkno(null)} onZapis={() => void wczytaj()} />}
      {okno?.typ === 'cofnij' && <CofnijDialog r={okno.r} nazwa={wiersze.find(x => x.o.id === okno.id)?.o.nazwa ?? ''} onClose={() => setOkno(null)}
        onZapis={() => { setWybory(({ [okno.id]: _, ...r }) => r); void wczytaj(); app.toast({ kind: 'ok', title: 'Cofnięto rozliczenie' }) }} />}
    </>
  )
}

function Wiersz({ o, w, waski, tryb, zazn, sel, onWybierz, onZazn }: { o: OsobaPlacy; w: Wynik; waski: boolean; tryb: Tryb; zazn: boolean; sel: boolean; onWybierz: () => void; onZazn: (v: boolean) => void }) {
  const p = przeszkoda(o, w), otw = bezKonca(o)
  const gotowe = o.rozliczenia.length > 0 && !w.dni.length
  // W tygodniu osoba miesięczna zawsze ma „zaległe” wcześniejsze tygodnie — to nie jest ostrzeżenie.
  const zal = o.miesiecznie && tryb === 'tydzien' ? 0 : o.zalegle.length + o.zaleglePotracenia.length
  const r = { ile: suma(o.rozliczenia.map(x => x.ile)), brutto: suma(o.rozliczenia.map(x => x.brutto)), potr: suma(o.rozliczenia.map(x => x.potracenia)), netto: suma(o.rozliczenia.map(x => x.netto)), dni: o.rozliczenia.reduce((s, x) => s + x.dni, 0) }
  const ile = gotowe ? r.ile : w.ile, brutto = gotowe ? r.brutto : w.brutto, zmiana = gotowe ? -r.potr : suma([w.plus, -w.minus])
  return (
    <tr className={`row${sel ? ' sel' : ''}`} aria-selected={sel} onClick={onWybierz}>
      <td className="pr-ch" onClick={e => e.stopPropagation()}>{!gotowe && <input type="checkbox" className="cbx" checked={zazn} disabled={!!p} aria-label={`Do wypłaty: ${o.nazwa}`} onChange={e => onZazn(e.target.checked)} />}</td>
      <td className="strong"><span className="pr-kto">{o.nazwa}
        {!o.aktywny && <span className="tag outline">nie pracuje</span>}
        {o.miesiecznie && tryb === 'tydzien' && <span className="tag outline">wypłata co miesiąc</span>}
        {otw.length > 0 && <span className="tag warn">bez końca: {otw.map(d => (tryb === 'tydzien' ? dzienTyg : krotko)(d.data)).join(', ')}</span>}
        {zal > 0 && <span className="tag warn" data-tip="Nierozliczone dni albo potrącenia sprzed tego okresu">zaległe</span>}
        {w.dni.length > 0 && w.netto < 0 && <span className="tag crit">potrącenia większe niż zarobek</span>}</span></td>
      <td className="num">{(gotowe ? r.dni : w.dni.length) || <span className="faint">—</span>}</td>
      <td className="num">{ile ? `${liczba(ile)} ${JM[o.podstawa]}` : <span className="faint">—</span>}</td>
      {!waski && <><td className="num muted">{stawka(o) || <span className="tag warn">bez stawki</span>}</td>
        <td className="num">{brutto ? zl(brutto) : <span className="faint">—</span>}</td></>}
      <td className="num">{zmiana ? `${zmiana > 0 ? '+' : '−'}${zl(Math.abs(zmiana))}` : <span className="faint">—</span>}</td>
      <td className="num strong">{gotowe ? <span className="pr-got"><span className="tag ok">rozliczone</span>{zl(r.netto)}</span> : w.dni.length ? zl(w.netto) : <span className="faint">—</span>}</td>
    </tr>
  )
}

function Szczegoly({ o, wybor, w, onZamknij, onUstaw, onOkno, onDruk, onZmiana }: {
  o: OsobaPlacy; wybor: Wybor; w: Wynik; onZamknij: () => void; onUstaw: (f: (w: Wybor) => Wybor) => void
  onOkno: (x: Okno) => void; onDruk: (ids: string[]) => Promise<void>; onZmiana: () => Promise<void>
}) {
  const app = useApp()
  const [historia, setHistoria] = useState<RozliczeniePlacy[] | null>(null)
  const wersja = o.rozliczenia.map(r => r.id).join()
  useEffect(() => { let z = true; zalogaApi.historia(o.id).then(h => { if (z) setHistoria(h) }).catch(() => { if (z) setHistoria([]) }); return () => { z = false } }, [o.id, wersja])
  const przel = (k: keyof Wybor, x: string) => onUstaw(s => ({ ...s, [k]: s[k].includes(x) ? s[k].filter(y => y !== x) : [...s[k], x] }))
  const usun = async (p: PotraceniePlacy) => {
    try { await zalogaApi.usunPotracenie(p.id); await onZmiana() } catch (e) { app.toast({ kind: 'warn', title: 'Nie udało się usunąć', detail: tekstBledu(e, '') }) }
  }
  const dzien = (d: DzienPlacy) => { const mozna = doZaplaty(d); return (
    <tr key={d.data}>
      <td className="pr-ch">{mozna && <input type="checkbox" className="cbx" checked={wybor.dni.includes(d.data)} onChange={() => przel('dni', d.data)} aria-label={`Dzień ${krotko(d.data)}`} />}</td>
      <td>{dzienTyg(d.data)} {krotko(d.data)}</td>
      <td className="muted" style={{ whiteSpace: 'normal' }}>{d.otwarty ? <span className="tag warn">{d.zmiany.join(', ')} brak końca</span> : d.zmiany.join(', ') || (o.podstawa !== 'kg' ? STATUS[d.status] : '')}
        {!!d.korekta && <span>zważone {liczba(d.zwazone ?? 0)}, korekta {d.korekta > 0 ? '+' : '−'}{liczba(Math.abs(d.korekta))} kg</span>}</td>
      <td className="num strong">{d.ile && o.podstawa !== 'daily' ? `${liczba(d.ile)} ${JM[o.podstawa]}` : ''}</td>
      <td className="num muted">{d.rozliczony ? 'rozliczone' : ''}</td>
    </tr>) }
  const potr = (p: PotraceniePlacy) => (
    <tr key={p.id}>
      <td className="pr-ch"><input type="checkbox" className="cbx" checked={wybor.potracenia.includes(p.id)} onChange={() => przel('potracenia', p.id)} aria-label={`${p.description} ${krotko(p.deductionDate)}`} /></td>
      <td>{dzienTyg(p.deductionDate)} {krotko(p.deductionDate)}</td>
      <td style={{ whiteSpace: 'normal' }}>{p.description}{p.sourceType === 'wz' && <span className="muted"> zakup towaru</span>}</td>
      <td className="num strong">{p.kind === 'credit' ? '+' : '−'}{zl(p.amount)}</td>
      <td className="num">{p.sourceType !== 'wz' && <button className="btn ghost icon sm" aria-label={`Usuń: ${p.description}`} data-tip="Usuń" onClick={() => void usun(p)}><Trash2 size={14} /></button>}</td>
    </tr>)
  const p = przeszkoda(o, w)
  return (
    <>
      <div className="dock-head"><div className="dock-id"><div className="l1"><h2>{o.nazwa}</h2></div><div className="l2">{GRUPA[o.rola]}{stawka(o) && `, ${stawka(o)}`}
        {!!o.dodatekSob && `, sobota +${liczba(o.dodatekSob)} zł/h`}{!!o.dodatekNd && `, niedziela +${liczba(o.dodatekNd)} zł/h`}</div></div>
        <div className="dock-actions"><button className="btn ghost icon" onClick={onZamknij} aria-label="Zamknij panel"><X size={17} /></button></div></div>
      <div className="dk-akcje" role="toolbar" aria-label="Działania na wypłacie">
        <button className="btn sm primary" disabled={!!p} data-tip={p ?? undefined} onClick={() => onOkno({ typ: 'rozlicz', ids: [o.id] })}><Banknote size={14} />Rozlicz…</button>
        <button className="btn sm" onClick={() => onOkno({ typ: 'potracenie', id: o.id })}><Coins size={14} />Zaliczka, dodatek…</button>
        {o.aktywny && <button className="btn sm" onClick={() => onOkno({ typ: 'zakup', id: o.id })}><ShoppingBasket size={14} />Zakup…</button>}
        {o.podstawa === 'kg' && o.dni.some(d => !d.rozliczony) && <button className="btn sm" onClick={() => onOkno({ typ: 'korekta', id: o.id })}><Weight size={14} />Popraw kg…</button>}
      </div>
      <div className="dock-body pr-szcz">
        {o.innyAkord.dni > 0 && <div className="note warn"><FlagIcon level="warn" size={15} /><div>Ma też {liczba(o.innyAkord.kg)} kg nierozliczonego rozbioru ({o.innyAkord.dni} dni). Żeby to zapłacić, przestaw tę osobę w kartotece na rozbiór.</div></div>}
        <h3>Dni pracy</h3>
        <table className="tbl pr-kol" aria-label="Dni pracy">{KOLUMNY}<tbody>{o.dni.map(dzien)}{!o.dni.length && <tr><td className="faint" colSpan={5}>W tym okresie nie ma wpisów.</td></tr>}</tbody></table>
        {(o.zalegle.length > 0 || o.zaleglePotracenia.length > 0) && <>
          <h3>Zaległe sprzed tego okresu <span className="muted">zaznacz, co dołączyć do tej wypłaty</span></h3>
          <table className="tbl pr-kol" aria-label="Zaległe">{KOLUMNY}<tbody>{o.zalegle.map(dzien)}{o.zaleglePotracenia.map(potr)}</tbody></table></>}
        <h3>Dodatki i potrącenia</h3>
        <table className="tbl pr-kol" aria-label="Dodatki i potrącenia">{KOLUMNY}<tbody>{o.potracenia.map(potr)}{!o.potracenia.length && <tr><td className="faint" colSpan={5}>Nie ma żadnych w tym okresie.</td></tr>}</tbody></table>
        {w.dni.length > 0 && <dl className="pr-rach">
          <div><dt>Zarobek{w.premia ? ` (w tym za weekend ${zl(w.premia)})` : ''}</dt><dd>{zl(w.brutto)}</dd></div>
          {!!w.plus && <div><dt>Dodatki</dt><dd>+{zl(w.plus)}</dd></div>}
          {!!w.minus && <div><dt>Potrącenia</dt><dd>−{zl(w.minus)}</dd></div>}
          <div className={`suma${w.netto < 0 ? ' crit-ink' : ''}`}><dt>Do wypłaty</dt><dd>{zl(w.netto)}</dd></div>
        </dl>}
        {!!historia?.length && <><h3>Rozliczenia</h3>
          <table className="tbl" aria-label="Rozliczenia"><tbody>{historia.map(r => (
            <tr key={r.id}><td>{zakresPl(r.od, r.do)}</td><td className="num">{liczba(r.ile)} {JM[r.podstawa]}</td><td className="num strong">{zl(r.netto)}</td>
              <td className="num"><button className="btn ghost icon sm" aria-label={`Pasek ${dataPl(r.do)}`} data-tip="Drukuj pasek" onClick={() => void onDruk([r.id])}><Printer size={14} /></button>
                <button className="btn ghost icon sm" aria-label={`Cofnij ${dataPl(r.do)}`} data-tip="Cofnij rozliczenie…" onClick={() => onOkno({ typ: 'cofnij', id: o.id, r })}><Undo2 size={14} /></button></td></tr>))}</tbody></table></>}
      </div>
    </>
  )
}

function RozliczDialog({ od, do_, osoby, onClose, onGotowe, onDruk }: { od: string; do_: string; osoby: Array<{ o: OsobaPlacy; wybor: Wybor; w: Wynik }>; onClose: () => void; onGotowe: (ids: string[]) => void; onDruk: (ids: string[]) => Promise<void> }) {
  // Lista zamrożona: odświeżenie na żywo nie podmienia kwot, na które biuro właśnie patrzy.
  const [lista] = useState(osoby)
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const [wynik, setWynik] = useState<Awaited<ReturnType<typeof zalogaApi.rozlicz>> | null>(null)
  const lock = useRef(false)
  const razem = suma(lista.map(x => x.w.netto))
  const rozlicz = async (druk: boolean) => {
    if (lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try {
      const w = await zalogaApi.rozlicz(od, do_, lista.map(x => ({ workerId: x.o.id, dni: x.w.dni.map(d => d.data), potracenia: x.wybor.potracenia.filter(p => [...x.o.potracenia, ...x.o.zaleglePotracenia].some(q => q.id === p)), netto: x.w.netto })))
      setWynik(w); onGotowe(w.rozliczone.map(r => r.workerId))
      if (druk && w.rozliczone.length) await onDruk(w.rozliczone.map(r => r.id))
      if (!w.bledy.length) onClose()
    } catch (e) { setBlad(tekstBledu(e, 'Nie udało się rozliczyć')); onGotowe([]) } finally { lock.current = false; setBusy(false) }
  }
  const imie = (id: string) => lista.find(x => x.o.id === id)?.o.nazwa ?? ''
  if (wynik && !busy) return (
    <Dialog title="Nie wszyscy rozliczeni" icon={<Banknote size={20} />} onClose={onClose} footer={<button className="btn primary" onClick={onClose}>Zamknij</button>}>
      <p>Rozliczono {ileOsob(wynik.rozliczone.length)} na {zl(wynik.razem)}. Te osoby zostały bez wypłaty:</p>
      <table className="tbl"><tbody>{wynik.bledy.map(b => <tr key={b.workerId}><td className="strong">{imie(b.workerId)}</td><td style={{ whiteSpace: 'normal' }}>{b.blad}</td></tr>)}</tbody></table>
    </Dialog>)
  return (
    <Dialog title={`Rozliczyć ${ileOsob(lista.length)}?`} icon={<Banknote size={20} />} onClose={() => { if (!busy) onClose() }}
      footer={<><button className="btn" disabled={busy} onClick={onClose}>Anuluj</button><button className="btn" disabled={busy} onClick={() => void rozlicz(false)}>Rozlicz bez druku</button>
        <button className="btn primary" disabled={busy} onClick={() => void rozlicz(true)}><Printer size={15} />{busy ? 'Rozliczam…' : 'Rozlicz i drukuj paski'}</button></>}>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      <p className="muted">{zakresPl(od, do_)}</p>
      <div className="pr-lista-w"><table className="tbl" aria-label="Do rozliczenia"><tbody>{lista.map(x => <tr key={x.o.id}><td className="strong">{x.o.nazwa}{!x.o.stawka && <span className="tag warn" style={{ marginLeft: 8 }}>bez stawki</span>}</td>
        <td className="num">{liczba(x.w.ile)} {JM[x.o.podstawa]}</td><td className="num strong">{zl(x.w.netto)}</td></tr>)}</tbody></table></div>
      <dl className="pr-rach"><div className="suma"><dt>Razem do wypłaty</dt><dd>{zl(razem)}</dd></div></dl>
    </Dialog>
  )
}

const kwotaZ = (t: string) => { const n = Number(t.replace(/\s/g, '').replace(',', '.')); return t.trim() && Number.isFinite(n) ? n : NaN }
function Okienko({ tytul, ikona, ok, etykieta, wyslij, onClose, onZapis, children }: { tytul: string; ikona: React.ReactNode; ok: boolean; etykieta: string; wyslij: () => Promise<unknown>; onClose: () => void; onZapis: () => void; children: React.ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [blad, setBlad] = useState<string | null>(null)
  const lock = useRef(false)
  const zapisz = async () => {
    if (!ok || lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try { await wyslij(); onZapis(); onClose() } catch (e) { setBlad(tekstBledu(e)); lock.current = false; setBusy(false) }
  }
  return (
    <Dialog title={tytul} icon={ikona} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={!ok || busy} onClick={() => void zapisz()}>{etykieta}</button></>}>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      <form className="it-form" onSubmit={e => { e.preventDefault(); void zapisz() }}>{children}<button type="submit" hidden /></form>
    </Dialog>
  )
}

function PotracenieDialog({ o, data: start, onClose, onZapis }: { o: OsobaPlacy; data: string; onClose: () => void; onZapis: () => void }) {
  const [f, setF] = useState({ kind: 'deduction' as 'deduction' | 'credit', opis: 'Zaliczka', kwota: '', data: start })
  const kwota = kwotaZ(f.kwota)
  return (
    <Okienko tytul={o.nazwa} ikona={<Coins size={20} />} etykieta="Zapisz" ok={kwota > 0 && !!f.opis.trim() && !!f.data} onClose={onClose} onZapis={onZapis}
      wyslij={() => zalogaApi.dodajPotracenie({ workerId: o.id, deductionDate: f.data, description: f.opis.trim(), amount: kwota, kind: f.kind })}>
      <div className="fld it-szer"><span className="label">Rodzaj</span><div className="seg" role="group" aria-label="Rodzaj">
        <button type="button" aria-pressed={f.kind === 'deduction'} onClick={() => setF({ ...f, kind: 'deduction', opis: f.opis === 'Dodatek' ? 'Zaliczka' : f.opis })}>Odejmij od wypłaty</button>
        <button type="button" aria-pressed={f.kind === 'credit'} onClick={() => setF({ ...f, kind: 'credit', opis: f.opis === 'Zaliczka' ? 'Dodatek' : f.opis })}>Dodaj do wypłaty</button></div></div>
      <label className="fld"><span className="label">Kwota</span><span className="it-in"><input className="field num" inputMode="decimal" value={f.kwota} onChange={e => setF({ ...f, kwota: e.target.value })} data-autofocus aria-label="Kwota" /><span className="muted">zł</span></span></label>
      <label className="fld"><span className="label">Data</span><input type="date" className="field" value={f.data} onChange={e => setF({ ...f, data: e.target.value })} aria-label="Data" /></label>
      <label className="fld it-szer"><span className="label">Za co</span><input className="field" value={f.opis} onChange={e => setF({ ...f, opis: e.target.value })} aria-label="Za co" /></label>
      <p className="muted it-szer">Wejdzie do wypłaty za okres z tą datą i będzie na pasku.</p>
    </Okienko>
  )
}

function KorektaDialog({ o, onClose, onZapis }: { o: OsobaPlacy; onClose: () => void; onZapis: () => void }) {
  const dni = o.dni.filter(d => !d.rozliczony)
  const [f, setF] = useState({ data: dni[0]?.data ?? '', ile: '', znak: 1, powod: '' })
  const ile = kwotaZ(f.ile)
  const d = dni.find(x => x.data === f.data)
  return (
    <Okienko tytul={`Popraw kilogramy: ${o.nazwa}`} ikona={<Weight size={20} />} etykieta="Zapisz korektę" ok={ile > 0 && !!d && !!f.powod.trim() && d.ile + f.znak * ile >= 0} onClose={onClose} onZapis={onZapis}
      wyslij={() => zalogaApi.korektaKg({ workerId: o.id, workDate: f.data, kgDelta: f.znak * ile, reason: f.powod.trim() })}>
      <label className="fld"><span className="label">Dzień</span><select className="field" value={f.data} onChange={e => setF({ ...f, data: e.target.value })} aria-label="Dzień">{dni.map(x => <option key={x.data} value={x.data}>{dzienTyg(x.data)} {krotko(x.data)}, {liczba(x.ile)} kg</option>)}</select></label>
      <div className="fld"><span className="label">Kilogramy</span><span className="it-in"><span className="seg" role="group" aria-label="Znak"><button type="button" aria-pressed={f.znak === 1} onClick={() => setF({ ...f, znak: 1 })}>dodaj</button><button type="button" aria-pressed={f.znak === -1} onClick={() => setF({ ...f, znak: -1 })}>odejmij</button></span>
        <input className="field num" inputMode="decimal" value={f.ile} onChange={e => setF({ ...f, ile: e.target.value })} data-autofocus aria-label="Kilogramy" /></span></div>
      <label className="fld it-szer"><span className="label">Powód</span><input className="field" value={f.powod} onChange={e => setF({ ...f, powod: e.target.value })} aria-label="Powód" /></label>
      <p className="muted it-szer">{d && ile > 0 ? `Do wypłaty policzy się ${liczba(d.ile + f.znak * ile)} kg. ` : ''}Korekta zmienia tylko wypłatę, stany mięsa zostają bez zmian.</p>
    </Okienko>
  )
}

function CofnijDialog({ r, nazwa, onClose, onZapis }: { r: RozliczeniePlacy; nazwa: string; onClose: () => void; onZapis: () => void }) {
  return (
    <Okienko tytul="Cofnąć rozliczenie?" ikona={<Undo2 size={20} />} etykieta="Cofnij rozliczenie" ok onClose={onClose} onZapis={onZapis} wyslij={() => zalogaApi.cofnij(r.id)}>
      <p className="it-szer"><b>{nazwa}</b>, {zakresPl(r.od, r.do)}, {zl(r.netto)}. Dni i potrącenia wrócą do rozliczenia, a wydrukowany pasek przestanie być ważny.</p>
    </Okienko>
  )
}
