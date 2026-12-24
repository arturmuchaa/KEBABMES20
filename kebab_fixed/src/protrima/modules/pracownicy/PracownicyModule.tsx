import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Archive, Plus, RefreshCw, RotateCcw, Search, Users } from 'lucide-react'
import { useApp, CommandBar, Dialog, type Cmd } from '../../shell/context'
import { Pusto } from '../../ui/Pusto'
import { SzkieletWierszy } from '../../ui/Szkielet'
import { FlagIcon } from '../../ui/Glyphs'
import { zalogaApi, type GrupaPracy, type Pracownik } from '@/lib/api'
import { GRUPA } from './model'
import { Grupy } from './Tydzien'

type Props = { active: boolean; setCtx: (n: React.ReactNode) => void; setCmds: (c: Cmd[]) => void }
const DZIALY = [['rozbior', 'Rozbiór'], ['produkcja', 'Produkcja'], ['masowanie', 'Masowanie'], ['pakowanie', 'Pakowanie'], ['wydanie', 'Wydanie'], ['magazyn', 'Magazyn']] as const
const kw = (n: number, m = 2) => n.toLocaleString('pl-PL', { minimumFractionDigits: 2, maximumFractionDigits: m })
const stawka = (p: Pracownik) => p.role !== 'WORKER_GENERAL' ? [p.ratePerKg, 'kg'] as const : p.payMode === 'daily' ? [p.ratePerDay, 'dzień'] as const : [p.ratePerHour, 'h'] as const
const COLS = 6

