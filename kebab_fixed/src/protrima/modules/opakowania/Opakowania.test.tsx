// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within, act } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi, type Cmd } from '../../shell/context'

const api = vi.hoisted(() => ({ stan: vi.fn(), dodaj: vi.fn(), list: vi.fn(), create: vi.fn(), popraw: vi.fn(), cofnij: vi.fn(), eligible: vi.fn(), sign: vi.fn() }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: () => 'online' }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), opakowaniaApi: { stan: api.stan, dodaj: api.dodaj },
  ingredientReceptionsApi: { list: api.list, create: api.create, popraw: api.popraw, cofnij: api.cofnij }, signaturesApi: { eligible: api.eligible, sign: api.sign } }))
import { OpakowaniaModule } from './OpakowaniaModule'
import { bledy, braki, doApi, pustaDostawa, nowaLinia, dzisIso, type Dostawa } from './model'

const ost = { data: '2026-12-01', ilosc: 5000, cena: null, dostawca: 'TULEX', numer: 'DF/1/12' }
const T = { id: 't60', kod: '', nazwa: 'METAL 60CM', jednostka: 'szt', grupa: 'tuleje' as const, stan: 700, zuzycie28: 2800, naDni: 7, poziom: 'malo' as const, ostatnia: ost }
const M = { id: 'mix', kod: '', nazwa: 'MIX TEST', jednostka: 'kg', kategoria: 'spice_mix', aktywna: true, stan: 50, zuzycie28: 0, naDni: null, poziom: '' as const, ostatnia: null, termin: '2030-01-01', partie: [] }
const STAN = { opakowania: [{ ...T, id: 'a', nazwa: 'KARTON 45CM', poziom: '' as const, naDni: 90 }, T], przyprawy: [M], dostawcy: [{ id: 's', nazwa: 'TULEX', skrot: '', zakres: 'tuleje', dostaw: 3, pozycje: ['t60'] }] }
const DOK = { id: 'd1', receptionNo: 'DF/1/12', supplierId: 's', supplierName: 'TULEX', assortment: 'METAL 60CM', receivedDate: '2026-12-01', documentNo: '', visualCheck: 'bz', complianceCheck: 'bz', notes: '', decision: 'K', doneBy: '', checkedBy: '',
  lines: [{ id: 'l1', kind: 'packaging' as const, ingredientId: '', packagingId: 't60', ingredientName: 'METAL 60CM', unit: 'szt', qty: 5000, batchNo: '', expiryDate: '', pricePerUnit: 0 }], signatures: {}, cancelledAt: null, cancelReason: '' }
let cmds: Cmd[] = []
const mount = () => render(<AppCtx.Provider value={{ toast: vi.fn(), appRef: { current: null }, scale: 1 } as unknown as AppApi}><OpakowaniaModule active setCtx={() => {}} setCmds={c => { cmds = c }} /></AppCtx.Provider>)
afterEach(cleanup)
beforeEach(() => { Object.values(api).forEach(f => f.mockReset()); api.stan.mockResolvedValue(STAN); api.list.mockResolvedValue([DOK]) })

describe('model: instrukcja 1.3', () => {
  const d = (p: Partial<Dostawa> = {}): Dostawa => ({ ...pustaDostawa(), dostawca: 's', dokument: 'FV 1', wizualna: 'bz', zgodnosc: 'bz', linie: [{ ...nowaLinia(M), qty: '25,5', partia: 'L1', termin: '2030-01-01' }], ...p })
  it('komplet przechodzi, a decyzja wynika z ocen', () => { expect(bledy(d())).toEqual([]); expect(doApi(d())).toMatchObject({ haccp: true, decision: 'K', lines: [{ kind: 'ingredient', ingredientId: 'mix', qty: 25.5, batchNo: 'L1' }] }) })
  it('przyprawa bez partii i terminu nie przejdzie; tuleja nie musi ich mieć', () => {
    expect(bledy(d({ linie: [{ ...nowaLinia(M), qty: '5' }] }))).toHaveLength(2)
    expect(bledy(d({ linie: [{ ...nowaLinia(T), qty: '5' }] }))).toEqual([])
  })
  it('niezgodność wymaga decyzji i opisu; po terminie nie da się przyjąć', () => {
    expect(bledy(d({ wizualna: 'N' }))).toEqual(['Zdecyduj: przyjmujesz czy odmawiasz', 'Napisz w uwagach, co było nie tak'])
    expect(bledy(d({ linie: [{ ...nowaLinia(M), qty: '5', partia: 'x', termin: '2020-01-01' }] }))[0]).toContain('po terminie')
  })
  it('braki karty: dokument i podpisy; cofnięta nie prosi o nic', () => {
    expect(braki(DOK)).toEqual(['numer dokumentu', 'podpis: wykonał, sprawdził'])
    expect(braki({ ...DOK, cancelledAt: 'x' })).toEqual([])
  })
})

