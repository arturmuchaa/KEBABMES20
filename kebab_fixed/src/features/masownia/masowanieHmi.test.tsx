// @vitest-environment jsdom
/**
 * Stelaż okablowania panelu masowania — sprawdza POŁĄCZENIA, nie logikę.
 * Zaślepiamy wyłącznie moduły sięgające na zewnątrz (API, sesja).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'

const stan = vi.hoisted(() => ({
  zlecenia: [] as any[],
  pojemniki: [] as any[],
  wsady: [] as any[],
  mieso: { pallets: [] as any[], lots: [] as any[], taken: {} as Record<string, number> },
  receptury: [] as any[],
  dzisiaj: [] as any[],
}))

vi.mock('@/lib/api', () => ({
  masowniaApi: {
    meat: vi.fn(async () => stan.mieso),
    carts: vi.fn(async () => stan.pojemniki),
    charges: vi.fn(async () => stan.wsady),
    chargesToday: vi.fn(async () => stan.dzisiaj),
    createCart: vi.fn(async () => ({})),
    weighIngredient: vi.fn(async () => ({})),
    cancelCart: vi.fn(async () => ({})),
    load: vi.fn(async () => ({ id: 'ch-new' })),
    start: vi.fn(async () => ({})),
    startAll: vi.fn(async () => ({ started: 3, machines: [1, 2, 3] })),
    finish: vi.fn(async () => ({})),
  },
  mixingOrdersApi: {
    list: vi.fn(async () => { throw new Error('panel ma czytac PLAN DNIA, nie wszystkie zlecenia') }),
    dayPlan: vi.fn(async () => ({ items: stan.zlecenia, rev: 'r1', planDate: '2026-09-17' })),
  },
  recipesApi: { list: vi.fn(async () => stan.receptury) },
}))

const zebra = vi.hoisted(() => ({
  sendZpl: vi.fn(async () => {}),
  getDevices: vi.fn(async () => ({ default: { name: 'ZD421', uid: '1' }, list: [] })),
}))
vi.mock('@/lib/zebra', () => ({
  getDevices: zebra.getDevices,
  sendZpl: zebra.sendZpl,
}))

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', fullName: 'Mehmet' } }),
}))

import { MasowanieHmiPage } from '@/pages/tablet/MasowanieHmiPage'

beforeEach(() => {
  stan.zlecenia = [{
    id: 'o1', orderNo: 'MAS/17/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
    meatKg: 1000, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [],
  }]
  stan.pojemniki = [{
    id: 'c1', cart_no: 2, order_id: 'o1', order_no: 'MAS/17/09/26',
    kg_target: 200, ingredients: [], status: 'prepared',
  }]
  stan.wsady = [{
    id: 'ch1', machine_id: 3, order_id: 'o1', order_no: 'MAS/17/09/26',
    recipe_name: 'KIRMIZI', kg_meat: 600, water_l: 108, batch_no: '511',
    started_at: new Date().toISOString(), status: 'mixing', meat: [],
  }]
  stan.mieso = { pallets: [], lots: [], taken: {} }
  stan.dzisiaj = []
  stan.receptury = [{
    id: 'r1', name: 'KIRMIZI',
    ingredients: [
      { ingredientName: 'Przyprawa', qtyPer100kg: 6, unit: 'kg' },
      { ingredientName: 'Woda', qtyPer100kg: 18, unit: 'L' },
    ],
  }]
})

afterEach(() => cleanup())

describe('MasowanieHmiPage', () => {
  it('pokazuje trzy masownice z wielkościami wsadu', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText('Masownica 1')).toBeInTheDocument())
    expect(screen.getByText('Masownica 3')).toBeInTheDocument()
    expect(screen.getAllByText('wsad 200 kg')).toHaveLength(2)
    expect(screen.getByText('wsad 600 kg')).toBeInTheDocument()
  })

  it('NIE pokazuje cichego zapasu ponad nominał', async () => {
    // Wypisane „max 660" zrobiłoby z zapasu normę — hala widzi 200 i 600.
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText('Masownica 3')).toBeInTheDocument())
    expect(screen.queryByText(/660/)).not.toBeInTheDocument()
    expect(screen.queryByText(/260/)).not.toBeInTheDocument()
  })

  it('pokazuje zlecenie z kolejki dnia', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getAllByText('KIRMIZI').length).toBeGreaterThan(0))
  })

  it('pokazuje stojącą paczkę przypraw z numerem i workami', async () => {
    stan.pojemniki[0].bags = 3
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/nr 2 · 3 worki/i)).toBeInTheDocument())
  })

  it('masownica z wsadem odlicza czas do końca masowania', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/do końca masowania/i)).toBeInTheDocument())
  })

  it('wsad po 50 minutach woła o odbiór', async () => {
    stan.wsady[0].started_at = new Date(Date.now() - 51 * 60_000).toISOString()
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getAllByText(/Gotowe — odbierz/i).length).toBeGreaterThan(0))
  })

  it('pusta masownia mówi, co teraz robić', async () => {
    stan.wsady = []
    stan.pojemniki = []
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Przygotuj przyprawy/i)).toBeInTheDocument())
    expect(screen.getByText(/Załaduj masownicę/i)).toBeInTheDocument()
  })

  it('zlecenie na filet krzyczy o tym już w kolejce dnia', async () => {
    // Właściciel wrzucił filet do planu na dziś i pyta, czy operator to widzi.
    // Kolejka to PIERWSZY ekran, na którym da się to powiedzieć — przyprawy
    // waży się do zlecenia, zanim ktokolwiek dotknie mięsa.
    stan.zlecenia = [{
      id: 'o1', orderNo: 'MAS/18/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
      meatKg: 507, kgDone: 0, daySeq: 1, status: 'confirmed',
      meatLots: [{ meatLotNo: '569', meatLotId: 'ms-569', kgPlanned: 507 }],
    }]
    stan.mieso = {
      pallets: [],
      lots: [{ meatStockId: 'ms-569', lotNo: '569', materialName: 'Filet z kurczaka',
               materialTypeId: 'mat-filet-kurczak', kgFree: 0, expiryDate: '2026-10-05',
               reservedByOrder: { o1: 507 } }],
      taken: {},
    }
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getAllByText('KIRMIZI').length).toBeGreaterThan(0))
    expect(screen.getByText('FILET Z KURCZAKA')).toBeInTheDocument()
  })

  it('„Mięso na magazynie” to stan partii, a nie suma wszystkich zważonych palet', async () => {
    stan.mieso = {
      pallets: [1, 2, 3].map(i => ({ id: `p${i}`, palletNo: `PAL/${i}`, kgNet: 200, expiryDate: '2027-01-05', lots: [{ lotNo: '902', kg: 200 }] })),
      lots: [{ meatStockId: 'ms-902', lotNo: '902', materialName: 'Mięso z/s', materialTypeId: 'mat-mieso-zs', kgFree: 50, kgStock: 450, expiryDate: '2027-01-05' }],
      taken: {},
    }
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByTestId('pasek-dnia')).toHaveTextContent('450 kg'))
  })

  it('zlecenie na zwykłe z/s nie dostaje plakietki', async () => {
    stan.zlecenia = [{
      id: 'o1', orderNo: 'MAS/18/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
      meatKg: 200, kgDone: 0, daySeq: 1, status: 'confirmed',
      meatLots: [{ meatLotNo: '563', meatLotId: 'ms-563', kgPlanned: 200 }],
    }]
    stan.mieso = {
      pallets: [],
      lots: [{ meatStockId: 'ms-563', lotNo: '563', materialName: 'Mięso z/s',
               materialTypeId: 'mat-mieso-zs', kgFree: 800, expiryDate: '2026-10-01' }],
      taken: {},
    }
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getAllByText('KIRMIZI').length).toBeGreaterThan(0))
    expect(screen.queryByText(/MIĘSO Z\/S/)).toBeNull()
  })

  it('pracująca masownica mówi, ile mięsa z niej wyjdzie', async () => {
    // 600 kg mięsa + 6 % przypraw + 18 % wody = 744 kg na wyjściu.
    stan.wsady[0].recipe_id = 'r1'
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/do końca masowania/i)).toBeInTheDocument())
    expect(screen.getByText(/744/)).toBeInTheDocument()
  })

  it('wsad z dwóch partii jest podpisany jako mieszany, bez zmyślonego numeru', async () => {
    stan.wsady[0].recipe_id = 'r1'
    stan.wsady[0].batch_no = ''
    stan.wsady[0].meat = [
      { pallet_id: 'p1', lot_no: '511', meat_stock_id: 'ms-511', kg: 300 },
      { pallet_id: 'p2', lot_no: '513', meat_stock_id: 'ms-513', kg: 300 },
    ]
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/do końca masowania/i)).toBeInTheDocument())
    expect(screen.getByText(/partia mieszana/i)).toBeInTheDocument()
    expect(screen.getByText(/511 \+ 513/)).toBeInTheDocument()
    expect(screen.queryByText(/PP\d/)).toBeNull()
  })

  it('przytrzymanie nagłówka otwiera menu serwisowe', async () => {
    // Masownia to osobny komputer od kiosku rozbioru: serwisant podpinający
    // wagę stoi przy nim ZALOGOWANY, więc wejście z ekranu logowania nie
    // wystarczy (uwaga właściciela 17.09.2026).
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText('Masownica 1')).toBeInTheDocument())
    vi.useFakeTimers()
    try {
      fireEvent.pointerDown(screen.getByText('Masowanie'))
      await act(async () => { vi.advanceTimersByTime(3200) })
      expect(screen.getByText('Menu serwisowe')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})

/** Woda wpisana z przepływomierza (waga i dozownik w testach są odłączone). */
const wpiszWode = (litry: string) => {
  for (const z of litry) fireEvent.click(screen.getByRole('button', { name: z }))
}

