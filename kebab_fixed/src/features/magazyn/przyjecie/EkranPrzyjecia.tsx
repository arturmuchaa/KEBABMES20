/**
 * Przyjęcie dostawy na magazynie (właściciel 25.12.2026): biuro wpisuje dostawę z dokumentów kierowcy,
 * magazyn widzi, co przyjechało, mierzy temperatury i podpisuje przyjęcie („Wykonał” na karcie 1.1.1).
 * „Sprawdził” podpisuje biuro. Bez liczenia przywiezionych pojemników — decyzja właściciela.
 *
 * „Komora” to komora ładunkowa AUTA dostawcy: karta stawia ją obok książki mycia pojazdu, a nasza
 * chłodnia ma własną kartę temperatur.
 */
import { useEffect, useState } from 'react'
import { magazynApi, type DostawaHala } from '@/lib/api'
import { NumPad } from '@/features/masownia/components/NumPad'
import { KlawiaturaHmi } from '../KlawiaturaHmi'
import { KartaDostawy } from './KartaDostawy'
import { PodpisPrzyjecia } from './PodpisPrzyjecia'
import { ZapisanePrzyjecia } from './ZapisanePrzyjecia'
import {
  czegoBrakuje, czyTemperatura, doZapisu, kgPl, liczba, POLA, poprawnyWpis, progDostawy, pustySzkic, wymagaOpisu,
  type PoleLiczby, type Szkic,
} from './model'

/** Zaczęte pomiary przeżywają wyjście na inny ekran (np. szybki skan kartonu). */
const szkice = new Map<string, Szkic>()

export function EkranPrzyjecia({ czekaja, przyjete, wczytane, blad, onZmiana }: {
  czekaja: DostawaHala[]; przyjete: DostawaHala[]; wczytane: boolean; blad: boolean; onZmiana: () => Promise<void> | void
}) {
  const [wybrana, setWybrana] = useState<string | null>(null)
  const [zapisano, setZapisano] = useState('')
  /** Bez wyboru: czeka dostawa → przyjmowanie, nic nie czeka → zapisane. */
  const [widok, setWidok] = useState<'czekaja' | 'zapisane' | null>(null)
  const d = czekaja.find(x => x.id === wybrana) ?? czekaja[0]

  if (!wczytane) return <Srodek tytul={blad ? 'Brak połączenia z serwerem' : 'Wczytuję dostawy…'} opis={blad ? 'Lista pojawi się sama, gdy wróci sieć.' : ''} />
  const zapisane = (widok ?? (d ? 'czekaja' : 'zapisane')) === 'zapisane'
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {blad ? <div role="status" className="px-6 py-2 font-bold" style={{ background: 'var(--redSoft)', color: 'var(--red)' }}>Brak połączenia — lista może być nieaktualna.</div> : null}
      {zapisano ? <div role="status" className="px-6 py-3 text-[18px] font-bold" style={{ background: 'var(--successSoft)', borderBottom: '1px solid var(--successLine)', color: '#166534' }}>{zapisano}</div> : null}
      <div className="flex shrink-0 gap-3 px-6 pt-4" role="group" aria-label="Widok przyjęć">
        {([['czekaja', czekaja.length ? `Do przyjęcia: ${czekaja.length}` : 'Do przyjęcia'], ['zapisane', 'Zapisane przyjęcia']] as const).map(([v, t]) => {
          const aktywny = zapisane === (v === 'zapisane')
          return <button key={v} type="button" aria-pressed={aktywny} onClick={() => { setWidok(v); setZapisano('') }}
            className={`min-h-14 shrink-0 rounded-xl px-6 text-[17px] font-bold${v === 'czekaja' && !aktywny && czekaja.length ? ' hmi-mruga' : ''}`}
            style={{ background: aktywny ? 'var(--accentSoft)' : 'var(--panel)', border: `2px solid ${aktywny ? 'var(--accent)' : 'var(--line)'}` }}>{t}</button>
        })}
      </div>
      {!zapisane && czekaja.length > 1 ? (
        <div className="flex shrink-0 gap-3 overflow-x-auto px-6 pt-3" role="group" aria-label="Dostawy do przyjęcia">
          {czekaja.map(x => (
            <button key={x.id} type="button" aria-pressed={x.id === d.id} onClick={() => setWybrana(x.id)}
              className="min-h-14 shrink-0 rounded-xl px-5 text-left"
              style={{ background: x.id === d.id ? 'var(--accentSoft)' : 'var(--panel)', border: `2px solid ${x.id === d.id ? 'var(--accent)' : 'var(--line)'}` }}>
              <b className="block text-[17px]">{x.supplier}</b>
              <span className="text-[14px]" style={{ color: 'var(--mut)' }}>{x.no}, {kgPl(x.kg)} kg</span>
            </button>
          ))}
        </div>
      ) : null}
      {zapisane ? <ZapisanePrzyjecia wersja={przyjete.map(x => x.id).join(',')} />
        : d ? <Dostawa key={d.id} d={d} onGotowe={async t => { setZapisano(t); setWybrana(null); setWidok(null); await onZmiana() }} onZmiana={onZmiana} />
          : <Srodek tytul="Żadna dostawa nie czeka" opis="Gdy biuro wpisze nową dostawę, panel zagra i zacznie mrugać." />}
    </div>
  )
}

