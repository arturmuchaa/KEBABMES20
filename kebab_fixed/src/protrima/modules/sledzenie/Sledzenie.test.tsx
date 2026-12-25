// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'
import { WYNIK } from './daneTestowe.fixture'
import { KARTA } from './karta-dostawy/dane.fixture'

const sl = vi.hoisted(() => ({ szukaj: vi.fn(), wynik: vi.fn(), braki: vi.fn() }))
const wy = vi.hoisted(() => ({ zaloz: vi.fn() }))
const kd = vi.hoisted(() => ({ dostawy: vi.fn(), karta: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), sledzenieApi: sl, wycofanieApi: wy, kartaDostawyApi: kd }))
vi.mock('../../zaklad/firma', () => ({ useFirma: () => ({ name: 'Zakład Testowy', vetNumber: '12345678' }) }))
import { SledzenieModule } from './SledzenieModule'

const app = { toast: vi.fn(), setPanel: vi.fn(), panel: 'dol', appRef: { current: null }, scale: 1, openModule: vi.fn() } as unknown as AppApi
const mount = () => render(<AppCtx.Provider value={app}><div className="app"><SledzenieModule active setCtx={vi.fn()} setCmds={vi.fn()} /></div></AppCtx.Provider>)
const wpisz = (t: string) => { const p = screen.getByLabelText('Szukaj partii lub dokumentu'); fireEvent.change(p, { target: { value: t } }); fireEvent.keyDown(p, { key: 'Enter' }) }

