/**
 * Przyjęcie dostawy na magazynie (właściciel 25.12.2026): biuro wpisuje dostawę z dokumentów kierowcy,
 * magazyn widzi, co przyjechało, liczy pojemniki i palety, mierzy temperatury i przyjmuje towar.
 *
 * Lewa strona — co ma być wg dokumentów. Prawa — co zmierzył i policzył człowiek. Pola policzone są
 * PUSTE: podpowiedziana liczba zamieniłaby liczenie w klikanie „dalej”.
 */
import { useEffect, useState } from 'react'
import { magazynApi, type DostawaHala } from '@/lib/api'
import { NumPad } from '@/features/masownia/components/NumPad'
import { KlawiaturaHmi } from '../KlawiaturaHmi'
import {
  czegoBrakuje, czyTemperatura, doZapisu, forma, liczba, nazwaInnych, polaDostawy, poprawnyWpis, progDostawy, pustySzkic, wymagaOpisu,
  type PoleLiczby, type Szkic,
} from './model'

/** Zaczęte pomiary przeżywają wyjście na inny ekran (np. szybki skan kartonu). */
const szkice = new Map<string, Szkic>()

const kgPl = (n: number) => n.toLocaleString('pl-PL', { maximumFractionDigits: 1 })
const dzien = (iso: string) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '—')
const godzina = (iso: string) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })

export function EkranPrzyjecia({ czekaja, przyjete, wczytane, blad, onZmiana }: {
  czekaja: DostawaHala[]; przyjete: DostawaHala[]; wczytane: boolean; blad: boolean; onZmiana: () => Promise<void> | void
}) {
  const [wybrana, setWybrana] = useState<string | null>(null)
  const [zapisano, setZapisano] = useState('')
  const d = czekaja.find(x => x.id === wybrana) ?? czekaja[0]

  if (!wczytane) return <Srodek tytul={blad ? 'Brak połączenia z serwerem' : 'Wczytuję dostawy…'} opis={blad ? 'Lista pojawi się sama, gdy wróci sieć.' : ''} />
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {blad ? <div role="status" className="px-6 py-2 font-bold" style={{ background: 'var(--redSoft)', color: 'var(--red)' }}>Brak połączenia — lista może być nieaktualna.</div> : null}
      {zapisano ? <div role="status" className="px-6 py-3 text-[18px] font-bold" style={{ background: 'var(--successSoft)', borderBottom: '1px solid var(--successLine)', color: '#166534' }}>{zapisano}</div> : null}
      {czekaja.length > 1 ? (
        <div className="flex shrink-0 gap-3 overflow-x-auto px-6 pt-4" role="group" aria-label="Dostawy do przyjęcia">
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
      {d ? <Dostawa key={d.id} d={d} onGotowe={async t => { setZapisano(t); setWybrana(null); await onZmiana() }} onZmiana={onZmiana} />
        : <Pusto przyjete={przyjete} />}
    </div>
  )
}

function Srodek({ tytul, opis }: { tytul: string; opis: string }) {
  return <div className="grid min-h-0 flex-1 place-items-center p-6 text-center"><div>
    <div className="text-[30px] font-extrabold">{tytul}</div>
    {opis ? <p className="mt-2 text-[18px]" style={{ color: 'var(--mut)' }}>{opis}</p> : null}</div></div>
}

function Pusto({ przyjete }: { przyjete: DostawaHala[] }) {
  if (!przyjete.length) return <Srodek tytul="Żadna dostawa nie czeka" opis="Gdy biuro wpisze nową dostawę, panel zagra i zacznie mrugać." />
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <h2 className="mb-3 text-[24px] font-extrabold">Przyjęte dzisiaj</h2>
      <div className="overflow-hidden rounded-2xl" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
        {przyjete.map((x, i) => {
          const h = x.hall!
          return (
            <div key={x.id} className="flex flex-wrap items-center gap-x-8 gap-y-1 px-6 py-4 text-[17px]" style={{ borderTop: i ? '1px solid var(--lineSoft)' : undefined }}>
              <span className="min-w-[260px] flex-1"><b className="block text-[20px]">{x.supplier}</b><span style={{ color: 'var(--mut)' }}>Przyjęcie {x.no}</span></span>
              <span className="hmi-v10-mono font-bold">{kgPl(x.kg)} kg</span>
              <span>pojemniki <b>{h.cntE2}</b>, palety <b>{h.cntH1}</b></span>
              <span>oddano pustych <b>{h.retE2}</b> i palet <b>{h.retH1}</b></span>
              <b style={{ color: h.verdict === 'K' ? '#166534' : 'var(--red)' }}>{h.verdict === 'K' ? 'Przyjęta' : 'Odmowa'} o {godzina(h.acceptedAt)}</b>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function Dostawa({ d, onGotowe, onZmiana }: { d: DostawaHala; onGotowe: (t: string) => Promise<void>; onZmiana: () => Promise<void> | void }) {
  const [s, setS] = useState<Szkic>(() => szkice.get(d.id) ?? pustySzkic())
  const pola = polaDostawy(d)
  const [pole, setPole] = useState<PoleLiczby>(() => pola.find(p => s.pola[p] === '') ?? 'cntE2')
  const [odmowa, setOdmowa] = useState(false)
  const [klawiatura, setKlawiatura] = useState(false)
  const [zapisuje, setZapisuje] = useState(false)
  const [blad, setBlad] = useState('')
  useEffect(() => { szkice.set(d.id, s) }, [d.id, s])

  const prog = progDostawy(d)
  const brak = czegoBrakuje(d, s, odmowa)
  const wpisz = (t: string) => { if (poprawnyWpis(pole, t)) { setBlad(''); setS(x => ({ ...x, pola: { ...x.pola, [pole]: t } })) } }
  const nastepne = pola[pola.indexOf(pole) + 1]

  async function zapisz() {
    if (brak || zapisuje) return
    setZapisuje(true); setBlad('')
    try {
      await magazynApi.przyjmij(d.id, doZapisu(d, s, odmowa))
      szkice.delete(d.id)
      await onGotowe(odmowa ? `Zapisano odmowę przyjęcia: ${d.supplier}. Zadzwoń do biura.` : `Dostawa przyjęta: ${d.supplier}, ${kgPl(d.kg)} kg.`)
    } catch (e) {
      setBlad(e instanceof Error ? e.message : 'Nie zapisano. Spróbuj jeszcze raz.')
      setZapisuje(false)
      void onZmiana()
    }
  }

  const rysujPole = ({ p, nazwa, wzor, jednostka }: { p: PoleLiczby; nazwa: string; wzor?: number; jednostka?: string }) => {
    const n = liczba(s.pola[p])
    const temp = czyTemperatura(p)
    const zle = n !== null && (temp ? n > prog.maxC : wzor !== undefined && n !== wzor)
    const wybrane = pole === p
    return (
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <button type="button" aria-pressed={wybrane} aria-label={nazwa} onClick={() => setPole(p)}
          className="flex min-h-[82px] w-full flex-col justify-center rounded-xl px-4 text-left"
          style={{ background: zle ? (temp ? 'var(--redSoft)' : 'var(--ambSoft)') : 'var(--panel)',
            border: `2px solid ${wybrane ? 'var(--accent)' : zle ? (temp ? 'var(--red)' : 'var(--ambLine)') : 'var(--line)'}`,
            boxShadow: wybrane ? '0 0 0 3px var(--accentSoft)' : undefined }}>
          <span className="text-[14px] font-semibold" style={{ color: 'var(--mut)' }}>{nazwa}</span>
          <span className="hmi-v10-mono text-[30px] font-bold leading-tight" data-testid={`pole-${p}`}
            style={{ color: zle ? (temp ? 'var(--red)' : 'var(--amb)') : 'var(--ink)' }}>
            {s.pola[p].replace('-', '−') || '—'}{jednostka && s.pola[p] ? <small className="text-[17px]"> {jednostka}</small> : null}
          </span>
        </button>
        <span className="min-h-[20px] px-1 text-[14px] font-semibold" style={{ color: zle ? (temp ? 'var(--red)' : 'var(--amb)') : 'var(--mut)' }}>
          {temp ? (zle ? `Za ciepło, norma ${prog.opis}` : `Norma ${prog.opis}`)
            : wzor === undefined ? ''
            : n === null || n === wzor ? `W dokumentach ${wzor}` : `W dokumentach ${wzor}, ${n > wzor ? 'za dużo' : 'brakuje'} ${Math.abs(n - wzor)}`}
        </span>
      </div>
    )
  }
  const rysujWybor = ({ nazwa, wartosc, tak, nie, onZmien }: { nazwa: string; wartosc: 'bz' | 'N' | null; tak: string; nie: string; onZmien: (v: 'bz' | 'N') => void }) => (
    <div className="flex items-center gap-3" role="group" aria-label={nazwa}>
      <span className="min-w-0 flex-1 text-[16px] font-semibold">{nazwa}</span>
      {([['bz', tak], ['N', nie]] as const).map(([v, t]) => (
        <button key={v} type="button" aria-pressed={wartosc === v} onClick={() => { setBlad(''); onZmien(v) }}
          className="min-h-[52px] w-[148px] rounded-xl px-3 text-[16px] font-bold"
          style={{ background: wartosc !== v ? 'var(--panel)' : v === 'bz' ? 'var(--success)' : 'var(--red)', color: wartosc === v ? '#fff' : 'var(--ink)',
            border: `1.5px solid ${wartosc !== v ? 'var(--line)' : v === 'bz' ? 'var(--success)' : 'var(--red)'}` }}>{t}</button>
      ))}
    </div>
  )

  const opisPotrzebny = odmowa || wymagaOpisu(d, s)
  return (
    <div className="grid min-h-0 flex-1 gap-5 p-5 px-6" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(560px, 940px)' }}>
      <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl" style={{ background: 'var(--panel)', border: '1px solid var(--line)' }}>
        <div className="shrink-0 px-6 py-5" style={{ borderBottom: '1px solid var(--line)' }}>
          <h2 className="text-[clamp(22px,1.8vw,32px)] font-extrabold leading-tight">{d.supplier}</h2>
          <p className="mt-1 text-[16px]" style={{ color: 'var(--mut)' }}>
            Przyjęcie {d.no}{d.hdiNo ? `, HDI ${d.hdiNo}` : ''}{d.documentNo ? `, dokument ${d.documentNo}` : ''}
          </p>
          <div className="mt-4 flex flex-wrap gap-x-10 gap-y-3">
            {([['Masa', `${kgPl(d.kg)} kg`], ['Pojemniki', String(d.containers || '—')], ['Palety H1', String(d.palletsH1 || '—')],
              ...(d.palletsOther ? [[nazwaInnych(d.otherKind), String(d.palletsOther)]] : [])]).map(([n, w]) => (
              <div key={n}><div className="text-[14px] font-semibold" style={{ color: 'var(--mut)' }}>{n}</div>
                <div className="hmi-v10-mono text-[clamp(24px,2vw,36px)] font-bold leading-tight">{w}</div></div>
            ))}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {d.batches.map((b, i) => (
            <div key={b.id} className="px-6 py-4" style={{ borderTop: i ? '1px solid var(--line)' : undefined }}>
              <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
                <b className="hmi-v10-mono text-[28px] leading-none">{b.no}</b>
                <span className="min-w-0 flex-1 text-[18px] font-semibold">{b.material}</span>
                <b className="hmi-v10-mono text-[24px]">{kgPl(b.kg)} kg</b>
              </div>
              <p className="mt-1.5 text-[16px]" style={{ color: 'var(--mut)' }}>
                {b.containers ? `${b.containers} ${forma(b.containers, 'pojemnik', 'pojemniki', 'pojemników')}, ` : ''}
                {b.palletsH1 ? `${b.palletsH1} ${forma(b.palletsH1, 'paleta', 'palety', 'palet')} H1, ` : ''}ważne do <b style={{ color: 'var(--ink)' }}>{dzien(b.expiryDate)}</b>
              </p>
              {b.supplierBatches.length ? (
                <table className="mt-2 w-full text-[16px]">
                  <thead><tr style={{ color: 'var(--mut)' }}><th className="py-1 text-left text-[14px] font-semibold">Partia dostawcy</th><th className="text-right text-[14px] font-semibold">Masa</th><th className="text-right text-[14px] font-semibold">Ważne do</th></tr></thead>
                  <tbody>{b.supplierBatches.map((p, j) => (
                    <tr key={j} style={{ borderTop: '1px solid var(--lineSoft)' }}>
                      <td className="hmi-v10-mono py-1.5 font-bold">{p.no}</td>
                      <td className="hmi-v10-mono text-right">{p.kg === null ? '—' : `${kgPl(p.kg)} kg`}</td>
                      <td className="hmi-v10-mono text-right">{dzien(p.expiryDate)}</td>
                    </tr>))}</tbody>
                </table>
              ) : null}
            </div>
          ))}
          {d.notes ? <p className="px-6 py-4 text-[16px]" style={{ borderTop: '1px solid var(--line)' }}><b>Uwagi biura:</b> {d.notes}</p> : null}
        </div>
      </section>

      <section className="flex min-h-0 flex-col gap-3">
        {/* Przewijają się pola; przyciski na dole są widoczne zawsze, także na niskim monitorze. */}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-1">
        <div className="flex flex-wrap gap-5">
          <div className="flex min-w-[400px] flex-1 flex-col gap-2.5">
            <h3 className="text-[18px] font-extrabold">Policz, co przyjechało</h3>
            <div className="flex gap-3">{rysujPole({ p: 'cntE2', nazwa: 'Pojemniki', wzor: d.containers })}{rysujPole({ p: 'cntH1', nazwa: 'Palety H1', wzor: d.palletsH1 })}
              {d.palletsOther ? rysujPole({ p: 'cntOther', nazwa: nazwaInnych(d.otherKind), wzor: d.palletsOther }) : null}</div>
            <h3 className="text-[18px] font-extrabold">Zmierz temperaturę <span className="text-[14px] font-semibold" style={{ color: 'var(--mut)' }}>najwyższy odczyt</span></h3>
            <div className="flex gap-3">{rysujPole({ p: 'tempMeat', nazwa: 'Mięso', jednostka: '°C' })}{rysujPole({ p: 'tempChamber', nazwa: 'Chłodnia auta', jednostka: '°C' })}</div>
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
        {blad ? <div role="alert" className="rounded-xl px-4 py-3 text-[17px] font-bold" style={{ background: 'var(--redSoft)', border: '1.5px solid var(--red)', color: 'var(--red)' }}>{blad}</div> : null}
        <div className="flex shrink-0 items-stretch gap-3">
          <button type="button" onClick={() => setOdmowa(!odmowa)} className="min-h-[72px] rounded-2xl px-6 text-[17px] font-bold"
            style={{ background: 'var(--panel)', border: `1.5px solid ${odmowa ? 'var(--line)' : 'var(--redLine)'}`, color: odmowa ? 'var(--ink)' : 'var(--red)' }}>
            {odmowa ? 'Wróć do przyjęcia' : 'Odmów przyjęcia'}</button>
          <button type="button" disabled={!!brak || zapisuje} onClick={() => void zapisz()} className="min-h-[72px] flex-1 rounded-2xl px-6 text-[22px] font-extrabold"
            style={brak || zapisuje ? { background: 'var(--lineSoft)', color: 'var(--mut)', border: '1.5px solid var(--line)' }
              : { background: odmowa ? 'var(--red)' : 'var(--success)', color: '#fff' }}>
            {zapisuje ? 'Zapisuję…' : brak ?? (odmowa ? 'Zapisz odmowę przyjęcia' : 'Przyjmij dostawę')}</button>
        </div>
      </section>
      {klawiatura ? <KlawiaturaHmi label={odmowa ? 'Powód odmowy' : 'Co jest nie tak'} value={s.opis} onAccept={t => setS(x => ({ ...x, opis: t }))} onClose={() => setKlawiatura(false)} /> : null}
    </div>
  )
}