/**
 * Realna kolejność przy masownicy (właściciel 19.12.2026): woda → przyprawy
 * (wymieszać) → mięso. Paczka przypraw jest wskazywana PRZED wodą, bo to ona
 * mówi, na ile kilogramów jest wsad — z tego wynika dawka wody i mięso.
 */
const doMiesaZPaczka = async (maszyna: string, zlecenie: RegExp, paczka: RegExp, litry: string) => {
  fireEvent.click(screen.getByRole('button', { name: /Załaduj masownicę/i }))
  fireEvent.click(screen.getByRole('button', { name: maszyna }))
  fireEvent.click(screen.getByRole('button', { name: zlecenie }))
  fireEvent.click(screen.getByRole('button', { name: /Dalej — przyprawy/ }))
  await waitFor(() => expect(screen.getByText(/Przyprawy do tego wsadu/i)).toBeInTheDocument())
  fireEvent.click(screen.getByRole('button', { name: paczka }))
  await waitFor(() => expect(screen.getAllByText(/Zadaj dawkę/i).length).toBeGreaterThan(0))
  wpiszWode(litry)
  fireEvent.click(screen.getByRole('button', { name: /Dalej — mięso/ }))
  await waitFor(() => expect(screen.getByText('Mięso do wsadu')).toBeInTheDocument())
}