describe('Śledzenie partii — ekran', () => {
  afterEach(cleanup)
  beforeEach(() => { sl.szukaj.mockReset(); sl.wynik.mockReset(); sl.braki.mockReset(); sl.braki.mockResolvedValue([]) })

  it('partia przekazana ze Stanu surowca otwiera się sama', async () => {
    sl.wynik.mockResolvedValue(WYNIK); sessionStorage.setItem('sledzenie:partia', '901')
    mount()
    await waitFor(() => expect(sl.wynik).toHaveBeenCalledWith('wsad', '901'))
    expect(sessionStorage.getItem('sledzenie:partia')).toBeNull()
  })
  it('jedno trafienie otwiera wynik od razu', async () => {
    sl.szukaj.mockResolvedValue([WYNIK.start]); sl.wynik.mockResolvedValue(WYNIK)
    mount(); wpisz('051126 683')
    await waitFor(() => expect(sl.wynik).toHaveBeenCalledWith('partia_wyrobu', '051126 683'))
    const w = await screen.findByLabelText('Wynik śledzenia')
    expect(within(w).getByText('12/11')).toBeTruthy()
    expect(within(w).getByText('Hurtownia Testowa')).toBeTruthy()
    expect(within(w).getAllByText('15/11/26').length).toBeGreaterThan(0)
    expect(within(w).getByText('DF/3/11')).toBeTruthy()
    expect(within(w).getByText(/odpowiedź w 0,07 s/)).toBeTruthy()
  })

  it('Karta dostawy: pobiera dostawy śledzonej partii i otwiera kartę do druku', async () => {
    sl.szukaj.mockResolvedValue([WYNIK.start]); sl.wynik.mockResolvedValue(WYNIK)
    kd.dostawy.mockResolvedValue(['p11']); kd.karta.mockResolvedValue(KARTA)
    mount(); wpisz('051126 683')
    fireEvent.click(await screen.findByRole('button', { name: /Karta dostawy/ }))
    await waitFor(() => expect(kd.dostawy).toHaveBeenCalledWith('partia_wyrobu', '051126 683'))
    expect(kd.karta).toHaveBeenCalledWith('p11')
    expect(await screen.findByRole('dialog', { name: /Karta identyfikowalności dostawy 11\/11/ })).toBeTruthy()
  })

  it('Karta dostawy: bez dostaw w śledzonej partii — komunikat zamiast pustego okna', async () => {
    sl.szukaj.mockResolvedValue([WYNIK.start]); sl.wynik.mockResolvedValue(WYNIK)
    kd.dostawy.mockResolvedValue([]); kd.karta.mockReset()
    mount(); wpisz('051126 683')
    fireEvent.click(await screen.findByRole('button', { name: /Karta dostawy/ }))
    await waitFor(() => expect(app.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Brak przyjęcia mięsa dla tej partii' })))
    expect(kd.karta).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('kilka trafień daje listę wyboru', async () => {
    sl.szukaj.mockResolvedValue([{ typ: 'wsad', klucz: '743', opis: 'Partia surowca 743' }, { typ: 'partia_dostawcy', klucz: '743', opis: 'Partia dostawcy 743' }])
    sl.wynik.mockResolvedValue(WYNIK)
    mount(); wpisz('743')
    fireEvent.click(await screen.findByRole('button', { name: /Partia dostawcy 743/ }))
    await waitFor(() => expect(sl.wynik).toHaveBeenCalledWith('partia_dostawcy', '743'))
  })

  it('brak trafień — komunikat', async () => {
    sl.szukaj.mockResolvedValue([])
    mount(); wpisz('999')
    expect(await screen.findByText(/Nic nie znaleziono dla „999”/)).toBeTruthy()
  })

  it('bilans pokazuje wydania bez HDI na żółto, odbiorcy bez HDI oznaczeni', async () => {
    sl.szukaj.mockResolvedValue([WYNIK.start]); sl.wynik.mockResolvedValue(WYNIK)
    mount(); wpisz('051126 683')
    const bilans = await screen.findByLabelText('Bilans ilości')
    expect(within(bilans).getByText(/147 szt wydano bez HDI/).closest('.sl-uwaga')!.className).toMatch(/warn/)
    const kl = screen.getByLabelText('Odbiorcy')
    expect(within(kl).getByText('Odbiorca B').closest('tr')!.textContent).toMatch(/bez HDI/)
    expect(within(kl).getByText('+48 600 000 000')).toBeTruthy()
  })

  it('liczby w tabelach wyrównane do prawej (bez klasy tnum, która wyrównuje do lewej)', async () => {
    sl.szukaj.mockResolvedValue([WYNIK.start]); sl.wynik.mockResolvedValue(WYNIK)
    const { container } = mount(); wpisz('051126 683')
    await screen.findByLabelText('Odbiorcy')
    expect(container.querySelectorAll('td.num.tnum').length).toBe(0)
  })

  it('wariant HDI jest pokazany, ale przekreślony z powodem', async () => {
    sl.szukaj.mockResolvedValue([WYNIK.start]); sl.wynik.mockResolvedValue(WYNIK)
    mount(); wpisz('051126 683')
    const el = await screen.findByText('19/11/26/1')
    expect(el.closest('li')!.className).toMatch(/sl-pominiete/)
    expect(el.closest('li')!.textContent).toMatch(/wariant do faktury/)
  })

  it('Ctrl+F ustawia fokus w polu', async () => {
    mount()
    fireEvent.keyDown(screen.getByLabelText('Wynik śledzenia albo pusty stan').parentElement!, { key: 'f', ctrlKey: true })
    expect(document.activeElement).toBe(screen.getByLabelText('Szukaj partii lub dokumentu'))
  })

  it('otwiera raport do druku', async () => {
    sl.szukaj.mockResolvedValue([WYNIK.start]); sl.wynik.mockResolvedValue(WYNIK)
    mount(); wpisz('051126 683')
    fireEvent.click(await screen.findByRole('button', { name: /Raport do druku/ }))
    expect(await screen.findByText('Raport identyfikowalności — 051126 683')).toBeTruthy()
  })

  it('zakłada test wycofania i przechodzi do modułu wycofania', async () => {
    sl.szukaj.mockResolvedValue([WYNIK.start]); sl.wynik.mockResolvedValue(WYNIK); wy.zaloz.mockResolvedValue({ id: 's9', number: 'T/1/26' })
    mount(); wpisz('051126 683')
    fireEvent.click(await screen.findByRole('button', { name: /Test wycofania/ }))
    await waitFor(() => expect(wy.zaloz).toHaveBeenCalledWith('partia_wyrobu', '051126 683', 'test'))
    expect(sessionStorage.getItem('wycofanie:otworz')).toBe('s9')
    expect(app.openModule).toHaveBeenCalledWith('wycofanie')
  })

  it('na starcie pokazuje partie bez pełnego śladu i otwiera wybraną', async () => {
    sl.braki.mockResolvedValue([
      { rodzaj: 'mieso_bez_wyrobu', typ: 'wsad', numer: '901', data: '2026-12-01', nazwa: 'Mięso z/s', dostawca: 'Hurtownia Testowa', kg: 500, szt: null },
      { rodzaj: 'wyrob_bez_miesa', typ: 'partia_wyrobu', numer: '051226 9010', data: '2026-12-05', nazwa: 'TEST', dostawca: null, kg: 60, szt: 3 }])
    sl.wynik.mockResolvedValue(WYNIK)
    mount()
    const g = await screen.findByLabelText('Mięso bez wyrobu')
    expect(within(g).getByText('Hurtownia Testowa')).toBeTruthy()
    expect(screen.queryByLabelText('Brak numeru partii dostawcy')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Śledź partię 051226 9010' }))
    await waitFor(() => expect(sl.wynik).toHaveBeenCalledWith('partia_wyrobu', '051226 9010'))
    expect(sl.wynik).toHaveBeenCalledTimes(1)
    fireEvent.click(await screen.findByRole('button', { name: 'Partie bez pełnego śladu' }))
    expect(await screen.findByLabelText('Mięso bez wyrobu')).toBeTruthy()
    expect(screen.queryByLabelText('Wynik śledzenia')).toBeNull()
  })

  it('bez luk mówi wprost, że ślad jest pełny, a okres można zmienić', async () => {
    mount()
    expect(await screen.findByText(/mają pełny ślad/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Rok' }))
    await waitFor(() => expect(sl.braki).toHaveBeenCalledTimes(2))
  })
})
