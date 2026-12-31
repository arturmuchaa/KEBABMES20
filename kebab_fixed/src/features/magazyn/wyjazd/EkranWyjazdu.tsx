/**
 * WYJAZD SZTUK (właściciel 31.12.2026): biuro zapowiada mały wyjazd, magazyn skanuje sztuki albo
 * — dopóki sztuki nie mają etykiet — wskazuje partię z tego, co leży na stanie, i klika „Załadowane”.
 * WM i HDI wystawia serwer; kiosk niczego nie drukuje.
 */
import { useEffect, useRef, useState } from 'react'
import { isOfflineError, magazynApi, type PozycjaSztuk, type SkanSztuki, type TowarSztuk, type WyjazdSztuk } from '@/lib/api'
import { grajBlad, grajInny } from '../dzwiek'
import type { PokazAlarm } from '../magazynTypes'
import { PasSkanowania } from '../components/PasSkanowania'
import { kiedy } from './PasekWyjazdu'

const ODMOWY: Record<Exclude<SkanSztuki['result'], 'OK' | 'KTORY_KARTON'>, (r: SkanSztuki) => [string, string]> = {
  JUZ_JEST: () => ['JUŻ ZESKANOWANA', 'Tej sztuki nie liczę drugi raz.'],
  INNY_WYJAZD: () => ['SZTUKA Z INNEGO WYJAZDU', 'Ta sztuka jest już przygotowana do innego wyjazdu.'],
  WYDANA: () => ['SZTUKA JUŻ WYDANA', 'Ta sztuka jest już zapisana jako wydana.'],
  BEZ_PRODUKCJI: () => ['SZTUKA NIE Z PRODUKCJI', 'Sztuka nie została potwierdzona na produkcji.'],
  INNY_WYROB: r => ['TEGO NIE MA W WYJEŹDZIE', `Zeskanowana sztuka ma ${r.kg} kg. Sprawdź rodzaj i wagę na liście.`],
  NADMIAR: r => ['ZA DUŻO SZTUK', `Sztuki ${r.kg} kg są już w komplecie. Odłóż tę sztukę.`],
  CUDZA: r => ['SZTUKA INNEGO KLIENTA', `${r.klient || 'Inny klient'}: weź inną sztukę albo zadzwoń do biura po zgodę.`],
  BRAK_NA_STANIE: () => ['SZTUKI NIE MA NA STANIE', 'Partia tej sztuki jest już rozliczona. Zawołaj biuro.'],
  NIEZNANA: () => ['TO NIE JEST SZTUKA', 'Zeskanuj etykietę sztuki kebabu, nie kartkę kartonu.'],
}
const POWODY = ['Nie mogę znaleźć', 'Klient zmienił', 'Uszkodzone', 'Biuro kazało zmienić']
/** Kartony, z których zabrano sztuki: [numer, sztuk]. */
const zKartonow = (w: WyjazdSztuk) => {
  const m = new Map<string, number>()
  w.pozycje.forEach(p => p.wybrane.forEach(x => { if (x.karton) m.set(x.karton, (m.get(x.karton) ?? 0) + x.qty) }))
  return [...m]
}
const waga = (n: number) => String(n).replace('.', ',')
const jm = (u: string) => (u === 'szt' ? 'szt.' : u)
const ramka = (on = false) => ({ background: on ? 'var(--accentSoft)' : 'var(--panel)', border: `2px solid ${on ? 'var(--accent)' : 'var(--line)'}`, color: 'var(--ink)' })