describe('ścieżka załadunku — od maszyny do bramki partii', () => {
  it('operator wskazuje maszynę i zlecenie, a potem widzi tylko partie biura', async () => {
    stan.wsady = []
    stan.pojemniki = []
    stan.zlecenia = [
      { id: 'o1', orderNo: 'MAS/17/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
        meatKg: 200, kgDone: 0, daySeq: 1, status: 'confirmed',
        meatLots: [{ meatLotNo: '511', meatLotId: 'ms-511', kgPlanned: 200 }] },
    ]
    stan.mieso = {
      pallets: [
        { id: 'p1', palletNo: 'PAL/17/09/26/1', kgNet: 200, expiryDate: '2026-10-01',
          lots: [{ lotNo: '511', kg: 200 }] },
        { id: 'p2', palletNo: 'PAL/17/09/26/2', kgNet: 200, expiryDate: '2026-10-01',
          lots: [{ lotNo: '513', kg: 200 }] },
      ],
      lots: [
        { meatStockId: 'ms-511', lotNo: '511', materialName: 'Mięso z/s', kgFree: 200, expiryDate: '2026-10-01' },
        { meatStockId: 'ms-513', lotNo: '513', materialName: 'Mięso z/s', kgFree: 200, expiryDate: '2026-10-01' },
      ],
      taken: {},
    }

    stan.pojemniki = [{ id: 'c7', cart_no: 7, order_id: 'o1', order_no: 'MAS/17/09/26', recipe_name: 'KIRMIZI', kg_target: 200, bags: 1, ingredients: [], status: 'prepared' }]

    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Załaduj masownicę/i)).toBeInTheDocument())
    await doMiesaZPaczka('Masownica 1', /Wsad MAS\/17\/09\/26/, /nr 7/, '36')
    expect(screen.getByRole('button', { name: /PAL\/17\/09\/26\/1/ })).toBeEnabled()
    expect(screen.getByRole('button', { name: /PAL\/17\/09\/26\/2/ })).toBeDisabled()
    expect(screen.getByText(/Biuro wskazało partię: 511/)).toBeInTheDocument()
  })

  it('bez partii u biura cały magazyn jest do wzięcia', async () => {
    stan.wsady = []
    stan.pojemniki = []
    stan.zlecenia = [
      { id: 'o1', orderNo: 'MAS/17/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
        meatKg: 200, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [] },
    ]
    stan.mieso = {
      pallets: [
        { id: 'p1', palletNo: 'PAL/17/09/26/1', kgNet: 200, expiryDate: '2026-10-01',
          lots: [{ lotNo: '511', kg: 200 }] },
        { id: 'p2', palletNo: 'PAL/17/09/26/2', kgNet: 200, expiryDate: '2026-10-01',
          lots: [{ lotNo: '513', kg: 200 }] },
      ],
      lots: [
        { meatStockId: 'ms-511', lotNo: '511', materialName: 'Mięso z/s', kgFree: 200, expiryDate: '2026-10-01' },
        { meatStockId: 'ms-513', lotNo: '513', materialName: 'Mięso z/s', kgFree: 200, expiryDate: '2026-10-01' },
      ],
      taken: {},
    }

    stan.pojemniki = [{ id: 'c7', cart_no: 7, order_id: 'o1', order_no: 'MAS/17/09/26', recipe_name: 'KIRMIZI', kg_target: 200, bags: 1, ingredients: [], status: 'prepared' }]

    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Załaduj masownicę/i)).toBeInTheDocument())
    await doMiesaZPaczka('Masownica 1', /Wsad MAS\/17\/09\/26/, /nr 7/, '36')
    expect(screen.getByRole('button', { name: /PAL\/17\/09\/26\/1/ })).toBeEnabled()
    expect(screen.getByRole('button', { name: /PAL\/17\/09\/26\/2/ })).toBeEnabled()
  })
})

describe('plan dnia i dolny pasek', () => {
  it('kolejka bierze PLAN DNIA, nie wszystkie zlecenia masowania', async () => {
    // `list()` w zaslepce rzuca — gdyby panel go uzyl, ekran pokazalby blad.
    // Hala ma widziec dzisiejszy plan, a nie historie masowan z calego miesiaca.
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getAllByText('KIRMIZI').length).toBeGreaterThan(0))
    expect(screen.queryByText(/Brak łączności/)).not.toBeInTheDocument()
  })

  it('dolny pasek pokazuje liczby dnia', async () => {
    stan.zlecenia = [
      { id: 'o1', orderNo: 'MAS/17/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
        meatKg: 1000, kgDone: 250, daySeq: 1, status: 'in_progress', meatLots: [] },
    ]
    stan.wsady = [{
      id: 'ch1', machine_id: 3, order_id: 'o1', order_no: 'MAS/17/09/26',
      recipe_name: 'KIRMIZI', kg_meat: 600, water_l: 108, batch_no: '511',
      started_at: new Date().toISOString(), status: 'mixing', meat: [],
    }]
    stan.pojemniki = [{ id: 'c1', cart_no: 2, order_id: 'o1', order_no: 'MAS/17/09/26',
                        kg_target: 200, ingredients: [], status: 'prepared' }]

    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText('Zaplanowane')).toBeInTheDocument())
    expect(screen.getByText(/Wymieszane/)).toBeInTheDocument()
    expect(screen.getByText('W maszynach')).toBeInTheDocument()
    expect(screen.getByText('Przyprawy gotowe')).toBeInTheDocument()
    expect(screen.getByText('Postęp')).toBeInTheDocument()

    const pasek = screen.getByTestId('pasek-dnia')
    expect(pasek).toHaveTextContent('1000 kg')   // zaplanowane
    expect(pasek).toHaveTextContent('250 kg')    // wymieszane
    expect(pasek).toHaveTextContent('25%')       // postep
    expect(pasek).toHaveTextContent('600 kg')    // w maszynach
    expect(pasek).toHaveTextContent('200 kg')    // przyprawy gotowe
  })

  it('pusty dzien nie dzieli przez zero', async () => {
    stan.zlecenia = []
    stan.wsady = []
    stan.pojemniki = []
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByTestId('pasek-dnia')).toBeInTheDocument())
    expect(screen.getByTestId('pasek-dnia')).toHaveTextContent('0%')
  })
})

describe('nic nie powstaje bez zważenia', () => {
  it('wejście i wyjście z ważenia NIE zakłada pojemnika', async () => {
    // Hala: „wszedłem i wyszedłem i pojawiło się, że przyprawy przygotowane,
    // a tak nie było". Pojemnik ma powstać dopiero po zatwierdzeniu całości.
    const { masowniaApi } = await import('@/lib/api')
    stan.wsady = []; stan.pojemniki = []
    stan.zlecenia = [{ id: 'o1', orderNo: 'MAS/17/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
                       meatKg: 1000, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [] }]

    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Przygotuj przyprawy/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Inne zlecenie lub wielkość/i }))
    await waitFor(() => expect(screen.getByText(/Na które zlecenie/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /MAS\/17\/09\/26/ }))
    await waitFor(() => expect(screen.getByText(/Typowe wsady|Przyprawy ważysz/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /^200 kg/ }))
    await waitFor(() => expect(screen.getByText(/Przyprawy do worków/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Wróć/ }))

    expect(masowniaApi.createCart).not.toHaveBeenCalled()
  })

  it('bez gotowej paczki: najpierw woda, potem przyprawy przy maszynie, na końcu mięso', async () => {
    stan.wsady = []; stan.pojemniki = []
    stan.zlecenia = [{ id: 'o1', orderNo: 'MAS/17/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
                       meatKg: 200, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [] }]
    stan.mieso = {
      pallets: [{ id: 'p1', palletNo: 'PAL/1', kgNet: 200, expiryDate: '2026-10-01',
                  lots: [{ lotNo: '511', kg: 200 }] }],
      lots: [{ meatStockId: 'ms-511', lotNo: '511', materialName: 'Mięso z/s',
               materialTypeId: 'mat-mieso-zs', kgFree: 200, expiryDate: '2026-10-01' }],
      taken: {},
    }

    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Załaduj masownicę/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Załaduj masownicę/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Masownica 1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Wsad MAS/17/09/26' }))
    fireEvent.click(screen.getByRole('button', { name: /Dalej — przyprawy/ }))
    await waitFor(() => expect(screen.getByText(/Przyprawy do tego wsadu/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Odważ teraz przy maszynie/i }))

    // Najpierw woda na 200 kg (18 L/100 kg), dopiero potem waga przypraw.
    await waitFor(() => expect(screen.getAllByText(/Zadaj dawkę/i).length).toBeGreaterThan(0))
    expect(screen.getByText('36')).toBeInTheDocument()
    expect(screen.queryByText(/Przyprawy do masownicy/i)).not.toBeInTheDocument()
    wpiszWode('36')
    fireEvent.click(screen.getByRole('button', { name: /Dalej — przyprawy/ }))

    await waitFor(() => expect(screen.getByText(/Przyprawy do masownicy/i)).toBeInTheDocument())
    expect(screen.queryByText('Mięso do wsadu')).not.toBeInTheDocument()
  })
})

