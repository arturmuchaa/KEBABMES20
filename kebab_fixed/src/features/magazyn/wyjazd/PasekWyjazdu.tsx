import type { WezwanieAuta, WyjazdSztuk } from '@/lib/api'

const dzis = () => new Date().toLocaleDateString('sv-SE')
export const kiedy = (iso: string) => (iso.slice(0, 10) === dzis() ? 'dziś' : iso.slice(5, 10).split('-').reverse().join('.'))
const byloZmienione = (w: WyjazdSztuk) => !w.dzwonek.endsWith(':0')

/** Paski u góry kiosku: auto pod rampą, nowy wyjazd, a na menu także spokojna lista czekających. */
export function PaskiWyjazdow({ auta, sztuki, nowe, wszystkie, otwarty, onAuto, onWyjazd }: {
  auta: WezwanieAuta[]; sztuki: WyjazdSztuk[]; nowe: WyjazdSztuk[]; /** Pokaż też te już obejrzane. */ wszystkie: boolean; /** Id wyjazdu na ekranie: o jego zmianie mówi sam ekran. */ otwarty: string
  onAuto: (a: WezwanieAuta) => void; onWyjazd: (id: string) => void
}) {
  const pasek = (klucz: string, mruga: boolean, tytul: string, tresc: string, przycisk: string, onClick: () => void) => (
    <button key={klucz} type="button" data-testid="pasek-wyjazdu" onClick={onClick} className={`${mruga ? 'hmi-mruga ' : ''}flex min-h-14 shrink-0 items-center gap-4 px-6 py-2 text-left`}
      style={{ borderBottom: `${mruga ? 2 : 1}px solid ${mruga ? 'var(--red)' : 'var(--line)'}`, color: 'var(--ink)', ...(mruga ? {} : { background: 'var(--panel)' }) }}>
      <b className="shrink-0 text-[18px] font-extrabold uppercase" style={{ color: mruga ? '#991B1B' : 'var(--accent)' }}>{tytul}</b>
      <span className="min-w-0 flex-1 text-[17px] font-semibold leading-snug">{tresc}</span>
      <span className="shrink-0 rounded-lg px-4 py-2 text-[15px] font-bold text-white" style={{ background: mruga ? 'var(--red)' : 'var(--accent)' }}>{przycisk}</span>
    </button>)
  return <>
    {auta.map(a => pasek(a.id, true, 'Auto pod rampą', `${a.auto} ${a.plate}: ${a.zamowienia.map((z, i) => `${i + 1}. ${z.klient}`).join(', ')}${a.uwagi ? ` (${a.uwagi})` : ''}`, 'Ładuj', () => onAuto(a)))}
    {(wszystkie ? sztuki : nowe).filter(w => w.id !== otwarty).map(w => { const nowy = nowe.includes(w)
      return pasek(w.id, nowy, !nowy ? 'Wyjazd sztuk' : byloZmienione(w) ? 'Zmiana wyjazdu' : 'Nowy wyjazd', `${w.klient}: ${w.szt} szt., ${kiedy(w.data)}${w.uwagi ? ` (${w.uwagi})` : ''}`, 'Pokaż', () => onWyjazd(w.id)) })}
  </>
}