describe('Opakowania i przyprawy', () => {
  it('jedna grupa naraz, kończące się na górze', async () => {
    mount()
    await screen.findByText('METAL 60CM'); const w = screen.getAllByRole('row').slice(1)
    expect(w[0].textContent).toContain('METAL 60CM'); expect(w[0].textContent).toContain('na 7 dni, zamów')
    expect(screen.queryByText('MIX TEST')).toBeNull()
  })
  it('przyjęcie: dostawca, zwykły towar jednym kliknięciem, jak ostatnio, oceny, zapis', async () => {
    mount(); await screen.findByText('METAL 60CM')
    act(() => cmds.find(c => c.id === 'przyjmij')!.run!())
    const o = within(screen.getByRole('dialog'))
    fireEvent.click(o.getByRole('button', { name: 'Przyjmij na magazyn' }))
    expect(o.getByRole('alert').textContent).toContain('Wybierz dostawcę'); expect(api.create).not.toHaveBeenCalled()
    fireEvent.click(o.getByLabelText('Dostawca')); fireEvent.click(await screen.findByRole('option', { name: /TULEX/ }))
    fireEvent.click(o.getByRole('button', { name: 'METAL 60CM' })); fireEvent.click(o.getByRole('button', { name: /jak ostatnio/ }))
    expect(o.queryByText('Partia dostawcy')).toBeNull()
    fireEvent.change(o.getByLabelText('Numer dokumentu'), { target: { value: 'FV 7' } })
    o.getAllByRole('button', { name: 'Bez zastrzeżeń' }).forEach(b => fireEvent.click(b))
    api.create.mockRejectedValueOnce(new Error('Brak połączenia')).mockResolvedValue({ ...DOK, id: 'd1' })
    fireEvent.click(o.getByRole('button', { name: 'Przyjmij na magazyn' })); await o.findByText('Brak połączenia')
    fireEvent.click(o.getByRole('button', { name: 'Przyjmij na magazyn' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(api.create).toHaveBeenLastCalledWith(expect.objectContaining({ supplierId: 's', documentNo: 'FV 7', receivedDate: dzisIso(), decision: 'K', lines: [expect.objectContaining({ packagingId: 't60', qty: 5000 })] }))
    expect(await screen.findByRole('button', { name: 'Podpisz: Wykonał' })).toBeTruthy()
  })
  it('podpis idzie na ten dokument; poprawka i cofnięcie z powodem', async () => {
    api.eligible.mockResolvedValue([{ id: 'w', name: 'JAN', png: '' }]); api.sign.mockResolvedValue({})
    mount(); await screen.findByText('METAL 60CM'); fireEvent.click(screen.getByRole('button', { name: 'Dostawy' }))
    expect(await screen.findByText(/brakuje: numer dokumentu/)).toBeTruthy(); fireEvent.click(screen.getByText('DF/1/12'))
    fireEvent.click(screen.getByRole('button', { name: 'Podpisz: Sprawdził' })); fireEvent.click(await screen.findByRole('option', { name: /JAN/ }))
    fireEvent.change(screen.getByLabelText('PIN podpisującego'), { target: { value: '1234' } }); fireEvent.click(screen.getByRole('button', { name: 'Podpisz' }))
    await waitFor(() => expect(api.sign).toHaveBeenCalledWith({ docType: 'ingredient_reception', docId: 'd1', role: 'sprawdzil', workerId: 'w', pin: '1234' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Popraw…' })); fireEvent.change(screen.getByLabelText('Ilość, METAL 60CM'), { target: { value: '500' } })
    api.popraw.mockResolvedValue(DOK); fireEvent.click(screen.getByRole('button', { name: 'Zapisz poprawkę' }))
    await waitFor(() => expect(api.popraw).toHaveBeenCalledWith('d1', expect.objectContaining({ lines: [expect.objectContaining({ id: 'l1', qty: 500 })] })))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Cofnij dostawę…' })); const o = within(screen.getByRole('dialog'))
    fireEvent.change(o.getByLabelText('Powód'), { target: { value: 'wpisana dwa razy' } }); api.cofnij.mockResolvedValue({ ok: true })
    fireEvent.click(o.getByRole('button', { name: 'Cofnij dostawę' })); await waitFor(() => expect(api.cofnij).toHaveBeenCalledWith('d1', 'wpisana dwa razy'))
  })
})