/**
 * Wsad niestandardowy przy PRZYGOTOWANIU PRZYPRAW (właściciel, 18.09.2026:
 * „nie mogę przygotować przypraw dla fileta 507 kg, mamy tylko 200 i 600").
 *
 * Standardy zostają, bo na nich stoi codzienna robota, ale reszta zlecenia
 * dostaje własny kafelek — inaczej niestandardowej ilości nie da się odważyć
 * w ogóle, a operator nie ma jak dopiąć zlecenia.
 */
describe('wielkość wsadu przy przygotowaniu przypraw', () => {
  const przygotujPrzyprawy = async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Przygotuj przyprawy/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Inne zlecenie lub wielkość/i }))
    // Zlecenie wskazuje się w środku toru, nie na ekranie głównym.
    await waitFor(() => expect(screen.getByText(/Na które zlecenie/i)).toBeInTheDocument())
    fireEvent.click(screen.getAllByRole('button', { name: /MAS\// })[0])
  }

  beforeEach(() => {
    stan.wsady = []
    stan.pojemniki = []
    stan.mieso = { pallets: [], lots: [], taken: {} }
  })

  it('507 kg fileta dostaje własny kafelek obok standardów', async () => {
    stan.zlecenia = [{ id: 'o1', orderNo: 'MAS/18/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
                       meatKg: 507, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [] }]
    await przygotujPrzyprawy()
    await waitFor(() => expect(screen.getByRole('button', { name: /^600 kg/ })).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /^200 kg/ })).toBeInTheDocument()
    const reszta = screen.getByRole('button', { name: /^507 kg/ })
    expect(reszta).toBeEnabled()
    expect(reszta).toHaveTextContent(/masownica 3/i)
  })

  it('kafelek reszty prowadzi do ważenia dokładnie na tyle kilogramów', async () => {
    stan.zlecenia = [{ id: 'o1', orderNo: 'MAS/18/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
                       meatKg: 440, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [] }]
    await przygotujPrzyprawy()
    await waitFor(() => expect(screen.getByRole('button', { name: /^440 kg/ })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /^440 kg/ }))
    await waitFor(() => expect(screen.getByText(/Przyprawy do worków/i)).toBeInTheDocument())
  })

  it('zlecenie ponad jeden wsad nie dostaje kafelka reszty', async () => {
    // 2400 kg to nie jest jeden wsad — żadna masownica tego nie weźmie.
    stan.zlecenia = [{ id: 'o1', orderNo: 'MAS/18/09/26/2', recipeId: 'r1', recipeName: 'BEYAZ',
                       meatKg: 2400, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [] }]
    await przygotujPrzyprawy()
    await waitFor(() => expect(screen.getByRole('button', { name: /^600 kg/ })).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /^2400 kg/ })).toBeNull()
    expect(screen.queryByText(/Reszta zlecenia/i)).toBeNull()
  })

  it('reszta równa standardowi nie dubluje kafelka', async () => {
    stan.zlecenia = [{ id: 'o1', orderNo: 'MAS/18/09/26/3', recipeId: 'r1', recipeName: 'KIRMIZI',
                       meatKg: 600, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [] }]
    await przygotujPrzyprawy()
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^600 kg/ })).toHaveLength(1))
  })
})

/**
 * Jedno wejście w proces (właściciel, 18.09.2026: „z lewej strony przez
 * zlecenie mogę wejść do procesu" — i to się myliło z kafelkami).
 *
 * Kolejka dnia jest TABLICĄ, nie przyciskiem: mówi, co i na ile zrobione.
 * Robotę zaczyna się wyłącznie kafelkami, a zlecenie wybiera się w środku.
 */
describe('jedno wejście w proces', () => {
  beforeEach(() => {
    stan.wsady = []
    stan.pojemniki = []
    stan.mieso = { pallets: [], lots: [], taken: {} }
    stan.zlecenia = [
      { id: 'o1', orderNo: 'MAS/18/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
        meatKg: 1000, kgDone: 250, daySeq: 1, status: 'confirmed', meatLots: [] },
      { id: 'o2', orderNo: 'MAS/18/09/26/2', recipeId: 'r1', recipeName: 'BEYAZ',
        meatKg: 600, kgDone: 600, daySeq: 2, status: 'confirmed', meatLots: [] },
    ]
  })

  it('kliknięcie zlecenia w kolejce NIE wchodzi w przyprawy', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getAllByText('KIRMIZI').length).toBeGreaterThan(0))
    const wiersz = screen.getAllByText('KIRMIZI')[0]
    fireEvent.click(wiersz)
    expect(screen.queryByText(/Przyprawy do pojemnika/i)).toBeNull()
    expect(screen.queryByText(/Wielkość wsadu|Odważ teraz/i)).toBeNull()
  })

  // Właściciel 19.12.2026: start jednym dotknięciem — kafel mówi WPROST, co
  // i na ile kg zważy (następne w kolejce), a inne zlecenie jest obok.
  it('kafel przypraw mówi, co zważy, i jednym dotknięciem otwiera ważenie', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/KIRMIZI — 600 kg wsadu/)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Przygotuj przyprawy/i }))
    await waitFor(() => expect(screen.getByText(/Przyprawy do worków/i)).toBeInTheDocument())
    expect(screen.getAllByText('36').length).toBeGreaterThan(0)   // 6 kg/100 kg × 600 kg
  })

  it('„Inne zlecenie lub wielkość” prowadzi do wyboru zlecenia', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByRole('button', { name: /Inne zlecenie lub wielkość/i })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Inne zlecenie lub wielkość/i }))
    await waitFor(() => expect(screen.getByRole('button', { name: /MAS\/18\/09\/26 /i })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /MAS\/18\/09\/26 /i }))
    await waitFor(() => expect(screen.getByRole('button', { name: /^600 kg/ })).toBeInTheDocument())
  })

  it('kolejka pokazuje procent ukończenia zlecenia', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText('25%')).toBeInTheDocument())
  })

  it('zrobione zlecenie jest zielone i na 100%', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText('100%')).toBeInTheDocument())
    expect(screen.getAllByText(/Gotowe/i).length).toBeGreaterThan(0)
  })
})