export function EkranWyjazdu({ wyjazd, zmieniony, onZobaczone, onAlarm, onZmiana, onKoniec }: {
  /** Świeży stan z listy kiosku; undefined = biuro anulowało albo ktoś już załadował. */
  wyjazd: WyjazdSztuk | undefined
  /** Biuro zmieniło wyjazd, a magazynier jeszcze tego nie potwierdził. */ zmieniony: boolean
  onZobaczone: (dzwonek: string) => void; onAlarm: PokazAlarm; onZmiana: () => void; onKoniec: () => void
}) {
  const [w, setW] = useState(wyjazd)
  const [gotowy, setGotowy] = useState<WyjazdSztuk | null>(null)
  const [praca, setPraca] = useState(false)
  const [skanuje, setSkanuje] = useState(false)
  const [ilosc, setIlosc] = useState<{ id: string; nazwa: string; jednostka: string; bylo: number; ile: number; powod: string } | null>(null)
  const [pytaj, setPytaj] = useState(false)
  /** Zeskanowana sztuka bez zapisanego kartonu: skąd ją wyjęto? */
  const [skad, setSkad] = useState<{ kod: string; r: SkanSztuki } | null>(null)
  const lock = useRef(false)
  // Pierwsze otwarcie = zobaczone; późniejszą zmianę biura trzeba potwierdzić na pasku.
  const otwarte = useRef(false)
  useEffect(() => { if (wyjazd && !otwarte.current) { otwarte.current = true; onZobaczone(wyjazd.dzwonek) } }, [wyjazd, onZobaczone])
  useEffect(() => { if (wyjazd) setW(wyjazd) }, [wyjazd])

  const alarmZapisu = (e: unknown) => {
    grajBlad('L')
    onAlarm({ skaner: 'L', ton: 'blad', naglowek: isOfflineError(e) ? 'BRAK SIECI' : 'NIE ZAPISANO', szczegol: e instanceof Error ? e.message : 'Spróbuj jeszcze raz.' })
  }
  const rob = async (f: () => Promise<WyjazdSztuk>, po?: (x: WyjazdSztuk) => void) => {
    if (lock.current) return
    lock.current = true; setPraca(true)
    try { const x = await f(); setW(x); po?.(x) } catch (e) { alarmZapisu(e) } finally { lock.current = false; setPraca(false); onZmiana() }
  }

  if (gotowy) { const kartony = zKartonow(gotowy); return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 p-8 text-center">
      <div className="grid h-24 w-24 place-items-center rounded-full text-[44px] font-extrabold" style={{ background: 'var(--successSoft)', color: 'var(--success)', border: '3px solid var(--success)' }}>✓</div>
      <div className="text-[36px] font-extrabold leading-tight">Załadowane: {gotowy.klient}</div>
      <div className="max-w-[900px] text-[21px] leading-snug">{gotowy.dokumenty ? <>Dokumenty są gotowe: <b>{gotowy.dokumenty.wm}</b>{gotowy.dokumenty.hdi && <> i HDI <b>{gotowy.dokumenty.hdi}</b></>}. Drukuje je biuro.</>
        : gotowy.czeka_na_partie ? 'Biuro poda partię i wtedy wystawi WM i HDI.' : `Dokumenty wystawi biuro.${gotowy.powod ? ` ${gotowy.powod}.` : ''}`}</div>
      {kartony.length > 0 && <div role="status" className="max-w-[900px] rounded-2xl px-7 py-5 text-left" style={{ background: 'var(--ambSoft)', border: '3px solid var(--amb)' }}>
        <div className="text-[24px] font-extrabold" style={{ color: '#92400e' }}>{kartony.length > 1 ? 'Kartony do poprawy' : 'Karton do poprawy'}</div>
        {kartony.map(([nr, n]) => <div key={nr} className="mt-1 text-[21px]"><b>{nr}</b>: zabrano {n} szt.</div>)}
        <div className="mt-2 text-[18px]">Zeskanuj kartkę kartonu, dołóż sztuki albo zmniejsz karton i zważ go ponownie.</div></div>}
      <button type="button" onClick={onKoniec} className="mt-3 h-[76px] rounded-2xl px-12 text-[22px] font-extrabold text-white" style={{ background: 'var(--accent)' }}>Gotowe</button>
    </div>) }
  if (!w || (!wyjazd && !praca)) return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 p-8 text-center">
      <div className="text-[32px] font-extrabold">Tego wyjazdu już nie ma na liście</div>
      <div className="text-[20px]" style={{ color: 'var(--mut)' }}>Biuro go anulowało albo został już załadowany na innym stanowisku.</div>
      <button type="button" onClick={onKoniec} className="h-[76px] rounded-2xl px-12 text-[22px] font-extrabold text-white" style={{ background: 'var(--accent)' }}>Wróć do menu</button>
    </div>)

  const id = w.id
  const pozycje = w.pozycje.filter(p => p.qty > 0), towary = w.towary.filter(t => t.ilosc > 0)
  const gotowe = pozycje.reduce((a, p) => a + p.gotowe, 0)
  const brakSzt = w.szt - gotowe, brakTowaru = towary.filter(t => !t.jest)
  const brak = [brakSzt > 0 && `${brakSzt} szt. kebabu`, ...brakTowaru.map(t => t.nazwa)].filter(Boolean).join(', ')
  const zmianaBiura = w.zmiany.find(z => z.skad === 'biuro')

  const skan = async (kod: string, karton?: string) => {
    setSkad(null)
    try {
      const r = await magazynApi.wyjazdSkan(id, kod, karton)
      if (r.result === 'KTORY_KARTON') { grajInny('L'); setSkad({ kod, r }); return }
      if (r.result === 'OK') { setW(r.wyjazd!); onZmiana(); return }
      const [naglowek, szczegol] = ODMOWY[r.result](r)
      const lagodny = r.result === 'JUZ_JEST'
      if (lagodny) grajInny('L'); else grajBlad('L')
      onAlarm({ skaner: 'L', ton: lagodny ? 'uwaga' : 'blad', naglowek, szczegol })
    } catch (e) { alarmZapisu(e) }
  }
  const zaladuj = (niepelny: boolean) => { setPytaj(false); void rob(() => magazynApi.wyjazdZaladowane(id, niepelny), setGotowy) }
  const zmien = (x: { id: string; nazwa: string; jednostka: string; ile: number }) => setIlosc({ ...x, bylo: x.ile, powod: '' })

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="ekran-wyjazdu">
      {zmieniony && zmianaBiura && <div role="alert" className="hmi-mruga flex min-h-16 shrink-0 items-center gap-4 px-6 py-2" style={{ borderBottom: '2px solid var(--red)' }}>
        <b className="shrink-0 text-[18px] font-extrabold uppercase" style={{ color: '#991B1B' }}>Biuro zmieniło wyjazd</b><span className="flex-1 text-[19px] font-bold">{zmianaBiura.opis}</span>
        <button type="button" onClick={() => onZobaczone(w.dzwonek)} className="h-12 shrink-0 rounded-lg px-6 text-[17px] font-bold text-white" style={{ background: 'var(--red)' }}>Rozumiem</button></div>}
      <div className="flex shrink-0 items-end gap-8 px-6 pt-4">
        <div className="min-w-0 flex-1"><div className="text-[32px] font-extrabold leading-tight">{w.klient}</div>
          <div className="text-[18px]" style={{ color: 'var(--mut)' }}>{[`Wyjazd ${kiedy(w.data)}`, w.plate && `auto ${w.plate}`, w.uwagi].filter(Boolean).join(', ')}</div></div>
        <div className="shrink-0 text-[32px] font-extrabold" data-testid="postep">{gotowe} z {w.szt} szt.</div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-6 py-4">
        {pozycje.map(p => <Pozycja key={p.id} p={p} praca={praca || skanuje} onIlosc={() => zmien({ id: p.id, nazwa: `${waga(p.kg_per_unit)} kg ${p.receptura}`, jednostka: 'szt.', ile: p.qty })}
          onPartia={(z, ile) => void rob(() => magazynApi.wyjazdPartia(id, p.id, z, ile))} onCofnij={x => void rob(() => magazynApi.wyjazdCofnij(id, x))} onBez={ile => void rob(() => magazynApi.wyjazdBezPartii(id, p.id, ile))} />)}
        {towary.length > 0 && <section className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))' }}>{towary.map(t =>
          <Towar key={t.id} t={t} praca={praca} onJest={() => void rob(() => magazynApi.wyjazdTowar(id, t.id, !t.jest))} onIlosc={() => zmien({ id: t.id, nazwa: t.nazwa, jednostka: jm(t.jednostka), ile: t.ilosc })} />)}</section>}
      </div>
      <div className="shrink-0 px-6 pb-4">
        <button type="button" disabled={praca || skanuje || !gotowe} onClick={() => (brak ? setPytaj(true) : zaladuj(false))} className="min-h-[76px] w-full rounded-2xl px-6 py-3 text-[23px] font-extrabold leading-snug"
          style={!gotowe ? { background: 'var(--line)', color: 'var(--mut)' } : brak ? { ...ramka(), borderColor: 'var(--ambLine)', background: 'var(--ambSoft)' } : { background: 'var(--success)', color: '#fff' }}>
          {praca || skanuje ? 'Zapisuję…' : brak ? `Załadowane (brakuje: ${brak})` : 'Załadowane'}</button>
      </div>
      <PasSkanowania placeholder="Skanuj etykietę sztuki…" podpis="System sprawdzi rodzaj, wagę i partię." onSkan={k => skan(k)} disabled={praca || !!ilosc || pytaj || !!skad} onPendingChange={setSkanuje} />

      {skad && <Okno tytul="Skąd jest ta sztuka?" onZamknij={() => setSkad(null)}>
        <p className="text-[19px] leading-snug">{skad.r.kg} kg, partia <b>{skad.r.partia}</b>. Wybierz karton, z którego ją wyjęto.</p>
        <div className="mt-5 grid grid-cols-2 gap-3">{skad.r.miejsca?.map(m => <button key={m.pallet_id} type="button" onClick={() => void skan(skad.kod, m.pallet_id)} className="min-h-[84px] rounded-2xl px-5 text-left" style={ramka()}>
          <b className="block text-[24px] leading-snug">{m.karton ? `Karton ${m.karton}` : 'Luzem'}</b><span className="text-[16px]">{m.szt} szt.</span></button>)}</div></Okno>}
      {pytaj && <Okno tytul="Auto jedzie bez całości?" onZamknij={() => setPytaj(false)}>
        <p className="text-[21px] leading-snug">Brakuje: <b>{brak}</b>. Dokumenty powstaną tylko na to, co jest przygotowane.</p>
        <div className="mt-6 flex gap-3"><button type="button" onClick={() => setPytaj(false)} className="h-[72px] flex-1 rounded-2xl text-[20px] font-bold" style={ramka()}>Wróć</button>
          <button type="button" onClick={() => zaladuj(true)} className="h-[72px] flex-1 rounded-2xl text-[20px] font-extrabold text-white" style={{ background: 'var(--accent)' }}>Tak, auto jedzie</button></div></Okno>}
      {ilosc && <Okno tytul={`Zmień ilość: ${ilosc.nazwa}`} onZamknij={() => setIlosc(null)}>
        <div className="flex items-center justify-center gap-6">
          <button type="button" aria-label="Mniej" disabled={ilosc.ile <= 0} onClick={() => setIlosc({ ...ilosc, ile: Math.max(0, ilosc.ile - 1) })} className="h-[84px] w-[110px] rounded-2xl text-[40px] font-bold disabled:opacity-40" style={ramka()}>−</button>
          <div className="w-[240px] text-center"><div className="hmi-v10-mono text-[60px] font-bold leading-none">{waga(ilosc.ile)}</div><div className="mt-1 text-[17px]" style={{ color: 'var(--mut)' }}>{ilosc.jednostka}, było {waga(ilosc.bylo)}</div></div>
          <button type="button" aria-label="Więcej" onClick={() => setIlosc({ ...ilosc, ile: ilosc.ile + 1 })} className="h-[84px] w-[110px] rounded-2xl text-[40px] font-bold" style={ramka()}>+</button></div>
        <div className="mt-6 text-[17px] font-bold">Dlaczego?</div>
        <div className="mt-2 grid grid-cols-2 gap-3">{POWODY.map(x => <button key={x} type="button" aria-pressed={ilosc.powod === x} onClick={() => setIlosc({ ...ilosc, powod: x })} className="min-h-[64px] rounded-xl px-4 text-[18px] font-bold" style={ramka(ilosc.powod === x)}>{x}</button>)}</div>
        <button type="button" disabled={praca || !ilosc.powod || ilosc.ile === ilosc.bylo} onClick={() => { const z = ilosc; void rob(() => magazynApi.wyjazdIlosc(id, z.id, z.ile, z.powod), () => setIlosc(null)) }}
          className="mt-6 h-[76px] w-full rounded-2xl text-[21px] font-extrabold text-white disabled:opacity-40" style={{ background: 'var(--accent)' }}>Zapisz, biuro to zobaczy</button></Okno>}
    </div>
  )
}

