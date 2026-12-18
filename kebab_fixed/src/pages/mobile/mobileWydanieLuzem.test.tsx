// @vitest-environment jsdom
/**
 * Wydanie luzem: skan etykiety kartonu musi dorzucić CAŁY karton — także
 * z nowej etykiety DataMatrix, która niesie kod bez „|” (`SCARTON<id>`,
 * 18.12.2026). Wcześniej strona rozpoznawała karton tylko po `SCARTON|`
 * i nowy kod szedł do skanu sztuki („Nieprawidłowy kod QR sztuki”).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const api = vi.hoisted(() => ({
  listOpen: vi.fn(), detail: vi.fn(), scan: vi.fn(), scanCarton: vi.fn(), clients: vi.fn(),
}))
vi.mock('@/lib/api', () => ({
  dispatchesApi: { listOpen: api.listOpen, detail: api.detail, scan: api.scan, scanCarton: api.scanCarton },
  clientsApi: { list: api.clients },
}))
vi.mock('@/lib/clientNames', () => ({ useClientNames: () => (n: string) => n }))
vi.mock('@/features/pwa/beep', () => ({ beepOk: vi.fn(), beepErr: vi.fn() }))
vi.mock('@/components/scan/QrScannerModal', () => ({ QrScannerModal: () => null }))
import { MobileWydanieLuzemPage } from './MobileWydanieLuzemPage'

const ID = '6ecfaf91b52e45cb8816'

beforeEach(() => {
  vi.resetAllMocks()
  api.clients.mockResolvedValue([])
  api.listOpen.mockResolvedValue([{ id: 'd1', clientName: 'KLIENT TEST', qty: 0 }])
  api.detail.mockResolvedValue({ qty: 0, batch_breakdown: [] })
  api.scanCarton.mockResolvedValue({ qty: 20, added: 20, cartonNo: '000004', batchBreakdown: [] })
  api.scan.mockRejectedValue(new Error('Nieprawidłowy kod QR sztuki'))
})
afterEach(cleanup)

async function otworzWydanie() {
  render(<MemoryRouter><MobileWydanieLuzemPage /></MemoryRouter>)
  fireEvent.click(await screen.findByText('KLIENT TEST'))
  return screen.findByPlaceholderText('Zeskanuj QR sztuki lub kartonu')
}

describe('Wydanie luzem — skan kartonu', () => {
  it.each([`SCARTON${ID}`, `SCARTON|${ID}`, `]d2SCARTON${ID}`])('kod kartonu %s dorzuca cały karton', async kod => {
    const pole = await otworzWydanie()
    fireEvent.change(pole, { target: { value: kod } })
    fireEvent.submit(pole.closest('form')!)
    await waitFor(() => expect(api.scanCarton).toHaveBeenCalledWith('d1', `SCARTON|${ID}`))
    expect(api.scan).not.toHaveBeenCalled()
    expect(await screen.findByText(/Karton 000004 dodany — 20 szt/)).toBeTruthy()
  })
})
