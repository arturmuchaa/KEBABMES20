// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act, within } from '@testing-library/react'
import React, { useState } from 'react'
import { AppCtx, type AppApi } from '../../../shell/context'

/** Statystyki rozbioru (układ zatwierdzony 22.12.2026). Dane fikcyjne w kształcie odpowiedzi serwera. */
const deb = vi.hoisted(() => ({ stats: vi.fn(), historia: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), deboningApi: deb }))
const druk = vi.hoisted(() => ({ drukuj: vi.fn() }))
vi.mock('@/lib/print', async (orig) => ({ ...(await orig() as object), ...druk }))
const kanal = vi.hoisted(() => ({ l: null as unknown as ReturnType<typeof import('@/lib/liveFake').fakeLive> }))
vi.mock('@/lib/live', async () => { const { fakeLive } = await import('@/lib/liveFake'); kanal.l = fakeLive(); return { live: kanal.l } })
import { Statystyki } from './Statystyki'
import { PasekOkresu, useOkresRozbioru } from './PasekOkresu'
import { STATS, PUSTE, HISTORIA, HISTORIA_PUSTA } from './fixture'

const app = { toast: vi.fn(), openModule: vi.fn() } as unknown as AppApi
function Ekran({ active = true, onPartia = vi.fn() }: { active?: boolean; onPartia?: (n: string) => void }) {
  const st = useOkresRozbioru()
  const [n, setN] = useState(0)
  const [ctx, setCtx] = useState<React.ReactNode>(null)
  return <AppCtx.Provider value={app}><PasekOkresu st={st} onDrukuj={() => setN(x => x + 1)} /><Statystyki active={active} st={st} onPartia={onPartia} setCtx={setCtx} druk={n} /><footer>{ctx}</footer></AppCtx.Provider>
}
const mount = (p: { active?: boolean; onPartia?: (n: string) => void } = {}) => render(<Ekran {...p} />)
const liczby = () => [...document.querySelectorAll('.sr-liczby > div')].map(tekst)
const gotowe = () => screen.findByText('7,10 zł')
const tekst = (e: Element) => (e.textContent ?? '').replace(/\u00a0/g, ' ')

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(new Date(2026, 10, 28, 10, 0))
  deb.stats.mockReset().mockResolvedValue(STATS)
  deb.historia.mockReset().mockResolvedValue(HISTORIA)
  druk.drukuj.mockReset().mockResolvedValue(undefined)
  kanal.l?.reset()
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
})
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('Statystyki rozbioru', () => {
  it('na górze cena 1 kg mięsa i powód zmiany; tabela porównuje z historią', async () => {
    mount()
    await gotowe()
    // Kolejność właściciela: ćwiartka, mięso, procent, cena.
    expect(liczby()).toEqual(['Ćwiartka pobrana6 300 kgpo 4,20 zł za kg', 'Mięso4 000 kg127 kg mniej niż zwykle', 'Mięso z ćwiartki63,5%zwykle 65,5%',
      '1 kg mięsa7,10 zł45 gr drożej niż wczoraj, bo ćwiartka była po 4,20 zł zamiast 4,00 zł'])
    const t = screen.getByRole('table', { name: /Cena 1 kg mięsa w porównaniu/ })
    const wiersze = within(t).getAllByRole('row').map(tekst)
    expect(wiersze[1]).toBe('Dziś4,2063,57,10')
    expect(wiersze[2]).toBe('Wczoraj, 27.114,0065,06,6545 gr drożej')
    expect(wiersze[5]).toMatch(/^Październik.*6,5060 gr drożej$/)
    expect(deb.stats).toHaveBeenCalledWith('2026-11-28', '2026-11-28', true)
    expect(deb.historia).toHaveBeenCalledWith('2026-11-28', '2026-11-28')
  })

  it('bilans: kg, % z ćwiartki, wczoraj, zwykle i ocena słowami; w trakcie dnia brak = jeszcze niezważone', async () => {
    mount()
    await gotowe()
    const t = screen.getByRole('table', { name: 'Ile wyszło z ćwiartki' })
    const mieso = within(t).getByText('Mięso').closest('tr')!
    expect(tekst(mieso)).toBe('Mięso4 00063,5%65,0%65,5%dużo mniej')
    expect(within(mieso).getByText('dużo mniej').className).toContain('zle')
    expect(mieso.querySelector('[data-tip]')!.getAttribute('data-tip')).toBe('Z 7 dni pracy: najniżej 65,0%, najwyżej 66,0%')
    // Dzień w toku: pobranej ćwiartki i niezważonej reszty nie oceniamy.
    expect(tekst(within(t).getByText('Ćwiartka pobrana').closest('tr')!)).not.toMatch(/mniej|więcej|jak zwykle/)
    expect(tekst(within(t).getByText('Jeszcze niezważone').closest('tr')!)).not.toMatch(/mniej|więcej|jak zwykle/)
  })

  it('okres kilku dni: bez kolumny „wczoraj”, zwykła ilość ćwiartki na dzień', async () => {
    deb.historia.mockResolvedValue({ ...HISTORIA, od: '2026-11-22', okres: { ...HISTORIA.okres, od: '2026-11-22' } })
    mount()
    await gotowe()
    const t = screen.getByRole('table', { name: 'Ile wyszło z ćwiartki' })
    expect(tekst(within(t).getByText('Ćwiartka pobrana').closest('tr')!)).toMatch(/kg \/dzień$/)
    expect(within(t).queryByText('wczoraj')).toBeNull()
  })

  it('pasek stanu: ludzie, ważenia ręczne, hasło 0099, na żywo', async () => {
    mount()
    await gotowe()
    await screen.findByText('Na żywo')
    const s = tekst(document.querySelector('footer')!)
    expect(s).toContain('Dziś 2 osoby na 2 stanowiskach')
    expect(s).toContain('Ważenia ręczne 4, hasło 0099 1, poprawki 2, usunięte wpisy 0')
  })

  it('dzień bez rozbioru: komunikat, a historia cen zostaje', async () => {
    deb.stats.mockResolvedValue(PUSTE); deb.historia.mockResolvedValue(HISTORIA_PUSTA)
    mount()
    expect(await screen.findByText('W tym dniu nie było rozbioru')).toBeTruthy()
    expect(screen.getByText('Wczoraj, 27.11')).toBeTruthy()
  })

  it('rano, zanim coś zważono: pobrania czekają na wagę', async () => {
    deb.stats.mockResolvedValue({ ...PUSTE, live: STATS.live }); deb.historia.mockResolvedValue(HISTORIA_PUSTA)
    mount()
    expect(await screen.findByText('Dziś nic jeszcze nie zważono')).toBeTruthy()
    expect(tekst(screen.getByRole('region', { name: 'W toku na hali' }))).toContain('1 pobranie czeka na wagę mięsa, 150 kg ćwiartki')
  })

  it('ćwiartka bez ceny → wyjątek z wagą', async () => {
    deb.historia.mockResolvedValue({ ...HISTORIA, okres: { ...HISTORIA.okres, kgBezCeny: 1500 } })
    mount()
    expect(tekst(await screen.findByText(/ćwiartki bez ceny/))).toBe('1 500 kg ćwiartki bez ceny.')
  })

  it('„7 dni” i strzałki pytają o właściwy okres', async () => {
    mount()
    await gotowe()
    fireEvent.click(screen.getByRole('button', { name: '7 dni' }))
    await waitFor(() => expect(deb.historia).toHaveBeenLastCalledWith('2026-11-22', '2026-11-28'))
    fireEvent.click(screen.getByRole('button', { name: 'Dziś' }))
    fireEvent.click(screen.getByRole('button', { name: 'Poprzedni okres' }))
    await waitFor(() => expect(deb.stats).toHaveBeenLastCalledWith('2026-11-27', '2026-11-27', true))
    expect(screen.getByText('piątek, 27 listopada')).toBeTruthy()
  })

  it('na żywo: zmiana na hali → odświeża od razu; nieaktywna karta nie słucha', async () => {
    const { unmount } = mount({ active: false })
    await gotowe()
    expect(kanal.l.ile('rozbior')).toBe(0)
    unmount()
    deb.stats.mockClear()
    mount()
    await gotowe()
    act(() => kanal.l.emit('rozbior'))
    await waitFor(() => expect(deb.stats).toHaveBeenCalledTimes(2))
    act(() => kanal.l.ustawStan('offline'))
    expect(screen.getByText('Odświeżane co minutę')).toBeTruthy()
  })

  it('archiwalny dzień nie słucha zmian', async () => {
    mount()
    await gotowe()
    fireEvent.click(screen.getByRole('button', { name: 'Poprzedni okres' }))
    await waitFor(() => expect(kanal.l.ile('rozbior')).toBe(0))
  })

  it('pracownicy: odchylenie kg, wyjątek przy ważeniu ręcznym i haśle 0099; klik w partię → korekty', async () => {
    const onPartia = vi.fn()
    mount({ onPartia })
    const prac = await screen.findByRole('region', { name: 'Pracownicy' })
    expect(tekst(within(prac).getByText('JAN TESTOWY').closest('tr')!)).toContain('+26+120')
    expect(within(prac).getByLabelText('3 ważenia ręczne, 96 kg')).toBeTruthy()
    expect(within(prac).getByLabelText('1 ważenie ręczne, 30 kg; hasło 0099: 1')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Partia 850' }))
    expect(onPartia).toHaveBeenCalledWith('850')
  })

  it('pracownicy: sortowanie po kliknięciu nagłówka', async () => {
    mount()
    const prac = await screen.findByRole('region', { name: 'Pracownicy' })
    const pierwszy = () => tekst(within(prac).getAllByRole('row')[1])
    expect(pierwszy()).toContain('JAN TESTOWY')
    fireEvent.click(within(prac).getByRole('button', { name: 'Stanowisko' }))
    expect(pierwszy()).toContain('ADAM PRZYKŁADOWY')
  })

  it('zmiana okresu: stare liczby nie stoją pod nowym okresem w trakcie liczenia', async () => {
    mount()
    await gotowe()
    deb.stats.mockReturnValueOnce(new Promise(() => {}))
    fireEvent.click(screen.getByRole('button', { name: 'Miesiąc' }))
    await waitFor(() => expect(screen.queryByText('7,10 zł')).toBeNull())
  })

  it('Drukuj → arkusz A4 z ceną i tabelami', async () => {
    let arkusz = ''
    druk.drukuj.mockImplementation(async () => { arkusz = tekst(document.querySelector('.print-sheet')!) })
    mount()
    await gotowe()
    fireEvent.click(screen.getByRole('button', { name: 'Drukuj' }))
    await waitFor(() => expect(druk.drukuj).toHaveBeenCalledWith({ rodzaj: 'inne', tytul: 'Rozbiór 2026-11-28' }))
    expect(arkusz).toContain('Rozbiór, 28.11.2026')
    expect(arkusz).toContain('JAN TESTOWY')
    await waitFor(() => expect(document.querySelector('.print-sheet')).toBeNull())
  })

  it('błąd serwera → komunikat i ponowienie', async () => {
    deb.historia.mockRejectedValueOnce(new Error('brak połączenia'))
    mount()
    expect(await screen.findByRole('alert')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Spróbuj ponownie' }))
    await gotowe()
  })
})
