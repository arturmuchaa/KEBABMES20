/**
 * Wybór dostawy przyprawy w ważalni (19.12.2026).
 *
 * Najstarsza dostępna dostawa stoi na górze z napisem „podpowiedź” — jedno
 * dotknięcie i waży się dalej. Inna dostawa jest dozwolona (najstarsza bywa
 * zastawiona), ale wtedy pracownik wskazuje powód: kontrola dostaje
 * wyjaśnienie, dlaczego nie było FIFO.
 */
import { useState } from 'react'

export interface DostawaPrzyprawy {
  lotId: string
  dfNo: string | null
  receivedDate: string | null
  expiryDate: string | null
  qtyAvailable: number
  supplierBatchNo: string | null
  podpowiedz: boolean
}

export const POWODY_INNEJ_DOSTAWY = [
  'Najstarsza zastawiona / niedostępna',
  'Otwarty worek z innej dostawy',
  'Inny powód',
] as const

export const dataPl = (iso: string | null) => (iso ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '—')
export const kgPl = (n: number) => n.toLocaleString('pl-PL', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
export const nazwaDostawy = (d: DostawaPrzyprawy) => d.dfNo || d.supplierBatchNo || 'dostawa bez numeru'

/**
 * Rozpis zważonych kilogramów na dostawy: najpierw wybrana, brakujące
 * z kolejnych w kolejności listy (od najstarszej). Null, gdy wszystkich za mało.
 */
export function rozpiszNaDostawy(lista: DostawaPrzyprawy[], lotId: string, kg: number): { lotId: string; kg: number }[] | null {
  const pierwsza = lista.find(d => d.lotId === lotId)
  if (!pierwsza) return null
  const kolejka = [pierwsza, ...lista.filter(d => d.lotId !== lotId)]
  const out: { lotId: string; kg: number }[] = []
  let zostalo = Math.round(kg * 1000) / 1000
  for (const d of kolejka) {
    if (zostalo <= 0) break
    const bierz = Math.round(Math.min(d.qtyAvailable, zostalo) * 1000) / 1000
    if (bierz <= 0) continue
    out.push({ lotId: d.lotId, kg: bierz })
    zostalo = Math.round((zostalo - bierz) * 1000) / 1000
  }
  return zostalo > 0.0005 ? null : out
}

export function WyborDostawy({ dostawy, potrzeba, onWybierz, onAnuluj }: {
  dostawy: DostawaPrzyprawy[]
  potrzeba: number
  onWybierz: (d: { lotId: string; powod?: string }) => void
  /** Lista otwarta przez pomyłkę — wróć do najstarszej bez zmiany. */
  onAnuluj?: () => void
}) {
  const [inna, setInna] = useState<DostawaPrzyprawy | null>(null)

  if (inna) {
    return (
      <div className="flex flex-col items-center gap-3 w-full">
        <span className="text-[22px] font-extrabold">Dlaczego {nazwaDostawy(inna)}, a nie podpowiedziana?</span>
        <div className="flex flex-col gap-2.5 w-full max-w-[520px]">
          {POWODY_INNEJ_DOSTAWY.map(p => (
            <button key={p} type="button" onClick={() => onWybierz({ lotId: inna.lotId, powod: p })}
              className="h-[64px] rounded-xl text-lg font-extrabold"
              style={{ background: 'var(--panel)', border: '2px solid var(--accent)', color: 'var(--accent)' }}>
              {p}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => setInna(null)} className="text-sm font-extrabold mt-1" style={{ color: 'var(--mut)' }}>
          ← Wróć do listy dostaw
        </button>
      </div>
    )
  }

  return (
    <div className="flex flex-col items-center gap-3 w-full">
      <span className="text-[22px] font-extrabold">Z której dostawy bierzesz?</span>
      <span className="text-[14px]" style={{ color: 'var(--mut)' }}>potrzeba {kgPl(potrzeba)} kg</span>
      <div className="flex flex-col gap-2 w-full max-w-[620px]">
        {dostawy.map(d => (
          <button key={d.lotId} type="button"
            onClick={() => (d.podpowiedz ? onWybierz({ lotId: d.lotId }) : setInna(d))}
            className="flex items-center gap-4 w-full min-h-[68px] px-4 rounded-xl text-left"
            style={{
              background: d.podpowiedz ? 'var(--accentSoft)' : 'var(--panel)',
              border: `2px solid ${d.podpowiedz ? 'var(--accent)' : 'var(--line)'}`,
            }}>
            <span className="flex flex-col flex-1 min-w-0">
              <span className="text-[19px] font-extrabold">
                {nazwaDostawy(d)}
                {d.podpowiedz ? <span className="ml-2 text-[13px] font-extrabold" style={{ color: 'var(--accent)' }}>podpowiedź</span> : null}
              </span>
              <span className="text-[13px]" style={{ color: 'var(--mut)' }}>
                przyjęto {dataPl(d.receivedDate)} · termin {dataPl(d.expiryDate)}
              </span>
            </span>
            <span className="hmi-v10-mono text-[17px] font-bold">{kgPl(d.qtyAvailable)} kg</span>
          </button>
        ))}
      </div>
      {onAnuluj ? (
        <button type="button" onClick={onAnuluj}
          className="h-[56px] px-6 rounded-xl text-base font-extrabold mt-1"
          style={{ background: 'transparent', border: '2px solid var(--line)', color: 'var(--mut)' }}>
          ← Zostaw najstarszą
        </button>
      ) : null}
    </div>
  )
}