/**
 * Czas masowania z receptury + widoczny ruch maszyny (właściciel 18.09.2026).
 */
describe('czas masowania i animacja', () => {
  it('wsad na 30 minut kończy się po 30, nie po 50', async () => {
    stan.wsady = [{
      id: 'ch1', machine_id: 3, order_id: 'o1', order_no: 'MAS/18/09/26',
      recipe_name: 'YAPRAK', recipe_id: 'r1', kg_meat: 600, water_l: 108, batch_no: '511',
      mix_minutes: 30, status: 'mixing', meat: [],
      started_at: new Date(Date.now() - 31 * 60_000).toISOString(),
    }]
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getAllByText(/Gotowe — odbierz/i).length).toBeGreaterThan(0))
  })

  it('ten sam wsad na standardowych 50 minut jeszcze pracuje', async () => {
    stan.wsady = [{
      id: 'ch1', machine_id: 3, order_id: 'o1', order_no: 'MAS/18/09/26',
      recipe_name: 'KIRMIZI', recipe_id: 'r1', kg_meat: 600, water_l: 108, batch_no: '511',
      status: 'mixing', meat: [],
      started_at: new Date(Date.now() - 31 * 60_000).toISOString(),
    }]
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/do końca masowania/i)).toBeInTheDocument())
    expect(screen.queryByText(/Gotowe — odbierz/i)).toBeNull()
  })

  it('pracująca masownica się kręci — widać, że robota idzie', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/do końca masowania/i)).toBeInTheDocument())
    expect(document.querySelector('[data-testid="beben-masownicy"]')).toBeTruthy()
  })

  it('wolna masownica nie kręci niczym', async () => {
    stan.wsady = []
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getAllByText(/Wolna/i).length).toBeGreaterThan(0))
    expect(document.querySelector('[data-testid="beben-masownicy"]')).toBeNull()
  })
})

/**
 * Pełna ścieżka z gotowymi przyprawami (właściciel 19.12.2026 — jak na hali):
 * maszyna → zlecenie → paczka (wielkość wsadu) → woda → mięso → Załaduj.
 */
describe('załadunek z gotową paczką przypraw', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stan.wsady = []
    stan.zlecenia = [{ id: 'o1', orderNo: 'MAS/18/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
                       meatKg: 2000, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [] }]
    stan.pojemniki = [
      { id: 'c1', cart_no: 7, order_id: 'o1', order_no: 'MAS/18/09/26', recipe_name: 'KIRMIZI',
        kg_target: 200, bags: 1, ingredients: [], status: 'prepared' },
      { id: 'c2', cart_no: 8, order_id: 'o1', order_no: 'MAS/18/09/26', recipe_name: 'KIRMIZI',
        kg_target: 600, bags: 3, ingredients: [], status: 'prepared' },
      { id: 'c3', cart_no: 9, order_id: 'o-inne', order_no: 'MAS/18/09/26/2', recipe_name: 'RED',
        kg_target: 200, bags: 1, ingredients: [], status: 'prepared' },
    ]
    stan.mieso = {
      pallets: [
        { id: 'p1', palletNo: 'PAL/1', kgNet: 200, expiryDate: '2026-10-01', lots: [{ lotNo: '563', kg: 200 }] },
        { id: 'p2', palletNo: 'PAL/2', kgNet: 230, expiryDate: '2026-10-01', lots: [{ lotNo: '564', kg: 230 }] },
      ],
      lots: [
        { meatStockId: 'ms-563', lotNo: '563', materialName: 'Mięso z/s', materialTypeId: 'mat-mieso-zs', kgFree: 200, expiryDate: '2026-10-01' },
        { meatStockId: 'ms-564', lotNo: '564', materialName: 'Mięso z/s', materialTypeId: 'mat-mieso-zs', kgFree: 230, expiryDate: '2026-10-01' },
      ],
      taken: {},
    }
  })

  it('masownica 1 nie weźmie paczki na 600 kg ani paczki innego zlecenia', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Załaduj masownicę/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Załaduj masownicę/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Masownica 1' }))
    fireEvent.click(screen.getByRole('button', { name: /Wsad MAS\/18\/09\/26$/ }))
    fireEvent.click(screen.getByRole('button', { name: /Dalej — przyprawy/ }))

    await waitFor(() => expect(screen.getByText(/Przyprawy do tego wsadu/i)).toBeInTheDocument())
    expect(screen.getByRole('button', { name: /nr 7/i })).toBeEnabled()
    expect(screen.getByRole('button', { name: /nr 8/i })).toBeDisabled()
    expect(screen.getByRole('button', { name: /nr 9/i })).toBeDisabled()
    expect(screen.getByText(/masownica 1 bierze najwyżej 250 kg/i)).toBeInTheDocument()
    expect(screen.getByText(/Ta paczka jest do zlecenia MAS\/18\/09\/26\/2/)).toBeInTheDocument()
  })

  it('paczka ustala wsad: woda na 200 kg, przypomnienie o wsypaniu, mięso dokładnie na 200 kg', async () => {
    const { masowniaApi } = await import('@/lib/api')
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Załaduj masownicę/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Załaduj masownicę/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Masownica 3' }))
    fireEvent.click(screen.getByRole('button', { name: /Wsad MAS\/18\/09\/26$/ }))
    fireEvent.click(screen.getByRole('button', { name: /Dalej — przyprawy/ }))
    await waitFor(() => expect(screen.getByText(/Przyprawy do tego wsadu/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /nr 7/i }))

    await waitFor(() => expect(screen.getAllByText(/Zadaj dawkę/i).length).toBeGreaterThan(0))
    expect(screen.getByText('36')).toBeInTheDocument()
    expect(screen.getByText(/Potem wsyp przyprawy z paczki nr 7 \(1 worek\) i wymieszaj/)).toBeInTheDocument()
    wpiszWode('36')
    fireEvent.click(screen.getByRole('button', { name: /Dalej — mięso/ }))

    await waitFor(() => expect(screen.getByText('Mięso do wsadu')).toBeInTheDocument())
    // 230 kg nie pasuje do przypraw i wody na 200 kg.
    fireEvent.click(screen.getByRole('button', { name: /PAL\/2/ }))
    expect(screen.getByRole('button', { name: /^Załaduj/ })).toBeDisabled()
    expect(screen.getByText(/Przyprawy i woda są na 200 kg/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /PAL\/2/ }))
    fireEvent.click(screen.getByRole('button', { name: /PAL\/1/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Załaduj/ }))

    await waitFor(() => expect(masowniaApi.load).toHaveBeenCalled())
    expect((masowniaApi.load as any).mock.calls[0][0]).toMatchObject({
      orderId: 'o1', machineId: 3, cartId: 'c1', waterL: 36,
      meat: [{ palletId: 'p1', lotNo: '563', kg: 200 }],
    })
  })
})


