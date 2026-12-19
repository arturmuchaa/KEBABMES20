/** Menu serwisowe: na którym stanowisku stoi ten komputer (ważalnia / masownia / oba). */
import { STANOWISKA, STANOWISKA_OPIS, useStanowisko } from '../stanowisko'

export function StanowiskoPanel() {
  const [teraz, ustaw] = useStanowisko()
  return (
    <section className="flex flex-col gap-2">
      <span className="text-sm font-extrabold">Stanowisko tego komputera</span>
      <div className="flex gap-2 flex-wrap">
        {STANOWISKA.map(s => (
          <button key={s} type="button" aria-pressed={teraz === s} onClick={() => ustaw(s)}
            className="h-[52px] px-5 rounded-[10px] text-[15px] font-extrabold"
            style={{
              background: teraz === s ? 'var(--accent)' : 'var(--panel)',
              color: teraz === s ? '#fff' : 'var(--ink)',
              border: `2px solid ${teraz === s ? 'var(--accent)' : 'var(--line)'}`,
            }}>
            {STANOWISKA_OPIS[s]}
          </button>
        ))}
      </div>
    </section>
  )
}
