/**
 * Skan na auto kartonu, z którego ujęto sztuki (właściciel 22.12.2026):
 * „albo dokładamy, albo nie ma z czego i zmniejszamy karton”. Zmniejszony nie
 * wjeżdża od razu: „jak nie dokładamy, biuro musi wydrukować kartkę z nową
 * ilością i karton musi zostać zważony ponownie”. Najpierw wybór, potem
 * zatwierdzenie: jedno dotknięcie nie zmniejsza zamówienia.
 */
import { useState } from 'react'
import type { DecyzjaUjecia, NiepelnyKarton } from '@/lib/api'
import { KrokiKartonu, NaglowekBrakow } from './BrakiKartonu'
import { podsumujUjecia } from './ujecia'
import { kgPl } from './wazenieMrozni'

export function WyborPrzyZaladunku({ karton, zapisuje, blad, onDecyzja, onZwaz, onAnuluj }: {
  karton: NiepelnyKarton
  zapisuje: boolean
  blad?: string
  onDecyzja: (d: DecyzjaUjecia) => void
  /** Karton już zmniejszony — na wagę, a po zważeniu sam wjeżdża na auto. */
  onZwaz: () => void
  onAnuluj: () => void
}) {
  const s = podsumujUjecia(karton.ujecia)
  const [wybor, setWybor] = useState<DecyzjaUjecia | null>(null)
  const opcje: Array<[DecyzjaUjecia, string, string]> = [
    ['dolozone', 'Dołożone, jedzie pełny', `W kartonie jest znów ${karton.qty} szt., ${kgPl(karton.kg)} kg.`],
    ['zmniejsz', 'Nie ma z czego, zmniejsz karton', `Zostaje ${karton.qty - s.szt} szt., ${kgPl(karton.kg - s.kg)} kg. Biuro wydrukuje nową kartkę, a Ty zważysz karton. Potem wjedzie na auto.`]]
  const napis = !wybor ? 'Wybierz, co z kartonem' : wybor === 'zmniejsz' ? `Zmniejsz karton o ${s.szt} szt.` : karton.doWagi ? 'Dołożone, zważ karton' : 'Zatwierdź i na auto'
  const zatwierdz = () => {
    if (!wybor) return
    // Karton był też zmniejszany, więc i tak musi przejść przez wagę.
    if (wybor === 'dolozone' && karton.doWagi) return onZwaz()
    onDecyzja(wybor)
  }
  return (
    <div role="dialog" aria-modal="true" aria-label="Karton niepełny" className="fixed inset-0 z-50 flex flex-col gap-4 p-6" style={{ background: 'var(--bg)' }}>
      <div className="flex shrink-0 items-baseline gap-5">
        <span className="hmi-v10-mono text-[40px] font-bold leading-none">{karton.cartonNo}</span>
        <span className="text-[26px] font-extrabold">{karton.clientName}</span>
        <span className="text-[18px]" style={{ color: 'var(--mut)' }}>{karton.orderNo}</span>
        <span className="ml-auto text-[18px] font-bold" style={{ color: '#92400e' }}>Jeszcze nie jest na aucie</span>
      </div>
      <NaglowekBrakow ujecia={karton.ujecia} />
      {s.brakuje ? (
        <div role="radiogroup" aria-label="Co z kartonem" className="grid shrink-0 grid-cols-2 gap-4" style={{ minHeight: 300 }}>
          {opcje.map(([id, t, d]) => {
            const on = wybor === id
            return (
              <button key={id} type="button" role="radio" aria-checked={on} disabled={zapisuje} onClick={() => setWybor(id)}
                className="flex flex-col justify-center rounded-2xl px-7 py-5 text-left"
                style={{ background: on ? 'var(--accentSoft)' : 'var(--panel)', border: `4px solid ${on ? 'var(--accent)' : 'var(--line)'}` }}>
                <span className="text-[34px] font-extrabold leading-tight">{t}</span>
                <span className="mt-3 text-[22px] leading-snug" style={{ color: 'var(--mut)' }}>{d}</span>
                {id === 'dolozone' && karton.nieNaStanie ? <span className="mt-3 text-[20px] font-bold leading-snug" style={{ color: '#92400e' }}>Produkcja nie zgłosiła jeszcze {karton.nieNaStanie} szt. Musi je zgłosić, zanim zakończysz załadunek.</span> : null}
              </button>
            )
          })}
        </div>
      ) : <KrokiKartonu ujecia={karton.ujecia} qty={karton.qty} netKg={karton.kg} nowaKartka={karton.nowaKartka} />}
      {blad ? <div role="alert" className="shrink-0 rounded-xl px-5 py-3 text-[18px] font-bold" style={{ background: 'var(--redSoft)', color: '#991b1b', border: '2px solid var(--red)' }}>{blad}</div> : null}
      <div className="mt-auto flex shrink-0 gap-3">
        <button type="button" disabled={zapisuje} onClick={onAnuluj} className="rounded-xl px-8 text-[20px] font-bold" style={{ height: 72, background: 'var(--panel)', border: '1px solid var(--line)' }}>Odstaw karton</button>
        {s.brakuje
          ? <button type="button" disabled={!wybor || zapisuje} onClick={zatwierdz} className="flex-1 rounded-xl text-[24px] font-extrabold text-white disabled:opacity-40"
              style={{ height: 72, background: 'var(--accent)' }}>{zapisuje ? 'Zapisuję…' : napis}</button>
          : <button type="button" disabled={zapisuje} onClick={onZwaz} className="flex-1 rounded-xl text-[24px] font-extrabold text-white"
              style={{ height: 72, background: 'var(--accent)' }}>Zważ karton i na auto</button>}
      </div>
    </div>
  )
}