/**
 * Start jest ŚWIADOMĄ decyzją operatora (właściciel 18.09.2026: „żeby się nie
 * puszczały automatycznie, tylko operator świadomie potwierdzał albo świadomie
 * czekał i puścił wszystkie równocześnie").
 */
describe('start masownicy', () => {
  beforeEach(() => {
    // Zaślepki API są wspólne dla pliku — bez czyszczenia licznik wywołań
    // z poprzedniego testu udaje, że maszyna ruszyła sama.
    vi.clearAllMocks()
    stan.wsady = []
    stan.pojemniki = []
    stan.zlecenia = [{ id: 'o1', orderNo: 'MAS/18/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
                       meatKg: 2000, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [] }]
    stan.mieso = {
      pallets: [{ id: 'p1', palletNo: 'PAL/1', kgNet: 200, expiryDate: '2026-10-01',
                  lots: [{ lotNo: '563', kg: 200 }] }],
      lots: [{ meatStockId: 'ms-563', lotNo: '563', materialName: 'Mięso z/s',
               materialTypeId: 'mat-mieso-zs', kgFree: 200, expiryDate: '2026-10-01' }],
      taken: {},
    }
    // Receptura bez przypraw — ten test sprawdza START, nie wagę.
    stan.receptury = []
  })

  /** Załadunek kończy się ZAŁADOWANĄ maszyną — start jest osobną decyzją. */
  const wsadZaladowany = (machine = 1) => ({
    id: 'ch-new', machine_id: machine, order_id: 'o1', order_no: 'MAS/18/09/26',
    recipe_name: 'KIRMIZI', kg_meat: 200, water_l: 30, batch_no: '563',
    status: 'loaded', started_at: null, meat: [],
  })

  const zaladuj = async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Załaduj masownicę/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Załaduj masownicę/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Masownica 1' }))
    fireEvent.click(screen.getByRole('button', { name: /Wsad MAS\/18\/09\/26/ }))
    fireEvent.click(screen.getByRole('button', { name: /Dalej — przyprawy/ }))
    await waitFor(() => expect(screen.getByText(/Przyprawy do tego wsadu/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Odważ teraz przy maszynie/i }))
    // Receptura bez wody i bez przypraw — oba ekrany przepuszczają dalej.
    await waitFor(() => expect(screen.getByRole('button', { name: /^Dalej$/ })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /^Dalej$/ }))
    await waitFor(() => expect(screen.getByText(/Przyprawy do masownicy/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Dalej — mięso/ }))
    await waitFor(() => expect(screen.getByText('Mięso do wsadu')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /PAL\/1/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Załaduj/ }))
  }

  it('po załadunku pyta, czy rozpocząć — nic nie rusza samo', async () => {
    const { masowniaApi } = await import('@/lib/api')
    ;(masowniaApi.load as any).mockImplementationOnce(async () => {
      stan.wsady = [wsadZaladowany()]
      return { id: 'ch-new' }
    })
    await zaladuj()
    await waitFor(() => expect(screen.getByText(/Masownica 1 załadowana/i)).toBeInTheDocument())
    expect(masowniaApi.start).not.toHaveBeenCalled()
  })

  it('„Rozpocznij teraz" puszcza tę masownicę', async () => {
    const { masowniaApi } = await import('@/lib/api')
    ;(masowniaApi.load as any).mockImplementationOnce(async () => {
      stan.wsady = [wsadZaladowany()]
      return { id: 'ch-new' }
    })
    await zaladuj()
    await waitFor(() => expect(screen.getByText(/Masownica 1 załadowana/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Rozpocznij teraz/i }))
    await waitFor(() => expect(masowniaApi.start).toHaveBeenCalledWith('ch-new'))
  })

  it('„Później" zostawia maszynę załadowaną i woła o wspólny start', async () => {
    const { masowniaApi } = await import('@/lib/api')
    ;(masowniaApi.load as any).mockImplementationOnce(async () => {
      stan.wsady = [wsadZaladowany()]
      return { id: 'ch-new' }
    })
    await zaladuj()
    await waitFor(() => expect(screen.getByText(/Masownica 1 załadowana/i)).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Później/i }))

    expect(masowniaApi.start).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByRole('button', { name: /Rozpocznij masowanie/i })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Rozpocznij masowanie/i }))
    await waitFor(() => expect(masowniaApi.startAll).toHaveBeenCalled())
  })

  it('załadowana masownica nie odlicza czasu', async () => {
    stan.wsady = [{ id: 'ch1', machine_id: 3, order_id: 'o1', order_no: 'MAS/18/09/26',
                    recipe_name: 'KIRMIZI', kg_meat: 600, water_l: 108, batch_no: '563',
                    status: 'loaded', started_at: null, meat: [] }]
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getAllByText(/Czeka na start/i).length).toBeGreaterThan(0))
    expect(screen.queryByText(/do końca masowania/i)).toBeNull()
  })

  it('trzy załadowane maszyny puszcza się jednym przyciskiem', async () => {
    const { masowniaApi } = await import('@/lib/api')
    stan.wsady = [1, 2, 3].map(m => ({
      id: `ch${m}`, machine_id: m, order_id: 'o1', order_no: 'MAS/18/09/26',
      recipe_name: 'KIRMIZI', kg_meat: 200, water_l: 30, batch_no: '563',
      status: 'loaded', started_at: null, meat: [],
    }))
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByRole('button', { name: /Rozpocznij wszystkie \(3\)/i })).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: /Rozpocznij wszystkie \(3\)/i }))
    await waitFor(() => expect(masowniaApi.startAll).toHaveBeenCalled())
  })
})