function Pozycja({ p, praca, onIlosc, onPartia, onCofnij, onBez }: { p: PozycjaSztuk; praca: boolean; onIlosc: () => void
  onPartia: (z: { goods_id: string; pallet_id: string | null }, ile: number) => void; onCofnij: (id: string) => void; onBez: (ile: number) => void }) {
  const zostalo = p.qty - p.gotowe, komplet = zostalo <= 0
  const skany = p.wybrane.filter(x => x.unit_id), reczne = p.wybrane.filter(x => !x.unit_id)
  return (
    <section className="shrink-0 rounded-2xl p-4 px-5" data-testid="pozycja-wyjazdu" style={{ background: komplet ? 'var(--successSoft)' : 'var(--panel)', border: `2px solid ${komplet ? 'var(--successLine)' : 'var(--accentLine)'}` }}>
      <div className="flex items-center gap-6">
        <div className="w-[330px] shrink-0"><div className="text-[28px] font-extrabold leading-tight">{p.qty} szt. po {waga(p.kg_per_unit)} kg</div><div className="text-[17px] leading-snug">{p.rodzaj} {p.receptura}</div></div>
        <div className="min-w-0 flex-1 text-[18px] font-semibold leading-snug">{komplet && p.wybrane.length ? `Partia ${[...new Set(p.wybrane.map(x => x.partia))].join(', ')}` : komplet ? 'Partię poda biuro' : p.zrodla?.length ? 'Zeskanuj sztukę albo wybierz partię i karton, z którego bierzesz' : 'Na stanie nie ma takiej sztuki. Zawołaj biuro.'}</div>
        <button type="button" disabled={praca} onClick={onIlosc} className="h-[56px] shrink-0 rounded-xl px-5 text-[17px] font-bold" style={ramka()}>Zmień ilość</button>
        <b className="w-[110px] shrink-0 text-right text-[22px]" style={komplet ? { color: '#166534' } : undefined}>{komplet ? 'Gotowe' : `${p.gotowe} z ${p.qty}`}</b>
      </div>
      <div className="mt-3 flex flex-wrap gap-3">
        {skany.map(x => <span key={x.id} className="flex min-h-[72px] items-center gap-3 rounded-xl px-4" style={ramka(true)}><span><b className="block text-[19px] leading-snug">{x.partia}</b><span className="text-[15px]">zeskanowana{x.karton && `, karton ${x.karton}`}</span></span>
          <button type="button" disabled={praca} onClick={() => onCofnij(x.id)} className="h-11 rounded-lg px-3 text-[15px] font-bold" style={ramka()}>Cofnij</button></span>)}
        {(p.zrodla ?? []).map(z => {
          const ile = reczne.find(x => x.goods_id === z.goods_id && x.pallet_id === z.pallet_id)?.qty ?? 0
          if (!ile && komplet) return null
          return <span key={z.goods_id + z.pallet_id} className="flex min-h-[72px] items-stretch overflow-hidden rounded-xl" style={ramka(ile > 0)}>
            <button type="button" disabled={praca} aria-pressed={ile > 0} onClick={() => onPartia(z, ile && !zostalo ? 0 : Math.min(z.szt, ile + zostalo))} className="px-5 py-2 text-left">
              <b className="block text-[21px] leading-snug">{z.partia}</b><span className="text-[16px]">{`${z.karton ? `karton ${z.karton}` : 'luzem'}, ${ile ? `biorę ${ile} z ${z.szt} szt.` : `${z.szt} szt.`}`}{z.obcy && ` (${z.obcy})`}</span></button>
            {ile > 0 && <button type="button" disabled={praca} aria-label={`Mniej z partii ${z.partia}`} onClick={() => onPartia(z, ile - 1)} className="w-[60px] text-[28px] font-bold" style={{ borderLeft: '2px solid var(--accentLine)' }}>−</button>}
          </span>
        })}
        {(zostalo > 0 || p.bez_partii > 0) && <button type="button" disabled={praca} aria-pressed={p.bez_partii > 0} onClick={() => onBez(p.bez_partii ? 0 : zostalo)} className="ml-auto min-h-[72px] rounded-xl px-5 text-left" style={{ ...ramka(p.bez_partii > 0), borderStyle: 'dashed' }}>
          <b className="block text-[17px] leading-snug">{p.bez_partii ? `Partię poda biuro (${p.bez_partii} szt.)` : 'Nie wiem, partię poda biuro'}</b><span className="text-[15px]">dokumenty poczekają</span></button>}
      </div>
    </section>
  )
}