/** Kartoteka pracowników: stawki, działy, podpisy. Zwolniony idzie do archiwum, historia zostaje. */
export function PracownicyModule({ active, setCtx, setCmds }: Props) {
  const app = useApp()
  const [lista, setLista] = useState<Pracownik[] | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [szukaj, setSzukaj] = useState('')
  const [grupa, setGrupa] = useState<GrupaPracy>('WORKER_DEBONING')
  const [archiwum, setArchiwum] = useState(false)
  const [okno, setOkno] = useState<Pracownik | 'nowy' | null>(null)
  const wczytaj = useCallback(() => { zalogaApi.pracownicy().then(l => { setLista(l); setBlad(null) }).catch(e => setBlad(e instanceof Error ? e.message : 'Nie udało się pobrać pracowników')) }, [])
  useEffect(() => { if (active) wczytaj() }, [active, wczytaj])
  const cmds = useMemo<Cmd[]>(() => [
    { id: 'nowy', group: 1, primary: true, label: 'Dodaj pracownika…', icon: <Plus size={17} />, run: () => setOkno('nowy') },
    { id: 'reload', group: 4, label: 'Odśwież', icon: <RefreshCw size={17} />, run: wczytaj },
  ], [wczytaj])
  useEffect(() => { if (active) setCmds(cmds) }, [active, cmds, setCmds])
  const pracuja = (lista ?? []).filter(p => p.active).length
  useEffect(() => { if (active) setCtx(<span>Pracuje: <b>{pracuja}</b></span>) }, [active, pracuja, setCtx])
  const q = szukaj.trim().toLowerCase()
  const pasuja = (lista ?? []).filter(p => p.active !== archiwum && (!q || `${p.name} ${p.fullName}`.toLowerCase().includes(q)))
  const widoczne = pasuja.filter(p => p.role === grupa)
  return (
    <>
      <CommandBar title="Kartoteka pracowników" cmds={cmds} />
      <div className="toolbar" role="toolbar" aria-label="Filtry">
        <Grupy grupa={grupa} onZmiana={setGrupa} ile={g => pasuja.filter(p => p.role === g).length} />
        <div className="field-wrap search"><Search size={15} /><input className="field" placeholder="Nazwisko…" value={szukaj} onChange={e => setSzukaj(e.target.value)} aria-label="Szukaj pracownika" /></div>
        <div className="seg" role="group" aria-label="Którzy"><button aria-pressed={!archiwum} onClick={() => setArchiwum(false)}>Pracują <span className="count">{pracuja}</span></button>
          <button aria-pressed={archiwum} onClick={() => setArchiwum(true)}>Archiwum <span className="count">{(lista?.length ?? 0) - pracuja}</span></button></div>
      </div>
      <div className="workarea"><div className="list-pane" style={{ flex: 1 }}><div className="tbl-wrap"><table className="tbl" role="grid" aria-label="Pracownicy">
        <thead><tr><th>Pracownik</th><th>Na dokumentach</th><th className="num">Stawka</th><th>Dodatek za weekend</th><th>Umowa</th><th>Działy</th></tr></thead>
        {!lista && <tbody>{blad ? <tr><td colSpan={COLS}><Pusto ikona={<Users size={20} />} tytul="Nie udało się pobrać pracowników" akcja={<button className="btn sm" onClick={wczytaj}>Spróbuj ponownie</button>}>{blad}</Pusto></td></tr> : <SzkieletWierszy kolumny={COLS} wiersze={8} />}</tbody>}
        {lista && !widoczne.length && <tbody><tr><td colSpan={COLS}><Pusto ikona={<Users size={20} />} tytul={q ? 'Nikt nie pasuje' : archiwum ? 'Nikogo z tej grupy nie ma w archiwum' : 'Nie ma jeszcze nikogo w tej grupie'} /></td></tr></tbody>}
        {!!widoczne.length && <tbody>
          {widoczne.map(p => { const [s, jm] = stawka(p); return (
            <tr key={p.id} className="row" onClick={() => setOkno(p)}>
              <td className="strong"><button className="pr-link" onClick={e => { e.stopPropagation(); setOkno(p) }}>{p.name}</button></td><td>{p.fullName || <span className="faint">—</span>}</td>
              <td className="num">{s ? `${kw(s, 4)} zł/${jm}` : <span className="tag warn">bez stawki</span>}</td>
              <td>{[p.saturdayBonusEnabled && `sobota +${kw(p.saturdayBonusPerHour)} zł/h`, p.sundayBonusEnabled && `niedziela +${kw(p.sundayBonusPerHour)} zł/h`].filter(Boolean).join(', ') || <span className="faint">—</span>}</td>
              <td>{p.contractType === 'praca' ? 'o pracę' : 'zlecenie'}{p.payPeriod === 'monthly' && ', wypłata co miesiąc'}</td>
              <td>{DZIALY.filter(([k]) => p.departments.includes(k)).map(([, n]) => n).join(', ') || <span className="faint">—</span>}</td>
            </tr>) })}</tbody>}
      </table></div></div></div>
      {okno && <Karta p={okno === 'nowy' ? null : okno} grupa={grupa} nazwy={(lista ?? []).filter(x => x.active && (okno === 'nowy' || x.id !== okno.id)).map(x => x.name.trim().toLowerCase())} onClose={() => setOkno(null)}
        onZapis={(p, co) => { wczytaj(); setGrupa(p.role); app.toast({ kind: 'ok', title: `${co}: ${p.name}` }) }} />}
    </>
  )
}