/**
 * Etykieta partii po odbiorze (właściciel 18.09.2026): „po wpisaniu, ile kg
 * zważono, ma się drukować etykieta z Zebry".
 */
describe('etykieta po odbiorze z masownicy', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stan.pojemniki = []
    stan.zlecenia = [{ id: 'o1', orderNo: 'MAS/18/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
                       meatKg: 2000, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [] }]
    stan.wsady = [{
      id: 'ch1', machine_id: 3, order_id: 'o1', order_no: 'MAS/18/09/26', recipe_id: 'r1',
      recipe_name: 'KIRMIZI', kg_meat: 600, water_l: 108, batch_no: '563', mix_minutes: 50,
      status: 'mixing', started_at: new Date(Date.now() - 55 * 60_000).toISOString(),
      meat: [
        { pallet_id: 'p1', pallet_no: 'PAL/18/09/26/3', lot_no: '563', meat_stock_id: 'ms1', kg: 200,
          material_name: 'Mięso z/s', material_type_id: 'mat-mieso-zs' },
        { pallet_id: 'p2', pallet_no: 'PAL/18/09/26/4', lot_no: '563', meat_stock_id: 'ms1', kg: 200,
          material_name: 'Mięso z/s', material_type_id: 'mat-mieso-zs' },
        { pallet_id: 'p3', pallet_no: 'PAL/18/09/26/5', lot_no: '563', meat_stock_id: 'ms1', kg: 200,
          material_name: 'Mięso z/s', material_type_id: 'mat-mieso-zs' },
      ],
    }]
  })

  const odbierz = async (kg: string) => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getAllByText(/Gotowe — odbierz/i).length).toBeGreaterThan(0))
    fireEvent.click(screen.getByRole('button', { name: /Odbierz z masownicy/i }))
    await waitFor(() => expect(screen.getByText(/ile wyszło|Odbiór/i)).toBeInTheDocument())
    for (const c of kg) fireEvent.click(screen.getByRole('button', { name: c }))
    fireEvent.click(screen.getByRole('button', { name: /Zatwierdź|Zapisz/ }))
  }

  it('etykieta po odbiorze niesie kod palety (DataMatrix) i numer palety z odpowiedzi serwera', async () => {
    const { masowniaApi } = await import('@/lib/api')
    ;(masowniaApi.finish as any).mockResolvedValueOnce({
      out_pallet_no: 41, pallet_id: '0123456789abcdef0123', pallet_qr: 'SP|0123456789abcdef0123' })
    await odbierz('745')
    await waitFor(() => expect(zebra.sendZpl).toHaveBeenCalled())
    const zpl = (zebra.sendZpl as any).mock.calls[0][1] as string
    expect(zpl).toContain('^FDSP0123456789abcdef0123^FS')
    expect(zpl).toContain('41')
  })

  it('drukuje etykietę z numerem partii i składem palet', async () => {
    await odbierz('745')
    await waitFor(() => expect(zebra.sendZpl).toHaveBeenCalled())
    const zpl = (zebra.sendZpl as any).mock.calls[0][1] as string
    expect(zpl).toContain('563')
    expect(zpl).toContain('PAL/18/09/26/3')
    expect(zpl).toContain('PAL/18/09/26/5')
    expect(zpl).toContain('745 kg')
    expect(zpl).toContain('^PW799')
  })

  it('padnięta drukarka nie cofa odbioru — etykieta czeka na ponowienie', async () => {
    const { masowniaApi } = await import('@/lib/api')
    zebra.sendZpl.mockRejectedValueOnce(new Error('drukarka offline'))
    await odbierz('745')
    await waitFor(() => expect(masowniaApi.finish).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByRole('button', { name: /Drukuj ponownie/i })).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: /Drukuj ponownie/i }))
    await waitFor(() => expect(zebra.sendZpl).toHaveBeenCalledTimes(2))
  })

  it('brak drukarki w ogóle też nie gubi odbioru', async () => {
    const { masowniaApi } = await import('@/lib/api')
    zebra.getDevices.mockResolvedValueOnce({ default: null, list: [] } as any)
    await odbierz('745')
    await waitFor(() => expect(masowniaApi.finish).toHaveBeenCalled())
    await waitFor(() => expect(screen.getAllByText(/nie wyszła|drukark/i).length).toBeGreaterThan(0))
  })
})


/**
 * Historia dnia pod kafelkiem „Wymieszane" (właściciel 18.09.2026): lista
 * dzisiejszych mieszań z podziałem na maszyny i dodrukiem etykiet.
 */
