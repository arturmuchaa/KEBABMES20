// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, renderHook, waitFor } from '@testing-library/react'

const m = vi.hoisted(() => ({ get: vi.fn(), faktury: { lista: [] as any[], stan: null, odswiez: async () => undefined } }))
vi.mock('@/lib/api', async o => { const a = await o<typeof import('@/lib/api')>(); return { ...a,
  zaladunkiApi: { ...a.zaladunkiApi, get: m.get }, podzialApi: { ...a.podzialApi, kurs: vi.fn(async () => ({})) },
  vatUeApi: { ...a.vatUeApi, sprawdzKurs: vi.fn(async () => []) }, carriersApi: { ...a.carriersApi, list: vi.fn(async () => []) } } })
vi.mock('../../shell/context', () => ({ useApp: () => ({ toast: vi.fn() }) }))
vi.mock('../../data/store', () => ({ useOrders: () => ({ refresh: async () => undefined }) }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: () => undefined }))
vi.mock('./FakturaSubiekt', async orig => ({ ...(await orig() as object), useFakturyKursu: () => m.faktury }))
import { usePapieryKursu } from './usePapieryKursu'

// Dane fikcyjne.
const kurs = (faktura: any) => ({ id: 'k', plate: 'T1', finished_at: null, printed_at: null, pozycje: [{ order_id: 'o1', order_no: 'T/1', client_name: 'TESTOWY', wz_status: 'wystawiony', kg_zaladowane: 1000, zaladowano: [], wz: [], hdi: [], cmr: [], faktura }] })
const fv = (status: string) => [{ id: 'f1', orderId: 'o1', status, invoiceNo: 'FS 2/12/2026', celKg: 1000, szt: null }]
beforeEach(() => { m.get.mockReset(); m.faktury = { ...m.faktury, lista: [] } })
afterEach(cleanup)

it('faktura wystawiona po zmianie podziału sama wchodzi na listę dokumentów', async () => {
  m.get.mockResolvedValue(kurs(null)); m.faktury = { ...m.faktury, lista: fv('w_toku') }
  const h = renderHook(() => usePapieryKursu('k', true))
  await waitFor(() => expect(h.result.current.kurs).toBeTruthy())
  expect(m.get).toHaveBeenCalledTimes(1)
  m.get.mockResolvedValue(kurs({ id: 'f1', number: 'FS 2/12/2026' })); m.faktury = { ...m.faktury, lista: fv('wystawiona') }; h.rerender()
  await waitFor(() => expect(h.result.current.kurs?.pozycje[0].faktura?.number).toBe('FS 2/12/2026'))
  expect(m.get).toHaveBeenCalledTimes(2)
})

it('faktura bez PDF-a z Subiekta nie pobiera papierów w kółko', async () => {
  m.get.mockImplementation(async () => kurs(null)); m.faktury = { ...m.faktury, lista: fv('wystawiona') }
  const h = renderHook(() => usePapieryKursu('k', true))
  await waitFor(() => expect(m.get).toHaveBeenCalledTimes(2))
  m.faktury = { ...m.faktury, lista: fv('wystawiona') }; h.rerender()
  await new Promise(r => setTimeout(r, 100))
  expect(m.get).toHaveBeenCalledTimes(2)
})
