// @vitest-environment jsdom
import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
const m = vi.hoisted(() => ({ komputery: vi.fn(), zlec: vi.fn(), paczka: vi.fn(), ponow: vi.fn(), wyszlo: vi.fn(), anuluj: vi.fn(), user: { role: 'admin' } }))
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object), BASE: 'http://s/api', drukApi: m }))
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: m.user }) }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: () => 'online' }))
import { AppCtx, type AppApi } from '../shell/context'
import { DrukujWBiurze } from './DrukujWBiurze'
import { Paczka } from './Paczka'

const P = [{ key: 'fv-1', etykieta: 'Faktura', numer: 'FS 1/01/2027', url: 'http://s/api/faktury-subiekt/f/pdf', plik: 'a.pdf', kopie: 2 }, { key: 'wz-1', etykieta: 'WZ', numer: 'WZ/1/01/27', url: 'http://s/api/wz/w/pdf', plik: 'b.pdf' }]
const K = [{ id: 'DESKTOP-SUB', subiekt: true, drukarka: 'KONICA', kto: 'Artur' }, { id: 'BIURO-2', subiekt: false, drukarka: 'KONICA', kto: 'Iwona' }, { id: 'LAPTOP', subiekt: false, drukarka: '', kto: 'Iwona' }]
const st = (stan: string, powod = '') => ({ id: 'z1', tytul: 'WZ/1/01/27', rodzaj: 'wz', kopie: 1, stan, powod, komputer: 'BIURO-2' })
const ctx = (e: React.ReactNode) => render(<AppCtx.Provider value={{ toast: vi.fn() } as unknown as AppApi}>{e}</AppCtx.Provider>)
beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); m.user = { role: 'admin' }; m.komputery.mockResolvedValue(K); m.paczka.mockResolvedValue([st('wydrukowane')]) })
afterEach(cleanup)

it('domyślnie komputer z Subiektem, kopie jak w biurze, komputera bez drukarki nie da się wybrać', async () => {
  m.zlec.mockResolvedValue([st('czeka')]); ctx(<DrukujWBiurze papiery={P} onClose={() => {}} />)
  expect((await screen.findByRole('radio', { name: /Komputer z Subiektem/ }) as HTMLInputElement).checked).toBe(true)
  expect((screen.getByRole('radio', { name: /LAPTOP/ }) as HTMLInputElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Więcej kopii, WZ/1/01/27' })); fireEvent.click(screen.getByRole('button', { name: 'Mniej kopii, Faktura FS 1/01/2027' }))
  fireEvent.click(screen.getByRole('radio', { name: /BIURO-2/ })); fireEvent.click(screen.getByRole('button', { name: 'Drukuj 2 dokumenty' }))
  await waitFor(() => expect(m.zlec).toHaveBeenCalledWith({ komputerId: 'BIURO-2', paczka: expect.any(String), dokumenty: [
    { rodzaj: 'faktura', tytul: 'Faktura FS 1/01/2027', url: '/faktury-subiekt/f/pdf', kopie: 1 }, { rodzaj: 'wz', tytul: 'WZ/1/01/27', url: '/wz/w/pdf', kopie: 2 }] }))
  cleanup(); ctx(<DrukujWBiurze papiery={P} onClose={() => {}} />)            // następnym razem ten sam komputer
  await waitFor(() => expect((screen.getByRole('radio', { name: /BIURO-2/ }) as HTMLInputElement).checked).toBe(true))
})
it('zerwane połączenie: drugie dotknięcie idzie z tym samym numerem paczki', async () => {
  m.zlec.mockRejectedValueOnce(new Error('Brak połączenia')).mockResolvedValue([st('czeka')]); ctx(<DrukujWBiurze papiery={P} onClose={() => {}} />)
  const b = await screen.findByRole('button', { name: 'Drukuj 2 dokumenty' }); await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(b); expect(await screen.findByText('Brak połączenia')).toBeTruthy(); fireEvent.click(screen.getByRole('button', { name: 'Drukuj 2 dokumenty' }))
  await waitFor(() => expect(m.zlec).toHaveBeenCalledTimes(2)); expect(m.zlec.mock.calls[0][0].paczka).toBe(m.zlec.mock.calls[1][0].paczka)
})
const wyslij = async (stan: ReturnType<typeof st>) => { m.zlec.mockResolvedValue([stan]); m.paczka.mockResolvedValue([stan]); ctx(<DrukujWBiurze papiery={[P[1]]} onClose={() => {}} />)
  const b = await screen.findByRole('button', { name: 'Drukuj 1 dokument' }); await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false)); await act(async () => { fireEvent.click(b) }) }
