// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../../shell/context'

/** Skanowanie HDI własnym mostem — polecenia Windows udaje `invoke` (dane zmyślone). */
const most = vi.hoisted(() => ({ invoke: vi.fn(), scanHdi: vi.fn(), attach: vi.fn(), create: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: most.invoke, Channel: class { onmessage: (p: unknown) => void = () => {} } }))
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig() as object),
  suppliersApi: { list: async () => [{ id: 's1', name: 'DOSTAWCA TESTOWY', displayName: '' }] },
  rawBatchesApi: { materialTypes: async () => [{ id: 'mat-cwiartka', name: 'Ćwiartka z kurczaka', requiresDeboning: true, receivable: true, category: 'drob' }], nextNumber: async () => ({ suggestedBatchNo: '680' }) },
  receptionsApi: { nextNumber: async () => ({ suggestedReceptionNo: '10' }), scanHdi: most.scanHdi, attachHdiScan: most.attach, create: most.create },
}))
import { PrzyjecieEditor } from './PrzyjecieEditor'

const app = { toast: vi.fn(), setPanel: vi.fn(), prosty: true, panel: 'dol', appRef: { current: null }, scale: 1 } as unknown as AppApi
const BIURO = { nazwa: 'Kopiarka testowa', ip: '10.0.0.5', id: 'urn:uuid:1', adres: 'http://10.0.0.5/skan' }
const ODCZYT = { lines: [{ kgReceived: 500, supplierBatchNo: 'T-1', slaughterDate: '2026-12-20', expiryDate: '2026-12-28' }], totalKg: 500, sumOk: true, supplier: null, scanId: 'x' }
let ustawienia: unknown
let skan: (a: { zrodlo: string; postep: { onmessage: (p: unknown) => void } }) => Promise<string>
let lista: unknown[]
const wolania = (cmd: string) => most.invoke.mock.calls.filter(c => c[0] === cmd)

afterEach(() => { cleanup(); delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ })
beforeEach(() => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}
  most.invoke.mockReset(); most.scanHdi.mockReset().mockResolvedValue(ODCZYT)
  ustawienia = { sposob: 'siec', skaner: BIURO }; lista = [BIURO]; skan = async () => btoa('%PDF-1.4')
  most.invoke.mockImplementation(async (cmd: string, a: never) => {
    if (cmd === 'skaner_ustawienia') return ustawienia
    if (cmd === 'skaner_szukaj') return lista
    if (cmd === 'skaner_skanuj') return skan(a)
    if (cmd === 'scan_document') return btoa('%PDF-1.4')
    return ''
  })
})
const otworz = async () => {
  render(<AppCtx.Provider value={app}><PrzyjecieEditor tabId="t" active setCmds={() => {}} onDone={() => {}} /></AppCtx.Provider>)
  return screen.findByRole('button', { name: 'Skanuj HDI' })
}

