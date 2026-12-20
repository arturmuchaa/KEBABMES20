/** „Zmiana partii: 778 → 779” — pełny ekran, tylko informacja dla hali (spec 2026-12-20).
 *  Nie zabiera fokusu polu skanu: skaner dalej przyjmuje kody, okno znika po OK. */
export function ZmianaPartiiOkno({ zmiana, onOk }: { zmiana: { z: string; na: string }; onOk: () => void }) {
  return (
    <div role="alertdialog" aria-label="Zmiana partii" data-testid="zmiana-partii"
      className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-8 p-8 text-center"
      style={{ background: '#facc15', color: '#000' }}>
      <div className="hmi-v10-mono font-extrabold leading-tight" style={{ fontSize: 72 }}>
        Zmiana partii: {zmiana.z} → {zmiana.na}
      </div>
      <button type="button" onClick={onOk} className="text-[34px] font-extrabold"
        style={{ minHeight: 96, minWidth: 260, borderRadius: 16, background: '#000', color: '#facc15', border: 'none' }}>
        OK
      </button>
    </div>
  )
}
