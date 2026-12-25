/** Podpis przyjmującego („Wykonał” na karcie 1.1.1): osoba z listy i JEJ PIN — konto panelu jest wspólne. */
import { useEffect, useState } from 'react'
import { magazynApi } from '@/lib/api'
import { NumPad } from '@/features/masownia/components/NumPad'

export function PodpisPrzyjecia({ odmowa, onPodpis, onZamknij }: {
  odmowa: boolean; onPodpis: (workerId: string, pin: string) => Promise<void>; onZamknij: () => void
}) {
  const [osoby, setOsoby] = useState<Array<{ id: string; name: string }> | null>(null)
  const [kto, setKto] = useState('')
  const [pin, setPin] = useState('')
  const [blad, setBlad] = useState('')
  const [zapisuje, setZapisuje] = useState(false)
  useEffect(() => {
    let zywe = true
    magazynApi.przyjeciaOsoby().then(o => { if (!zywe) return; setOsoby(o); if (o.length === 1) setKto(o[0].id) })
      .catch(() => { if (zywe) { setOsoby([]); setBlad('Nie udało się wczytać listy osób. Zamknij okno i spróbuj jeszcze raz.') } })
    return () => { zywe = false }
  }, [])

  async function podpisz() {
    if (!kto || !pin || zapisuje) return
    setZapisuje(true); setBlad('')
    try { await onPodpis(kto, pin) } catch (e) {
      setBlad(e instanceof Error ? e.message : 'Nie zapisano. Spróbuj jeszcze raz.')
      setPin(''); setZapisuje(false)
    }
  }
  const gotowe = !!kto && !!pin && !zapisuje

  return (
    <div role="dialog" aria-modal="true" aria-label="Podpis przyjmującego" className="fixed inset-0 z-40 grid place-items-center p-6" style={{ background: 'rgba(15,23,42,.45)' }}>
      <div className="flex max-h-full w-full max-w-[860px] flex-col gap-5 overflow-y-auto rounded-2xl p-7" style={{ background: 'var(--bg)' }}>
        <div>
          <h2 className="text-[28px] font-extrabold leading-tight">{odmowa ? 'Kto odmawia przyjęcia?' : 'Kto przyjmuje towar?'}</h2>
          <p className="mt-1.5 text-[16px]" style={{ color: 'var(--mut)' }}>Wybierz siebie i wpisz swój PIN. Podpis trafi na kartę przyjęcia 1.1.1.</p>
        </div>
        <div className="flex gap-6">
          <div className="flex min-w-0 flex-1 flex-col gap-3" role="group" aria-label="Osoby">
            {osoby === null ? <p className="text-[17px]">Wczytuję osoby…</p> : null}
            {osoby?.length === 0 && !blad ? <p className="text-[17px] font-semibold">Nikt nie ma jeszcze wzoru podpisu i uprawnienia „Wykonał”. Zgłoś to w biurze.</p> : null}
            {osoby?.map(o => (
              <button key={o.id} type="button" aria-pressed={kto === o.id} onClick={() => { setKto(o.id); setPin(''); setBlad('') }}
                className="min-h-[68px] rounded-xl px-5 text-left text-[20px] font-bold"
                style={{ background: kto === o.id ? 'var(--accentSoft)' : 'var(--panel)', border: `2px solid ${kto === o.id ? 'var(--accent)' : 'var(--line)'}` }}>{o.name}</button>
            ))}
          </div>
          <div className="flex shrink-0 flex-col gap-2.5">
            <div aria-label="PIN" className="grid min-h-[64px] place-items-center rounded-xl text-[34px] font-bold tracking-[0.3em]"
              style={{ background: 'var(--panel)', border: '1.5px solid var(--line)', color: pin ? 'var(--ink)' : 'var(--mut)' }}>
              {pin ? '•'.repeat(pin.length) : <span className="text-[18px] tracking-normal">PIN</span>}</div>
            {/* Przecinek z klawiatury nie jest cyfrą PIN-u, a NumPad połyka zero wiodące — dopisujemy je sami. */}
            <NumPad value={`x${pin}`} onChange={t => { const c = t.replace(/\D/g, ''); if (c.length <= 8) { setPin(c); setBlad('') } }} />
          </div>
        </div>
        {blad ? <div role="alert" className="rounded-xl px-4 py-3 text-[17px] font-bold" style={{ background: 'var(--redSoft)', border: '1.5px solid var(--red)', color: 'var(--red)' }}>{blad}</div> : null}
        <div className="flex gap-3">
          <button type="button" disabled={zapisuje} onClick={onZamknij} className="min-h-[68px] rounded-2xl px-8 text-[18px] font-bold" style={{ background: 'var(--panel)', border: '1.5px solid var(--line)' }}>Wróć</button>
          <button type="button" disabled={!gotowe} onClick={() => void podpisz()} className="min-h-[68px] flex-1 rounded-2xl text-[21px] font-extrabold"
            style={gotowe ? { background: odmowa ? 'var(--red)' : 'var(--success)', color: '#fff' } : { background: 'var(--lineSoft)', color: 'var(--mut)', border: '1.5px solid var(--line)' }}>
            {zapisuje ? 'Zapisuję…' : odmowa ? 'Podpisz odmowę' : 'Podpisz przyjęcie'}</button>
        </div>
      </div>
    </div>
  )
}