describe('skanowanie HDI własnym mostem', () => {
  it('wybrany skaner: jedno kliknięcie skanuje z podajnika i wypełnia pozycje', async () => {
    fireEvent.click(await otworz())
    await screen.findByText(/Odczytano 1 pozycję/)
    expect(wolania('skaner_skanuj')[0][1].zrodlo).toBe('podajnik')
    expect(wolania('scan_document')).toHaveLength(0)
    expect((most.scanHdi.mock.calls[0][0] as File).type).toBe('application/pdf')
    expect((screen.getByLabelText('Nr partii, pozycja 1') as HTMLInputElement).value).toBe('T-1')
    expect(screen.getByRole('button', { name: 'Zobacz skan' })).toBeTruthy()
  })

  /** Pozycja wpisana ręcznie i zapis z potwierdzeniem. */
  const wpiszIZapisz = async () => {
    fireEvent.change(screen.getByLabelText('Masa netto, pozycja 1'), { target: { value: '500' } })
    fireEvent.change(screen.getByLabelText('Nr partii, pozycja 1'), { target: { value: 'R-1' } })
    fireEvent.change(screen.getByLabelText(/^Cena \/ kg/), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('Data uboju, pozycja 1'), { target: { value: '2026-12-24' } })
    fireEvent.change(screen.getByLabelText('Data ważności, pozycja 1'), { target: { value: '2027-01-02' } })
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Potwierdź' }))
    await waitFor(() => expect(most.create).toHaveBeenCalled())
  }
  it('nieznany wzór HDI: skan zostaje przy przyjęciu, pozycje wpisuje się ręcznie', async () => {
    most.scanHdi.mockResolvedValue({ ...ODCZYT, lines: [], scanId: 'skan-7', supplier: { id: 's1', name: 'DOSTAWCA TESTOWY', matchedBy: 'NIP' } })
    most.create.mockReset().mockResolvedValue({ reception: { id: 'r9', reception_no: '10/12' }, batches: [] }); most.attach.mockReset()
    fireEvent.click(await otworz())
    await screen.findByText(/Skan będzie dołączony do przyjęcia/)
    await wpiszIZapisz()
    expect(JSON.stringify(most.create.mock.calls[0][0])).toContain('skan-7')
    expect(most.attach).not.toHaveBeenCalled()
  })

  it('błąd odczytu: skan dołącza się po zapisie', async () => {
    most.scanHdi.mockResolvedValueOnce({ ...ODCZYT, lines: [], scanId: 'stary', supplier: { id: 's1', name: 'DOSTAWCA TESTOWY', matchedBy: 'NIP' } }).mockRejectedValueOnce(new Error('Odczyt dokumentu trwał zbyt długo'))
    most.create.mockReset().mockResolvedValue({ reception: { id: 'r9', reception_no: '10/12' }, batches: [] }); most.attach.mockReset().mockResolvedValue(undefined)
    fireEvent.click(await otworz()); await screen.findByText(/Skan będzie dołączony/)
    fireEvent.click(screen.getByRole('button', { name: 'Skanuj HDI' })); await screen.findByText(/dołączy się do przyjęcia przy zapisie/)
    await wpiszIZapisz()
    await waitFor(() => expect(most.attach).toHaveBeenCalledWith('r9', expect.any(File)))
    expect(JSON.stringify(most.create.mock.calls[0][0])).not.toContain('stary')
  })

  it('pokazuje stronę i pozwala przerwać', async () => {
    let koniec: (e: unknown) => void = () => {}
    skan = a => new Promise((_, r) => { koniec = r; a.postep.onmessage({ etap: 'skanuje', strona: 2 }) })
    fireEvent.click(await otworz())
    await screen.findByText('Skanuję stronę 2…')
    expect(screen.getByText('Skanuję stronę 2…').closest('.praca-nakladka')!.querySelector('.praca-kolko.skaner')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Przerwij' }))
    await screen.findByText('Przerywam…')
    await waitFor(() => expect(wolania('skaner_przerwij')).toHaveLength(1))
    koniec({ kod: 'przerwano', message: 'Skanowanie przerwane.' })
    await screen.findByText(/Skanowanie przerwane/)
    expect(most.scanHdi).not.toHaveBeenCalled()
    expect(document.querySelector('.praca-nakladka')).toBeNull()
  })

  it('pusty podajnik: skan z szyby jednym kliknięciem', async () => {
    skan = async a => { if (a.zrodlo === 'podajnik') throw { kod: 'pusty_podajnik', message: 'W podajniku nie ma kartki.' }; return btoa('%PDF-1.4') }
    fireEvent.click(await otworz())
    fireEvent.click(await screen.findByRole('button', { name: 'Skanuj z szyby' }))
    await screen.findByText(/Odczytano 1 pozycję/)
    expect(wolania('skaner_skanuj').map(c => c[1].zrodlo)).toEqual(['podajnik', 'szyba'])
  })

  it('pierwszy raz: wybór skanera, zapis i od razu skan — bez „przerwij” po drodze', async () => {
    ustawienia = { sposob: '', skaner: null }
    fireEvent.click(await otworz())
    fireEvent.click(await screen.findByRole('button', { name: 'Wybierz i skanuj' }))
    await screen.findByText(/Odczytano 1 pozycję/)
    expect(wolania('skaner_zapisz')[0][1]).toEqual({ ustawienia: { sposob: 'siec', skaner: BIURO } })
    expect(wolania('skaner_przerwij')).toHaveLength(0)
  })

  it('drukarka z wyłączonym skanowaniem dostaje instrukcję, nie „nie znaleziono”', async () => {
    ustawienia = { sposob: '', skaner: null }; lista = [{ ...BIURO, adres: '' }]
    fireEvent.click(await otworz())
    await screen.findByText(/ma wyłączone skanowanie z komputera/)
    expect(screen.queryByRole('button', { name: 'Wybierz i skanuj' })).toBeNull()
  })

  it('drukarka milczy: okno mówi, co włączyć na jej ekranie, i podpowiada NAPS2', async () => {
    ustawienia = { sposob: '', skaner: null }; lista = []
    fireEvent.click(await otworz())
    await screen.findByText(/nie odpowiada na pytanie o skanowanie/)
    expect(screen.getByText(/Ustawienia DPWS/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Skanuj przez NAPS2' })).toBeTruthy()
  })

  it('NAPS2 zostaje: wybrany w oknie skanuje po staremu', async () => {
    ustawienia = { sposob: '', skaner: null }
    fireEvent.click(await otworz())
    fireEvent.click(await screen.findByRole('button', { name: 'Skanuj przez NAPS2' }))
    await screen.findByText(/Odczytano 1 pozycję/)
    expect(wolania('scan_document')).toHaveLength(1)
    expect(wolania('skaner_skanuj')).toHaveLength(0)
  })

  it('kółko widać przez cały czas: skan przez NAPS2, potem odczyt', async () => {
    ustawienia = { sposob: 'naps', skaner: null }
    let gotowy: (v: string) => void = () => {}, odczytany: (v: unknown) => void = () => {}
    const stare = most.invoke.getMockImplementation()!
    most.invoke.mockImplementation((c: string, a: never) => c === 'scan_document' ? new Promise(r => { gotowy = r }) : stare(c, a))
    most.scanHdi.mockReturnValue(new Promise(r => { odczytany = r }))
    fireEvent.click(await otworz())
    await screen.findByText('Skanuję przez NAPS2…')
    gotowy(btoa('%PDF-1.4'))
    await screen.findByText('Odczytuję dane z HDI…')
    expect(document.querySelector('.praca-nakladka .praca-kolko')).toBeTruthy()
    odczytany(ODCZYT)
    await screen.findByText(/Odczytano 1 pozycję/)
    expect(document.querySelector('.praca-nakladka')).toBeNull()
  })

  it('awaria skanera: NAPS2 i opis błędu pod ręką', async () => {
    skan = async () => { throw { kod: 'brak_polaczenia', message: 'Nie mogę połączyć się ze skanerem.' } }
    fireEvent.click(await otworz())
    await screen.findByText(/Nie mogę połączyć się/)
    expect(screen.getByRole('button', { name: 'Kopiuj opis błędu' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Skanuj przez NAPS2' }))
    await screen.findByText(/Odczytano 1 pozycję/)
  })
})
