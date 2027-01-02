// @vitest-environment jsdom
import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
const m = vi.hoisted(() => ({ pobierz: vi.fn(), wynik: vi.fn(), druk: vi.fn(), drukarka: vi.fn(), dostepny: vi.fn(), komputer: vi.fn(), stanTu: vi.fn(), toast: vi.fn(), sygnal: { f: () => {} } }))
vi.mock('@/lib/api', () => ({ drukApi: { pobierz: m.pobierz, wynik: m.wynik } }))
vi.mock('@/lib/druk/zdalny', () => ({ drukujZlecenie: m.druk, drukarkaNaTelefon: m.drukarka }))
vi.mock('@/lib/druk/natywny', () => ({ natywny: { dostepny: m.dostepny, komputer: m.komputer } }))
vi.mock('../modules/wysylki/subiektTu', () => ({ stanTu: m.stanTu }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: (_t: string[], f: () => void, o: { aktywny: boolean }) => { m.sygnal.f = o.aktywny ? f : () => {} } }))
import { useDrukZTelefonu } from './DrukZTelefonu'

const zl = (id: string) => ({ id, proba: 1, rodzaj: 'wz', tytul: `WZ/${id}`, url: `/wz/${id}/pdf`, kopie: 1, zlecil: 'Artur' })
const odp = (zlecenie: unknown = null) => ({ zlecenie })
function Proba() { useDrukZTelefonu(m.toast); return null }
beforeEach(() => { vi.clearAllMocks(); m.dostepny.mockResolvedValue(true); m.komputer.mockResolvedValue('DESKTOP-1'); m.stanTu.mockResolvedValue({ tu: true }); m.drukarka.mockResolvedValue('KONICA'); m.druk.mockResolvedValue({ drukarka: 'KONICA', zasobnik: 'Zasobnik 1', stron: 1 }); m.wynik.mockResolvedValue({ ok: true }); m.pobierz.mockResolvedValue(odp()) })
afterEach(cleanup)

it('drukuje zlecenia po kolei, każde raz, i odsyła wynik', async () => {
  m.pobierz.mockResolvedValueOnce(odp(zl('1'))).mockResolvedValueOnce(odp(zl('2')))
  render(<Proba />)
  await waitFor(() => expect(m.wynik).toHaveBeenCalledTimes(2))
  expect(m.druk.mock.calls.map(c => c[0].id)).toEqual(['1', '2'])
  expect(m.wynik).toHaveBeenCalledWith('1', { proba: 1, ok: true, drukarka: 'KONICA', zasobnik: 'Zasobnik 1', stron: 1 })
  expect(m.toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ok', title: 'Wydrukowano z telefonu: WZ/1' }))
  expect(m.pobierz).toHaveBeenCalledWith('DESKTOP-1', { drukarka: 'KONICA', subiekt: true })
})
it('sygnał w trakcie drukowania nie uruchamia drugiego druku tego samego', async () => {
  let koniec: (v: unknown) => void = () => {}
  m.druk.mockReturnValueOnce(new Promise(r => { koniec = r })); m.pobierz.mockResolvedValueOnce(odp(zl('1')))
  render(<Proba />); await waitFor(() => expect(m.druk).toHaveBeenCalledTimes(1))
  const ile = m.pobierz.mock.calls.length
  await act(async () => { m.sygnal.f(); m.sygnal.f() })
  expect(m.pobierz).toHaveBeenCalledTimes(ile); expect(m.druk).toHaveBeenCalledTimes(1)
  await act(async () => { koniec({ drukarka: 'KONICA', zasobnik: '', stron: 1 }) })
  await waitFor(() => expect(m.pobierz.mock.calls.length).toBeGreaterThan(ile))   // sygnał z czasu druku nie przepada
})
it('błąd drukarki wraca z powodem, a następne zlecenie idzie dalej', async () => {
  m.druk.mockRejectedValueOnce(new Error('Drukarka „KONICA” jest niedostępna')); m.pobierz.mockResolvedValueOnce(odp(zl('1'))).mockResolvedValueOnce(odp(zl('2')))
  render(<Proba />); await waitFor(() => expect(m.wynik).toHaveBeenCalledTimes(2))
  expect(m.wynik).toHaveBeenNthCalledWith(1, '1', { proba: 1, ok: false, powod: 'Drukarka „KONICA” jest niedostępna' })
})
it('nieudane odesłanie wyniku powtarza samą odpowiedź, nie druk', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    m.wynik.mockRejectedValueOnce(new Error('sieć')); m.pobierz.mockResolvedValueOnce(odp(zl('1')))
    render(<Proba />); await waitFor(() => expect(m.wynik).toHaveBeenCalledTimes(1))
    await act(async () => { await vi.advanceTimersByTimeAsync(4000) })
    expect(m.wynik).toHaveBeenCalledTimes(2); expect(m.druk).toHaveBeenCalledTimes(1)
  } finally { vi.useRealTimers() }
})
it('komputer bez drukarki dokumentów też się zgłasza, a po pierwszym wydruku sam dopisuje drukarkę', async () => {
  m.drukarka.mockResolvedValueOnce(''); render(<Proba />)
  await waitFor(() => expect(m.pobierz).toHaveBeenLastCalledWith('DESKTOP-1', { drukarka: '', subiekt: true }))
  await act(async () => { m.sygnal.f() }); await waitFor(() => expect(m.pobierz).toHaveBeenLastCalledWith('DESKTOP-1', { drukarka: 'KONICA', subiekt: true }))
})
it('przeglądarka nie pyta o zlecenia', async () => {
  m.dostepny.mockResolvedValue(false); render(<Proba />); await act(async () => {}); expect(m.pobierz).not.toHaveBeenCalled()
})
