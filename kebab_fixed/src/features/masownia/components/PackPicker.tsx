import { useState } from 'react'
/**
 * Wybór przygotowanej paczki przypraw — PIERWSZY krok przy masownicy.
 *
 * Kolejność jak na hali (właściciel, 19.12.2026): woda → przyprawy →
 * wymieszać → mięso. Paczkę wskazuje się przed wodą, bo to ona mówi, na ile
 * kilogramów jest wsad: z tego panel liczy dawkę wody, a potem pilnuje, żeby
 * mięsa weszło dokładnie tyle (przyprawy liczy się na konkretną wielkość —
 * worek na 200 kg w 600 kg mięsa to wsad trzy razy niedoprawiony).
 *
 * Paczka pasuje, gdy jest do TEGO zlecenia i zmieści się w tej masownicy.
 * Niepasujące kafelki zostają widoczne, ale szare — z powodem, bo znikający
 * kafelek każe operatorowi szukać, czy aby nie zgubił swojej roboty.
 */
import type { SpiceCart } from '../useMasowniaData'

/** Ile kilogramów różnicy jeszcze uznajemy za „ta sama wielkość wsadu". */
const TOL_KG = 1

import { PoleSkanu } from './PoleSkanu'
import { czytajKodPaczki } from '../kodPaczki'

export const workiOpis = (n: number) =>
  `${n} ${n === 1 ? 'worek' : n < 5 ? 'worki' : 'worków'}`

export function PackPicker({ carts, machineId, maxKg, recipeName, onPick, onWeighNow, onBack, orderId, bezWazenia }: {
  carts: SpiceCart[]
  /** Masownica, do której idzie wsad, i ile NAJWIĘCEJ weźmie. */
  machineId: number
  maxKg: number
  recipeName?: string
  onPick: (cart: SpiceCart) => void
  onWeighNow: () => void
  onBack: () => void
  /** Ładowane zlecenie — skan paczki innego zlecenia jest odrzucany. */
  orderId?: string | null
  /** Tryb Masownia: waga jest w ważalni, więc nie ma ważenia przy maszynie. */
  bezWazenia?: boolean
}) {
  /** Powód, dla którego paczka NIE wejdzie do tego wsadu; null = pasuje. */
  const czemuNie = (c: SpiceCart): string | null => {
    if (orderId && c.order_id !== orderId) return `Ta paczka jest do zlecenia ${c.order_no ?? '?'}`
    const kg = Math.round(Number(c.kg_target || 0))
    if (maxKg > 0 && kg > maxKg + TOL_KG) return `Paczka na ${kg} kg — masownica ${machineId} bierze najwyżej ${maxKg} kg`
    return null
  }
  const pasuje = (c: SpiceCart) => czemuNie(c) === null
  const [bladSkanu, setBladSkanu] = useState<string | null>(null)
  const zeSkanu = (kod: string) => {
    const nr = czytajKodPaczki(kod)
    const c = nr === null ? undefined : carts.find(x => Number(x.cart_no) === nr)
    if (!c) return setBladSkanu('Nie znam takiej paczki')
    const powod = czemuNie(c)
    if (powod) return setBladSkanu(powod)
    setBladSkanu(null)
    onPick(c)
  }

  return (
    <>
      <div className="shrink-0 flex items-center gap-4 p-3 px-4" style={{ borderBottom: '1px solid var(--line)' }}>
        <button type="button" onClick={onBack} className="text-sm font-extrabold" style={{ color: 'var(--accent)' }}>
          ← Wróć
        </button>
        <span className="text-[22px] font-extrabold tracking-tight">Przyprawy do tego wsadu</span>
        <div className="flex-1" />
        <span className="text-[15px] font-bold" style={{ color: 'var(--mut)' }}>
          masownica <b className="hmi-v10-mono text-xl" style={{ color: 'var(--ink)' }}>{machineId}</b>
          {recipeName ? ` · ${recipeName}` : ''}
        </span>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
          {carts.map(c => {
            const ok = pasuje(c)
            return (
              <div key={c.id} className="flex flex-col gap-1">
                <button type="button" disabled={!ok} onClick={() => ok && onPick(c)}
                  className="rounded-xl p-4 text-left flex flex-col gap-2 min-h-[140px]"
                  style={{
                    background: 'var(--panel)',
                    border: `2px solid ${ok ? 'var(--accent)' : 'var(--line)'}`,
                    opacity: ok ? 1 : 0.42,
                    cursor: ok ? 'pointer' : 'not-allowed',
                  }}>
                  <span className="flex items-center gap-2.5">
                    <span className="w-11 h-11 shrink-0 rounded-[10px] flex items-center justify-center text-lg font-extrabold"
                      style={{ background: ok ? 'var(--accent)' : 'var(--mut)', color: '#fff' }}>
                      {c.cart_no}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[17px] font-extrabold truncate">
                        {c.recipe_name || c.order_no || 'Przyprawy'}
                      </span>
                      <span className="block hmi-v10-mono text-[11px] font-semibold" style={{ color: 'var(--mut)' }}>
                        nr {c.cart_no} · {workiOpis(Number(c.bags || 1))}
                      </span>
                    </span>
                  </span>
                  <span className="mt-auto hmi-v10-mono text-[26px] font-bold leading-none">
                    {Math.round(Number(c.kg_target || 0))}
                    <small className="text-xs font-semibold ml-1.5" style={{ color: 'var(--mut)' }}>kg wsadu</small>
                  </span>
                </button>
                {!ok ? (
                  <span className="text-[13px] font-bold px-1" style={{ color: 'var(--mut)' }}>
                    {czemuNie(c)}
                  </span>
                ) : null}
              </div>
            )
          })}
          {carts.length === 0 ? (
            <div className="p-4 text-center text-[13px] font-semibold rounded-[10px] col-span-full"
              style={{ color: 'var(--mut)', border: '1.5px dashed var(--line)' }}>
              Nic nie czeka — przyprawy odważysz teraz przy maszynie.
            </div>
          ) : null}
        </div>
      </div>

      <div className="shrink-0 flex items-center gap-4 p-3 px-4 flex-wrap"
        style={{ borderTop: '1px solid var(--line)', background: 'var(--bg)' }}>
        <PoleSkanu opis="Skanuj etykietę paczki" onKod={zeSkanu} blad={bladSkanu} />
        {bezWazenia ? null : (
          <>
            <span className="text-[13px] font-bold ml-auto" style={{ color: 'var(--mut)' }}>
              Nie ma gotowych przypraw na ten wsad?
            </span>
            <button type="button" onClick={onWeighNow}
              className="h-[60px] px-7 rounded-[10px] text-lg font-extrabold"
              style={{ background: 'var(--accent)', color: '#fff' }}>
              Odważ teraz przy maszynie
            </button>
          </>
        )}
      </div>
    </>
  )
}