it('wydrukowane: mówi, na którym komputerze', async () => {
  await wyslij(st('wydrukowane')); expect(screen.getByText('Wysłane do drukarki')).toBeTruthy(); expect(screen.getByText(/BIURO-2/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /jeszcze raz/ })).toBeNull()
})
it('nie wiadomo, czy wyszło: decyduje człowiek', async () => {
  m.wyszlo.mockResolvedValue({ ok: true }); m.ponow.mockResolvedValue({ ok: true }); await wyslij(st('niepewne'))
  expect(screen.getByText(/Sprawdź przy drukarce/)).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Papier wyszedł, WZ/1/01/27' })) }); expect(m.wyszlo).toHaveBeenCalledWith('z1')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Drukuj jeszcze raz, WZ/1/01/27' })) }); expect(m.ponow).toHaveBeenCalledWith('z1')
})
it('błąd pokazuje powód; czekające można anulować', async () => {
  await wyslij(st('blad', 'Drukarka „KONICA” jest niedostępna')); expect(screen.getByText('Drukarka „KONICA” jest niedostępna')).toBeTruthy(); expect(screen.getByRole('button', { name: 'Drukuj jeszcze raz, WZ/1/01/27' })).toBeTruthy(); cleanup()
  m.anuluj.mockResolvedValue({ ok: true }); await wyslij(st('czeka')); await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Anuluj druk' })) }); expect(m.anuluj).toHaveBeenCalled()
})
it('komputer włączony w trakcie pojawia się sam, a wyłączony znika z wyboru', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    m.komputery.mockResolvedValue([]); ctx(<DrukujWBiurze papiery={P} onClose={() => {}} />)
    expect(screen.getByText('Szukam komputerów w biurze…')).toBeTruthy()
    await act(async () => { await vi.advanceTimersByTimeAsync(7000) })
    expect(screen.getByText(/Włącz PROTRIMĘ na komputerze w biurze/)).toBeTruthy()
    const b = () => screen.getByRole('button', { name: 'Drukuj 2 dokumenty' }) as HTMLButtonElement; expect(b().disabled).toBe(true)
    m.komputery.mockResolvedValue([K[1]]); await act(async () => { await vi.advanceTimersByTimeAsync(3500) })
    expect((screen.getByRole('radio', { name: /BIURO-2/ }) as HTMLInputElement).checked).toBe(true); expect(b().disabled).toBe(false)
    m.komputery.mockResolvedValue([K[0]]); await act(async () => { await vi.advanceTimersByTimeAsync(3500) })
    expect(screen.queryByRole('radio', { name: /BIURO-2/ })).toBeNull(); expect((screen.getByRole('radio', { name: /Subiektem/ }) as HTMLInputElement).checked).toBe(true)
  } finally { vi.useRealTimers() }
})
it('w paczce drukuje zaznaczone; konto do podglądu nie ma przycisku', async () => {
  const paczka = () => ctx(<Paczka papiery={P} nazwa="BAR" onOtworz={() => {}} onZmiana={() => {}} />)
  paczka(); fireEvent.click(screen.getByRole('checkbox', { name: 'WZ WZ/1/01/27' })); fireEvent.click(screen.getByRole('button', { name: 'Drukuj w biurze' }))
  const okno = await screen.findByRole('dialog'); expect(within(okno).getByRole('button', { name: 'Drukuj 1 dokument' })).toBeTruthy(); cleanup()
  m.user = { role: 'podglad' }; paczka(); expect(screen.queryByRole('button', { name: 'Drukuj w biurze' })).toBeNull()
})