describe('dziś wymieszane — historia i dodruk', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stan.wsady = []
    stan.pojemniki = []
    stan.dzisiaj = [
      { id: 'd1', machine_id: 1, order_id: 'o1', order_no: 'MAS/18/09/26', recipe_id: 'r1',
        recipe_name: 'KIRMIZI', kg_meat: 200, kg_output: 248, batch_no: '563', mix_minutes: 50,
        status: 'done', started_at: '2026-09-18T07:10:00', finished_at: '2026-09-18T08:00:00',
        meat: [{ pallet_no: 'PAL/18/09/26/1', lot_no: '563', kg: 200,
                 material_name: 'Mięso z/s', material_type_id: 'mat-mieso-zs' }] },
      { id: 'd2', machine_id: 3, order_id: 'o1', order_no: 'MAS/18/09/26/2', recipe_id: 'r1',
        recipe_name: 'BEYAZ AFIYET', kg_meat: 600, kg_output: 744, batch_no: 'PP26', mix_minutes: 50,
        status: 'done', started_at: '2026-09-18T09:56:00', finished_at: '2026-09-18T10:47:00',
        meat: [
          { pallet_no: 'PAL/18/09/26/3', lot_no: '563', kg: 300, material_name: 'Mięso z/s', material_type_id: 'mat-mieso-zs' },
          { pallet_no: 'PAL/18/09/26/4', lot_no: '569', kg: 300, material_name: 'Filet z kurczaka', material_type_id: 'mat-filet-kurczak' },
        ] },
    ]
  })

  const otworz = async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Wymieszane/)).toBeInTheDocument())
    fireEvent.click(screen.getByText(/Wymieszane/))
    await waitFor(() => expect(screen.getByText(/Dziś wymieszane/i)).toBeInTheDocument())
  }

  it('kafelek „Wymieszane" otwiera listę z podziałem na maszyny', async () => {
    await otworz()
    // Nazwa maszyny występuje też na szynie u góry — liczy się ta w historii.
    const historia = screen.getByText(/Dziś wymieszane/i).closest('div')!.parentElement!
    expect(historia.textContent).toContain('Masownica 1')
    expect(historia.textContent).toContain('Masownica 3')
    expect(screen.getByText('563')).toBeInTheDocument()
    expect(screen.getByText('PP26')).toBeInTheDocument()
  })

  it('pokazuje skład i kilogramy każdego wsadu', async () => {
    await otworz()
    expect(screen.getByText(/PAL\/18\/09\/26\/3 · PAL\/18\/09\/26\/4/)).toBeInTheDocument()
    expect(screen.getByText('744 kg')).toBeInTheDocument()
  })

  it('dodruk niesie ten sam kod palety', async () => {
    stan.dzisiaj[1].pallet_qr = 'SP|aaaaaaaaaaaaaaaaaaaa'
    await otworz()
    fireEvent.click(screen.getAllByRole('button', { name: /Drukuj etykietę/i })[1])
    await waitFor(() => expect(zebra.sendZpl).toHaveBeenCalled())
    expect((zebra.sendZpl as any).mock.calls[0][1]).toContain('^FDSPaaaaaaaaaaaaaaaaaaaa^FS')
  })

  it('dodrukowuje etykietę tego samego wsadu', async () => {
    await otworz()
    fireEvent.click(screen.getAllByRole('button', { name: /Drukuj etykietę/i })[1])
    await waitFor(() => expect(zebra.sendZpl).toHaveBeenCalled())
    const zpl = (zebra.sendZpl as any).mock.calls[0][1] as string
    expect(zpl).toContain('PP26')
    expect(zpl).toContain('PAL/18/09/26/3')
    expect(zpl).toContain('744 kg')
    expect(zpl).toContain('FILET Z KURCZAKA')
  })

  it('pusty dzień mówi wprost, że nic nie zeszło', async () => {
    stan.dzisiaj = []
    await otworz()
    expect(screen.getByText(/nic jeszcze nie zeszło/i)).toBeInTheDocument()
  })
})

describe('lista zleceń przy załadunku', () => {
  it('zlecenie z odważonymi już przyprawami mówi „przyprawy odważone”, nie „zostało 0 kg”', async () => {
    const { LoadPicker } = await import('./components/LoadPicker')
    render(<LoadPicker
      orders={[{ id: 'o1', orderNo: 'MAS/1', recipeId: 'r1', recipeName: 'KIRMIZI', meatKg: 200, kgDone: 0,
                 daySeq: 1, status: 'confirmed', meatLots: [], zostalo: 0 } as any]}
      zajeteMaszyny={[]} machineId={1} orderId={null}
      onMachine={() => {}} onOrder={() => {}} onBack={() => {}} onNext={() => {}} />)
    expect(screen.getByText(/MAS\/1 · przyprawy odważone/)).toBeInTheDocument()
    expect(screen.queryByText(/zostało 0 kg/)).not.toBeInTheDocument()
  })
})

/** Skan paczki na ekranie startowym (właściciel 19.12.2026): jeden skan zamiast
 *  wyboru masownicy, zlecenia i paczki — od razu woda. */
describe('skan paczki na starcie masowni', () => {
  beforeEach(() => {
    stan.wsady = []
    stan.zlecenia = [{ id: 'o1', orderNo: 'MAS/18/09/26', recipeId: 'r1', recipeName: 'KIRMIZI',
                       meatKg: 2000, kgDone: 0, daySeq: 1, status: 'confirmed', meatLots: [] }]
    stan.pojemniki = [
      { id: 'c7', cart_no: 7, order_id: 'o1', order_no: 'MAS/18/09/26', recipe_name: 'KIRMIZI',
        kg_target: 200, bags: 1, ingredients: [], status: 'prepared' },
    ]
  })
  const skanujCzytnikiem = (kod: string) => {
    for (const z of kod) fireEvent.keyDown(window, { key: z })
    fireEvent.keyDown(window, { key: 'Enter' })
  }

  it('czytnik bez klikania w pole: PRZ7 → od razu woda na 200 kg z paczki nr 7', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Załaduj masownicę/i)).toBeInTheDocument())
    skanujCzytnikiem('PRZ7')
    await waitFor(() => expect(screen.getAllByText(/Zadaj dawkę/i).length).toBeGreaterThan(0))
    expect(screen.getByText('36')).toBeInTheDocument()
    expect(screen.getByText(/z paczki nr 7/)).toBeInTheDocument()
  })

  it('paczka 200 kg idzie do masownicy 200 kg, nie do 600', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Załaduj masownicę/i)).toBeInTheDocument())
    skanujCzytnikiem('PRZ7')
    await waitFor(() => expect(screen.getAllByText(/Zadaj dawkę/i).length).toBeGreaterThan(0))
    expect(screen.getByText(/Masownica 1 — wsad 200 kg/)).toBeInTheDocument()
  })

  it('nieznany kod — komunikat, nic się nie otwiera', async () => {
    render(<MasowanieHmiPage />)
    await waitFor(() => expect(screen.getByText(/Załaduj masownicę/i)).toBeInTheDocument())
    skanujCzytnikiem('PRZ99')
    await waitFor(() => expect(screen.getByText(/Nie znam paczki PRZ99/)).toBeInTheDocument())
    expect(screen.queryByText(/Zadaj dawkę/i)).not.toBeInTheDocument()
  })
})