function Towar({ t, praca, onJest, onIlosc }: { t: TowarSztuk; praca: boolean; onJest: () => void; onIlosc: () => void }) {
  return <div className="flex items-stretch overflow-hidden rounded-2xl" style={{ background: t.jest ? 'var(--successSoft)' : 'var(--panel)', border: `2px solid ${t.jest ? 'var(--successLine)' : 'var(--line)'}` }}>
    <button type="button" aria-pressed={t.jest} disabled={praca} onClick={onJest} className="flex min-w-0 flex-1 items-center gap-4 p-4 text-left">
      <span className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-[24px] font-bold text-white" style={{ background: t.jest ? 'var(--success)' : 'var(--panel)', border: `2px solid ${t.jest ? 'var(--success)' : 'var(--mut)'}` }} aria-hidden>{t.jest ? '✓' : ''}</span>
      <span className="min-w-0 flex-1"><b className="block text-[19px] leading-snug">{t.nazwa}</b>{t.klienta && <span className="text-[15px]" style={{ color: 'var(--mut)' }}>własność klienta</span>}</span>
      <b className="shrink-0 text-[21px]">{waga(t.ilosc)} {jm(t.jednostka)}</b></button>
    <button type="button" disabled={praca} onClick={onIlosc} className="px-4 text-[15px] font-bold" style={{ borderLeft: '2px solid var(--line)' }}>Zmień<br />ilość</button></div>
}

function Okno({ tytul, onZamknij, children }: { tytul: string; onZamknij: () => void; children: React.ReactNode }) {
  return <div className="absolute inset-0 z-40 grid place-items-center p-6" style={{ background: 'rgba(15,23,42,.45)' }}>
    <div role="dialog" aria-modal="true" aria-label={tytul} className="w-full max-w-[720px] rounded-2xl p-7" style={{ background: 'var(--panel)' }}>
      <div className="mb-5 flex items-start gap-4"><h2 className="flex-1 text-[25px] font-extrabold leading-tight">{tytul}</h2><button type="button" onClick={onZamknij} className="h-11 rounded-lg px-4 text-[16px] font-bold" style={ramka()}>Zamknij</button></div>
      {children}</div></div>
}