const zP = (n: number) => (n ? String(n).replace('.', ',') : '')
const naL = (t: string) => { const n = Number(t.replace(/\s/g, '').replace(',', '.') || 0); return Number.isFinite(n) && n >= 0 ? n : NaN }
function Karta({ p, grupa, nazwy, onClose, onZapis }: { p: Pracownik | null; grupa: GrupaPracy; nazwy: string[]; onClose: () => void; onZapis: (p: Pracownik, co: string) => void }) {
  const [f, setF] = useState(() => ({
    name: p?.name ?? '', fullName: p?.fullName ?? '', role: p?.role ?? grupa, payMode: p?.payMode ?? 'hourly', payPeriod: p?.payPeriod ?? 'weekly',
    kg: zP(p?.ratePerKg ?? 0), godz: zP(p?.ratePerHour ?? 0), dzien: zP(p?.ratePerDay ?? 0), sob: p?.saturdayBonusEnabled ? zP(p.saturdayBonusPerHour) : '', nd: p?.sundayBonusEnabled ? zP(p.sundayBonusPerHour) : '',
    contractType: p?.contractType ?? 'zlecenie', koszt: zP(p?.employerCostAmount ?? 0), pin: '', departments: p?.departments ?? [], crewSize: p?.crewSize ?? 1,
    isWrapper: !!p?.isWrapper, canSignPerformed: !!p?.canSignPerformed, canSignChecked: !!p?.canSignChecked,
  }))
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const ust = (x: Partial<typeof f>) => setF(s => ({ ...s, ...x }))
  const ogolny = f.role === 'WORKER_GENERAL', dniowka = ogolny && f.payMode === 'daily'
  const liczby = { kg: naL(f.kg), godz: naL(f.godz), dzien: naL(f.dzien), sob: naL(f.sob), nd: naL(f.nd), koszt: naL(f.koszt) }
  const powtorka = nazwy.includes(f.name.trim().toLowerCase())
  const ok = !!f.name.trim() && !Object.values(liczby).some(Number.isNaN) && (!f.pin || /^\d{4,8}$/.test(f.pin))
  const wyslij = async (fn: () => Promise<Pracownik>, co: string) => {
    if (lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try { onZapis(await fn(), co); onClose() } catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać'); lock.current = false; setBusy(false) }
  }
  const zapisz = () => { if (ok) void wyslij(() => zalogaApi.zapiszPracownika({
    name: f.name.trim(), fullName: f.fullName.trim(), role: f.role, payMode: f.payMode, payPeriod: f.payPeriod, ratePerKg: liczby.kg, ratePerHour: liczby.godz, ratePerDay: liczby.dzien,
    saturdayBonusEnabled: liczby.sob > 0, saturdayBonusPerHour: liczby.sob, sundayBonusEnabled: liczby.nd > 0, sundayBonusPerHour: liczby.nd,
    contractType: f.contractType, employerCostAmount: liczby.koszt, departments: f.departments, crewSize: f.crewSize, isWrapper: f.isWrapper,
    canSignPerformed: f.canSignPerformed, canSignChecked: f.canSignChecked, ...(f.pin ? { pin: f.pin } : {}),
  }, p?.id), p ? 'Zapisano' : 'Dodano') }
  const pole = (k: 'kg' | 'godz' | 'dzien' | 'sob' | 'nd' | 'koszt', n: string, jm: string) => (
    <label className="fld"><span className="label">{n}</span><span className="it-in"><input className={`field num${Number.isNaN(liczby[k]) ? ' invalid' : ''}`} inputMode="decimal" value={f[k]} onChange={e => ust({ [k]: e.target.value })} aria-label={n} /><span className="muted">{jm}</span></span></label>)
  const chk = (k: 'isWrapper' | 'canSignPerformed' | 'canSignChecked', n: string) => <label className="ko-chk"><input type="checkbox" className="cbx" checked={f[k]} onChange={e => ust({ [k]: e.target.checked })} /> {n}</label>
  return (
    <Dialog wide title={p ? p.name : 'Nowy pracownik'} icon={<Users size={20} />} onClose={onClose}
      footer={<>{p && <button className="btn" disabled={busy} style={{ marginRight: 'auto' }} onClick={() => void wyslij(() => zalogaApi.zapiszPracownika({ active: !p.active }, p.id), p.active ? 'Przeniesiono do archiwum' : 'Przywrócono')}>{p.active ? <><Archive size={15} />Do archiwum</> : <><RotateCcw size={15} />Przywróć</>}</button>}
        <button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={!ok || busy} onClick={zapisz}>{p ? 'Zapisz' : 'Dodaj pracownika'}</button></>}>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      <form className="it-form" onSubmit={e => { e.preventDefault(); zapisz() }}>
        <label className="fld"><span className="label">Nazwa w programie</span><input className="field" value={f.name} onChange={e => ust({ name: e.target.value })} data-autofocus aria-label="Nazwa w programie" />{powtorka && <span className="warn-ink">Ktoś już ma taką nazwę</span>}</label>
        <label className="fld"><span className="label">Imię i nazwisko na dokumentach</span><input className="field" value={f.fullName} onChange={e => ust({ fullName: e.target.value })} aria-label="Imię i nazwisko na dokumentach" /></label>
        <h4 className="it-szer">Wynagrodzenie</h4>
        <div className="fld"><span className="label">Grupa</span><div className="seg" role="group" aria-label="Grupa">{(Object.keys(GRUPA) as GrupaPracy[]).map(r => <button key={r} type="button" aria-pressed={f.role === r} onClick={() => ust({ role: r })}>{GRUPA[r]}</button>)}</div></div>
        {ogolny ? <div className="fld"><span className="label">Płatne za</span><div className="seg" role="group" aria-label="Płatne za"><button type="button" aria-pressed={!dniowka} onClick={() => ust({ payMode: 'hourly' })}>godzinę</button><button type="button" aria-pressed={dniowka} onClick={() => ust({ payMode: 'daily' })}>dzień</button></div></div>
          : <div className="fld"><span className="label">Osób na stanowisku</span><div className="seg" role="group" aria-label="Osób na stanowisku">{[1, 2].map(n => <button key={n} type="button" aria-pressed={f.crewSize === n} onClick={() => ust({ crewSize: n })}>{n}</button>)}</div></div>}
        {!ogolny ? pole('kg', 'Stawka', 'zł/kg') : dniowka ? pole('dzien', 'Stawka', 'zł/dzień') : pole('godz', 'Stawka', 'zł/h')}
        {ogolny && !dniowka ? <div className="pr-dwa">{pole('sob', 'Dodatek za sobotę', 'zł/h')}{pole('nd', 'Dodatek za niedzielę', 'zł/h')}</div> : <span />}
        <div className="fld"><span className="label">Umowa</span><div className="seg" role="group" aria-label="Umowa">{[['zlecenie', 'zlecenie'], ['praca', 'o pracę']].map(([k, n]) => <button key={k} type="button" aria-pressed={f.contractType === k} onClick={() => ust({ contractType: k })}>{n}</button>)}</div></div>
        {pole('koszt', 'Koszty pracodawcy', 'zł/mies.')}
        <div className="fld"><span className="label">Wypłata</span><div className="seg" role="group" aria-label="Wypłata">{([['weekly', 'co tydzień'], ['monthly', 'co miesiąc']] as const).map(([k, n]) => <button key={k} type="button" aria-pressed={f.payPeriod === k} onClick={() => ust({ payPeriod: k })}>{n}</button>)}</div></div>
        {p && <p className="muted it-szer">Nowa stawka obejmie wszystkie dni, które nie są jeszcze rozliczone.</p>}
        <h4 className="it-szer">Hala</h4>
        <div className="fld it-szer"><span className="label">Panele, do których się loguje</span><div className="pr-dzialy">{DZIALY.map(([k, n]) => <label key={k} className="ko-chk"><input type="checkbox" className="cbx" checked={f.departments.includes(k)} onChange={() => ust({ departments: f.departments.includes(k) ? f.departments.filter(x => x !== k) : [...f.departments, k] })} /> {n}</label>)}</div></div>
        <label className="fld"><span className="label">{p ? 'Nowy PIN' : 'PIN'}</span><input className={`field${f.pin && !/^\d{4,8}$/.test(f.pin) ? ' invalid' : ''}`} inputMode="numeric" maxLength={8} autoComplete="off" value={f.pin} onChange={e => ust({ pin: e.target.value })} placeholder={p ? 'puste = bez zmian' : '4–8 cyfr'} aria-label="PIN" /></label>
        <div className="fld"><span className="label">Uprawnienia</span>{chk('isWrapper', 'Foliuje kebaby')}{chk('canSignPerformed', 'Podpisuje HACCP: wykonał')}{chk('canSignChecked', 'Podpisuje HACCP: sprawdził')}</div>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