function Srodek({ tytul, opis }: { tytul: string; opis: string }) {
  return <div className="grid min-h-0 flex-1 place-items-center p-6 text-center"><div>
    <div className="text-[30px] font-extrabold">{tytul}</div>
    {opis ? <p className="mt-2 text-[18px]" style={{ color: 'var(--mut)' }}>{opis}</p> : null}</div></div>
}

function Dostawa({ d, onGotowe, onZmiana }: { d: DostawaHala; onGotowe: (t: string) => Promise<void>; onZmiana: () => Promise<void> | void }) {
  const [s, setS] = useState<Szkic>(() => szkice.get(d.id) ?? pustySzkic())
  const [pole, setPole] = useState<PoleLiczby>(() => POLA.find(p => s.pola[p] === '') ?? 'tempMeat')
  const [odmowa, setOdmowa] = useState(false)
  const [klawiatura, setKlawiatura] = useState(false)
  const [podpis, setPodpis] = useState(false)
  useEffect(() => { szkice.set(d.id, s) }, [d.id, s])

  const prog = progDostawy(d)
  const brak = czegoBrakuje(d, s, odmowa)
  const wpisz = (t: string) => { if (poprawnyWpis(pole, t)) { setS(x => ({ ...x, pola: { ...x.pola, [pole]: t } })) } }
  const nastepne = POLA[POLA.indexOf(pole) + 1]

  /** Rzuca przy błędzie — okno podpisu zostaje i pokazuje, co poszło nie tak (np. zły PIN). */
  async function zapisz(workerId: string, pin: string) {
    try {
      await magazynApi.przyjmij(d.id, { ...doZapisu(d, s, odmowa), workerId, pin })
    } catch (e) { void onZmiana(); throw e }
    szkice.delete(d.id)
    await onGotowe(odmowa ? `Zapisano odmowę przyjęcia: ${d.supplier}. Zadzwoń do biura.` : `Dostawa przyjęta i podpisana: ${d.supplier}, ${kgPl(d.kg)} kg.`)
  }

  const rysujPole = ({ p, nazwa, jednostka }: { p: PoleLiczby; nazwa: string; jednostka?: string }) => {
    const n = liczba(s.pola[p])
    const temp = czyTemperatura(p)
    const zle = temp && n !== null && n > prog.maxC
    const wybrane = pole === p
    return (
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <button type="button" aria-pressed={wybrane} aria-label={nazwa} onClick={() => setPole(p)}
          className="flex min-h-[82px] w-full flex-col justify-center rounded-xl px-4 text-left"
          style={{ background: zle ? 'var(--redSoft)' : 'var(--panel)',
            border: `2px solid ${wybrane ? 'var(--accent)' : zle ? 'var(--red)' : 'var(--line)'}`,
            boxShadow: wybrane ? '0 0 0 3px var(--accentSoft)' : undefined }}>
          <span className="text-[14px] font-semibold" style={{ color: 'var(--mut)' }}>{nazwa}</span>
          <span className="hmi-v10-mono text-[30px] font-bold leading-tight" data-testid={`pole-${p}`}
            style={{ color: zle ? 'var(--red)' : 'var(--ink)' }}>
            {s.pola[p].replace('-', '−') || '—'}{jednostka && s.pola[p] ? <small className="text-[17px]"> {jednostka}</small> : null}
          </span>
        </button>
        <span className="min-h-[20px] px-1 text-[14px] font-semibold" style={{ color: zle ? 'var(--red)' : 'var(--mut)' }}>
          {temp ? (zle ? `Za ciepło, norma ${prog.opis}` : `Norma ${prog.opis}`) : ''}
        </span>
      </div>
    )
  }
  const rysujWybor = ({ nazwa, wartosc, tak, nie, onZmien }: { nazwa: string; wartosc: 'bz' | 'N' | null; tak: string; nie: string; onZmien: (v: 'bz' | 'N') => void }) => (
    <div className="flex items-center gap-3" role="group" aria-label={nazwa}>
      <span className="min-w-0 flex-1 text-[16px] font-semibold">{nazwa}</span>
      {([['bz', tak], ['N', nie]] as const).map(([v, t]) => (
        <button key={v} type="button" aria-pressed={wartosc === v} onClick={() => onZmien(v)}
          className="min-h-[52px] w-[148px] rounded-xl px-3 text-[16px] font-bold"
          style={{ background: wartosc !== v ? 'var(--panel)' : v === 'bz' ? 'var(--success)' : 'var(--red)', color: wartosc === v ? '#fff' : 'var(--ink)',
            border: `1.5px solid ${wartosc !== v ? 'var(--line)' : v === 'bz' ? 'var(--success)' : 'var(--red)'}` }}>{t}</button>
      ))}
    </div>
  )

  const opisPotrzebny = odmowa || wymagaOpisu(d, s)
  return (
    <div className="grid min-h-0 flex-1 gap-5 p-5 px-6" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(560px, 940px)' }}>
      <KartaDostawy d={d} />

      <section className="flex min-h-0 flex-col gap-3">
        {/* Przewijają się pola; przyciski na dole są widoczne zawsze, także na niskim monitorze. */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-1">
        <div className="flex flex-wrap gap-5">
          <div className="flex min-w-[400px] flex-1 flex-col gap-2.5">
            <h3 className="text-[18px] font-extrabold">Zmierz temperaturę <span className="text-[14px] font-semibold" style={{ color: 'var(--mut)' }}>najwyższy odczyt</span></h3>
            <div className="flex gap-3">{rysujPole({ p: 'tempMeat', nazwa: 'Mięso', jednostka: '°C' })}{rysujPole({ p: 'tempChamber', nazwa: 'Komora auta', jednostka: '°C' })}</div>
            <h3 className="text-[18px] font-extrabold">Puste oddane kierowcy</h3>
            <div className="flex gap-3">{rysujPole({ p: 'retE2', nazwa: 'Pojemniki' })}{rysujPole({ p: 'retH1', nazwa: 'Palety H1' })}</div>
          </div>
          <div className="flex shrink-0 flex-col gap-2.5 pt-[37px]">
            <NumPad value={s.pola[pole]} onChange={wpisz} />
            <div className="flex gap-2.5">
              {czyTemperatura(pole) ? <button type="button" className="min-h-[56px] w-[94px] rounded-[10px] text-[20px] font-bold" aria-label="Zmień znak"
                style={{ background: 'var(--panel)', border: '1.5px solid var(--line)' }}
                onClick={() => wpisz(s.pola[pole].startsWith('-') ? s.pola[pole].slice(1) : `-${s.pola[pole]}`)}>+/−</button> : null}
              <button type="button" disabled={!nastepne} onClick={() => nastepne && setPole(nastepne)} className="min-h-[56px] flex-1 rounded-[10px] text-[17px] font-bold"
                style={{ background: 'var(--accentSoft)', border: '1.5px solid var(--accentLine)', color: 'var(--accent)', opacity: nastepne ? 1 : 0.45 }}>Następne pole</button>
            </div>
          </div>
        </div>
        <div className="flex flex-col gap-2.5 rounded-2xl p-4" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
          {rysujWybor({ nazwa: 'Czystość auta i wygląd towaru', wartosc: s.visual, tak: 'W porządku', nie: 'Zastrzeżenia', onZmien: v => setS(x => ({ ...x, visual: v })) })}
          {rysujWybor({ nazwa: 'Towar zgodny z dokumentami', wartosc: s.kgMatch, tak: 'Zgodny', nie: 'Niezgodny', onZmien: v => setS(x => ({ ...x, kgMatch: v })) })}
          {opisPotrzebny ? <button type="button" onClick={() => setKlawiatura(true)} className="min-h-[56px] rounded-xl px-4 text-left text-[17px]"
            style={{ background: 'var(--redSoft)', border: '1.5px solid var(--redLine)' }}>
            {s.opis ? <><b>Opis:</b> {s.opis}</> : <b style={{ color: 'var(--red)' }}>{odmowa ? 'Wpisz powód odmowy' : 'Opisz, co jest nie tak'}</b>}</button> : null}
        </div>
        </div>
        <div className="flex shrink-0 items-stretch gap-3">
          <button type="button" onClick={() => setOdmowa(!odmowa)} className="min-h-[72px] rounded-2xl px-6 text-[17px] font-bold"
            style={{ background: 'var(--panel)', border: `1.5px solid ${odmowa ? 'var(--line)' : 'var(--redLine)'}`, color: odmowa ? 'var(--ink)' : 'var(--red)' }}>
            {odmowa ? 'Wróć do przyjęcia' : 'Odmów przyjęcia'}</button>
          <button type="button" disabled={!!brak} onClick={() => setPodpis(true)} className="min-h-[72px] flex-1 rounded-2xl px-6 text-[22px] font-extrabold"
            style={brak ? { background: 'var(--lineSoft)', color: 'var(--mut)', border: '1.5px solid var(--line)' }
              : { background: odmowa ? 'var(--red)' : 'var(--success)', color: '#fff' }}>
            {brak ?? (odmowa ? 'Podpisz odmowę przyjęcia' : 'Przyjmij i podpisz')}</button>
        </div>
      </section>
      {podpis ? <PodpisPrzyjecia odmowa={odmowa} onZamknij={() => setPodpis(false)} onPodpis={zapisz} /> : null}
      {klawiatura ? <KlawiaturaHmi label={odmowa ? 'Powód odmowy' : 'Co jest nie tak'} value={s.opis} onAccept={t => setS(x => ({ ...x, opis: t }))} onClose={() => setKlawiatura(false)} /> : null}
    </div>
  )
}
