// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../../shell/context'
import { mapClientOrder } from '@/lib/api'
import { mapujZamowienie } from '../../../data/mapuj'

/** Kartki na palety — treść idzie na karton w chłodni, więc test na danych w kształcie API (syntetycznych). */
const order = mapujZamowienie(mapClientOrder({
  id: 'o1', order_no: 'POLAT/Z/4/10/26', client_id: 'c-polat', client_name: 'POLAT GMBH', status: 'confirmed',
  lines: [
    { id: 'l1', recipe_id: 'r-beyaz', recipe_name: 'BEYAZ AFIYET', product_type_name: 'KEBAB UDO', kg_per_unit: 50, qty: 30, packaging_name: 'METAL 65CM' },
    { id: 'l2', recipe_id: 'r-kirmizi', recipe_name: 'KIRMIZI', product_type_name: 'KEBAB UDO', kg_per_unit: 20, qty: 20, packaging_name: 'TULEJA 80CM' },
  ],
}), {
  clients: [], wz: [], planByLine: {},
  pallets: { o1: [
    { id: 'p1', palletNo: 1, cartonNo: '000701', status: 'created', items: [{ orderLineId: 'l1', qty: 15 }] },
    { id: 'p2', palletNo: 2, cartonNo: '000702', status: 'created', items: [{ orderLineId: 'l1', qty: 15 }, { orderLineId: 'l2', qty: 20 }] },
  ] } as never,
})
vi.mock('../../../data/store', () => ({ useOrders: () => ({ orders: [order] }) }))
// Kartoteka odbiorcy: nazwa handlowa POLAT, własna nazwa receptury BEYAZ AFIYET → „BEYAZ”.
const nazwy = vi.hoisted(() => ({
  klient: (n: string) => (n === 'POLAT GMBH' ? 'POLAT' : n),
  receptura: (_c: unknown, rid: string | undefined, fb: string) => (rid === 'r-beyaz' ? 'BEYAZ' : fb),
}))
vi.mock('@/lib/clientNames', () => ({ useClientNames: () => nazwy.klient, useClientRecipeNames: () => nazwy.receptura }))
// Rodzaje: „Nazwa na dokumentach” skraca KEBAB UDO 100% → KEBAB UDO.
const typy = vi.hoisted(() => ({ list: vi.fn(() => Promise.resolve([{ id: 't1', name: 'KEBAB UDO 100%', documentName: 'KEBAB UDO' }])) }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), productTypesApi: typy }))
import { dataMatrixDataUrl } from '@/features/labels/dataMatrix'
import { KartkiPaletDialog, zbudujKartki, naglowekWLiniach, wyrobyPalet } from './KartkiPalet'
import { rozdzielNazwe } from './nazwaKartki'

const app = { toast: vi.fn() } as unknown as AppApi
afterEach(cleanup)
beforeEach(() => { window.print = vi.fn(); localStorage.clear() })

describe('Kartki palet — treść', () => {
  it('jedna receptura → nagłówek; kilka → receptura przy pozycji; tuleja spoza 45–65 cm przy swojej pozycji; QR PAL|id|nr', () => {
    const k = zbudujKartki(order, [2, 1], n => (n === 'POLAT GMBH' ? 'POLAT' : n), (_c, rid, fb) => (rid === 'r-beyaz' ? 'BEYAZ' : fb))
    expect(k.map(x => x.palletNo)).toEqual([2, 1]) // kolejność z wyboru
    expect(k[1]).toMatchObject({ clientName: 'POLAT', recipeHeader: 'BEYAZ', mainLines: ['15 X 50KG'], totalKg: 750, cornerNo: '000701', qr: 'PAL|o1|1\r' })
    expect(k[0].recipeHeader).toBeNull()
    expect(k[0].mainLines).toEqual(expect.arrayContaining(['15 X 50KG BEYAZ', '20 X 20KG 80CM KIRMIZI']))
    expect(k[0].totalKg).toBe(1150)
  })
})

describe('Kartki palet — własna nazwa wyrobu u klienta', () => {
  it('zastępuje całą nazwę w każdym trybie, bez doklejania rodzaju', () => {
    const wlasna = (_c: unknown, rid: string | undefined, fb: string) => (rid?.endsWith('|r-beyaz') ? 'KEBAB TAVUK BIALY' : fb)
    for (const tryb of ['recipe', 'type', 'type_recipe'] as const)
      expect(zbudujKartki(order, [1], n => n, wlasna, { tryb })[0].recipeHeader).toBe('KEBAB TAVUK BIALY')
  })
  it('pełna nazwa z cennika nie psuje wyboru: receptura, rodzaj albo oba', () => {
    const wlasna = (_c: unknown, rid: string | undefined, fb: string) => (rid?.endsWith('|r-beyaz') ? 'KEBAB UDO BEYAZ' : rid === 'r-beyaz' ? 'BEYAZ' : fb)
    const na = (tryb: 'recipe' | 'type' | 'type_recipe') => zbudujKartki(order, [1], n => n, wlasna, { tryb })[0].recipeHeader
    expect([na('recipe'), na('type'), na('type_recipe')]).toEqual(['BEYAZ', 'KEBAB UDO', 'KEBAB UDO BEYAZ'])
    expect(wyrobyPalet(order, [1], wlasna)).toEqual({ rodzaje: ['KEBAB UDO'], receptury: ['BEYAZ'] })
  })
  it('podział nazwy: wg receptury, potem wg rodzaju; inna nazwa zostaje w całości', () => {
    expect(rozdzielNazwe('KEBAB TAVUK KIRMIZI SEBZELI', 'KEBAB SEBZELI', ['KIRMIZI', 'KIRMIZI SEBZELI'])).toEqual({ rodzaj: 'KEBAB TAVUK', receptura: 'KIRMIZI SEBZELI' })
    expect(rozdzielNazwe('KEBAB UDO RED', 'KEBAB UDO', ['CZERWONA'])).toEqual({ rodzaj: 'KEBAB UDO', receptura: 'RED' })
    expect(rozdzielNazwe('KEBAB UDO', 'KEBAB UDO', ['KIRMIZI'])).toEqual({ rodzaj: '', receptura: 'KEBAB UDO' })
    expect(rozdzielNazwe('', 'KEBAB UDO', ['BEYAZ', 'BEYAZ AFIYET'])).toEqual({ rodzaj: 'KEBAB UDO', receptura: 'BEYAZ' })
  })
})

describe('Kartki palet — nazwa i treść wybierane przy druku', () => {
  const k = (opcje: Parameters<typeof zbudujKartki>[4]) => zbudujKartki(order, [1, 2], nazwy.klient, nazwy.receptura, { rodzajNa: n => (n === 'KEBAB UDO 100%' ? 'KEBAB UDO' : n), ...opcje })
  it('domyślnie jak dotąd: nazwa z kartoteki i receptura', () => {
    expect(k({})[0]).toMatchObject({ clientName: 'POLAT', recipeHeader: 'BEYAZ', mainLines: ['15 X 50KG'] })
  })
  it('własna nazwa klienta na kartce; pusta = z kartoteki', () => {
    expect(k({ nazwa: '  POLAT WIEDEŃ ' })[0].clientName).toBe('POLAT WIEDEŃ')
    expect(k({ nazwa: '   ' })[0].clientName).toBe('POLAT')
  })
  it('„Rodzaj” — nazwa rodzaju z dokumentów; „Rodzaj i receptura” — oba, bez powtórzeń', () => {
    const rodzaj = k({ tryb: 'type' })
    expect(rodzaj[0]).toMatchObject({ recipeHeader: 'KEBAB UDO', mainLines: ['15 X 50KG'] })
    // Dwie receptury tego samego rodzaju → jeden nagłówek, pozycje same liczby.
    expect(rodzaj[1].recipeHeader).toBe('KEBAB UDO')
    const oba = k({ tryb: 'type_recipe' })
    expect(oba[0].recipeHeader).toBe('KEBAB UDO BEYAZ')
    expect(oba[1].mainLines).toEqual(expect.arrayContaining(['15 X 50KG KEBAB UDO BEYAZ', '20 X 20KG 80CM KEBAB UDO KIRMIZI']))
  })
})

describe('Kartki palet — napis rodzaju i receptury zmieniany przy druku', () => {
  const rodzajNa = (n: string) => (n === 'KEBAB UDO 100%' ? 'KEBAB UDO' : n)
  const k = (opcje: Parameters<typeof zbudujKartki>[4]) => zbudujKartki(order, [1, 2], nazwy.klient, nazwy.receptura, { rodzajNa, ...opcje })
  it('napis zamiast nazwy z kartoteki — w nagłówku i przy pozycjach; pusty = z kartoteki', () => {
    const z = { rodzaj: { 'KEBAB UDO': 'DÖNER' }, receptura: { BEYAZ: 'WEISS', KIRMIZI: '  ' } }
    expect(k({ tryb: 'recipe', zamiany: z })[0].recipeHeader).toBe('WEISS')
    expect(k({ tryb: 'type', zamiany: z })[0].recipeHeader).toBe('DÖNER')
    const oba = k({ tryb: 'type_recipe', zamiany: z })
    expect(oba[0].recipeHeader).toBe('DÖNER WEISS')
    expect(oba[1].mainLines).toEqual(expect.arrayContaining(['15 X 50KG DÖNER WEISS', '20 X 20KG 80CM DÖNER KIRMIZI']))
  })
  it('długa nazwa jednego wyrobu: rodzaj w jednej linii, receptura pod spodem; krótka i mieszana paleta — bez zmian', () => {
    const dluga = k({ tryb: 'type_recipe', zamiany: { rodzaj: {}, receptura: { BEYAZ: 'BEYAZ AFIYET EXTRA' } } })
    expect(dluga[0].headerLines).toEqual(['KEBAB UDO', 'BEYAZ AFIYET EXTRA'])
    expect(dluga[1].headerLines).toBeUndefined() // dwie receptury na palecie — nagłówka nie ma
    expect(k({ tryb: 'type_recipe' })[0].headerLines).toBeUndefined() // „KEBAB UDO BEYAZ” = 15 znaków, mieści się
    expect(k({ tryb: 'recipe', zamiany: { rodzaj: {}, receptura: { BEYAZ: 'BEYAZ AFIYET EXTRA' } } })[0].headerLines).toBeUndefined()
    // Powtórzenie zwinięte („KEBAB YAPRAK” + „YAPRAK”) zostaje jedną linią.
    expect(naglowekWLiniach('KEBAB YAPRAK DÖNER', [{ rodzaj: 'KEBAB YAPRAK DÖNER', receptura: 'YAPRAK' }], 'type_recipe')).toBeUndefined()
  })
})

describe('Kartki palet — okno', () => {
  const mount = (p: Partial<React.ComponentProps<typeof KartkiPaletDialog>> = {}) =>
    render(<AppCtx.Provider value={app}><KartkiPaletDialog orderId="o1" onClose={vi.fn()} {...p} /></AppCtx.Provider>)

  it('w PRÓBIE: druk próbny — napis PRÓBA, bez QR, bez wpisu do rejestru (sprawdzenie zasobnika)', async () => {
    mount({ proba: true })
    expect(screen.getByText(/drukuje się z napisem PRÓBA i bez kodu QR/)).toBeTruthy()
    expect(screen.getAllByText('QR wyłączony w próbie')).toHaveLength(2)
    const btn = screen.getByRole('button', { name: /Drukuj próbnie 4 kartki/ }) as HTMLButtonElement
    await waitFor(() => expect(btn.disabled).toBe(false))
    let strony = -1, kody = -1, proby = -1
    window.print = vi.fn(() => {
      const arkusz = document.querySelector('.print-sheet.kartki-print') as HTMLElement
      strony = arkusz.querySelectorAll('.kp-page').length
      kody = arkusz.querySelectorAll('img[alt="QR"]').length
      proby = arkusz.querySelectorAll('.kp-proba').length
    })
    fireEvent.click(btn)
    await waitFor(() => expect(window.print).toHaveBeenCalled())
    expect([strony, kody, proby]).toEqual([4, 0, 4])
    await waitFor(() => expect(JSON.parse(localStorage.getItem('druk.rejestr.kolejka') || '[]')[0]?.palletIds ?? []).toEqual([]))
  })

  it('nazwa i „Pokaż” zmieniają podgląd od razu i zapamiętują się dla klienta', async () => {
    const { unmount } = render(<AppCtx.Provider value={app}><KartkiPaletDialog orderId="o1" proba onClose={vi.fn()} /></AppCtx.Provider>)
    const nazwa = screen.getByLabelText('Nazwa klienta na kartce') as HTMLInputElement
    expect(nazwa.placeholder).toBe('POLAT')
    fireEvent.change(nazwa, { target: { value: 'POLAT WIEN' } })
    await waitFor(() => expect(within(screen.getByTestId('kartka-1')).getByText('POLAT WIEN')).toBeTruthy())
    fireEvent.click(within(screen.getByRole('group', { name: 'Co pokazać na kartce' })).getByRole('button', { name: 'Rodzaj i receptura' }))
    await waitFor(() => expect(within(screen.getByTestId('kartka-1')).getByText('KEBAB UDO BEYAZ')).toBeTruthy())
    unmount()
    // Ponowne otwarcie dla tego klienta — ostatni wybór zostaje.
    render(<AppCtx.Provider value={app}><KartkiPaletDialog orderId="o1" proba onClose={vi.fn()} /></AppCtx.Provider>)
    expect((screen.getByLabelText('Nazwa klienta na kartce') as HTMLInputElement).value).toBe('POLAT WIEN')
    fireEvent.click(screen.getByRole('button', { name: 'Przywróć domyślne' }))
    await waitFor(() => expect(within(screen.getByTestId('kartka-1')).getByText('BEYAZ')).toBeTruthy())
  })

  it('napis receptury na kartce: pole na każdą recepturę z wybranych palet, podgląd od razu, pamiętany dla klienta', async () => {
    const { unmount } = render(<AppCtx.Provider value={app}><KartkiPaletDialog orderId="o1" proba onClose={vi.fn()} /></AppCtx.Provider>)
    const grupa = screen.getByRole('group', { name: 'Rodzaj i receptura na kartce' })
    expect(within(grupa).getByText(/tylko wydruk/)).toBeTruthy()
    expect(within(grupa).queryByLabelText(/zamiast rodzaj/)).toBeNull() // tryb „Receptura” — pól rodzaju nie ma
    const pole = within(grupa).getByLabelText('Napis na kartce zamiast receptura BEYAZ') as HTMLInputElement
    expect(pole.placeholder).toBe('BEYAZ')
    fireEvent.change(pole, { target: { value: 'WEISS' } })
    await waitFor(() => expect(within(screen.getByTestId('kartka-1')).getByText('WEISS')).toBeTruthy())
    fireEvent.click(within(screen.getByRole('group', { name: 'Co pokazać na kartce' })).getByRole('button', { name: 'Rodzaj i receptura' }))
    fireEvent.change(screen.getByLabelText('Napis na kartce zamiast rodzaj KEBAB UDO'), { target: { value: 'DÖNER' } })
    await waitFor(() => expect(within(screen.getByTestId('kartka-1')).getByText('DÖNER WEISS')).toBeTruthy())
    unmount()
    render(<AppCtx.Provider value={app}><KartkiPaletDialog orderId="o1" proba onClose={vi.fn()} /></AppCtx.Provider>)
    expect((screen.getByLabelText('Napis na kartce zamiast receptura BEYAZ') as HTMLInputElement).value).toBe('WEISS')
  })

  it('wybór palet: wskazane z zakładki Palety, przełączanie, liczba kartek = palety × 2', async () => {
    mount({ proba: true, palletNos: [2] })
    expect(screen.queryByTestId('kartka-1')).toBeNull()
    expect(within(screen.getByTestId('kartka-2')).getByText('20 X 20KG 80CM KIRMIZI')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Paleta 1'))
    expect(screen.getByTestId('kartka-1')).toBeTruthy()
    expect(screen.getByText(/2 palet × 2 kopie = 4 kartek/)).toBeTruthy()
  })

  it('poza próbą: po wygenerowaniu QR i dopasowaniu pisma — druk dwóch kopii każdej palety', async () => {
    mount({ proba: false })
    const btn = screen.getByRole('button', { name: /Drukuj 4 kartki/ }) as HTMLButtonElement
    // jsdom nie liczy układu — dopasowanie kończy się na dolnym stopniu, ale się kończy.
    await waitFor(() => expect(btn.disabled).toBe(false))
    // Arkusz istnieje tylko na czas druku (po nim drukuj() go sprząta) — oglądamy go w chwili druku.
    let strony = -1, kody: string[] = []
    window.print = vi.fn(() => {
      const arkusz = document.querySelector('.print-sheet.kartki-print') as HTMLElement
      strony = arkusz.querySelectorAll('.kp-page').length
      kody = Array.from(arkusz.querySelectorAll('img[alt="QR"]')).map(i => i.getAttribute('src') ?? '')
    })
    fireEvent.click(btn)
    await waitFor(() => expect(window.print).toHaveBeenCalled())
    expect(strony).toBe(4)
    // DataMatrix z adresem kartki (z Enterem na końcu) — po dwie kopie każdej palety.
    expect(kody).toHaveLength(4)
    expect(new Set(kody)).toEqual(new Set([dataMatrixDataUrl('PAL|o1|1\r'), dataMatrixDataUrl('PAL|o1|2\r')]))
    // Rejestr wydruków (serwer w teście nieosiągalny → kolejka offline) zna drukowane palety.
    await waitFor(() => expect(JSON.parse(localStorage.getItem('druk.rejestr.kolejka') || '[]')[0])
      .toMatchObject({ rodzaj: 'kartki-palet', orderId: 'o1', palletIds: ['p1', 'p2'] }))
  })
})

describe('Kartki palet — wspólny karton', () => {
  const cz = (palletId: string, orderId: string, clientId: string, clientName: string, palletNo: number, qty: number) => ({ palletId, orderId, orderNo: `${clientName}/1`, clientId, clientName, palletNo, cartonNo: '000701', status: 'created', vehicleId: null, qty, kg: qty * 50,
    lines: [{ qty, kgPerUnit: 50, recipeId: 'r-beyaz', recipeName: 'BEYAZ AFIYET', productTypeId: '', productTypeName: 'KEBAB UDO', packagingName: 'METAL 65CM' }] })
  it('jedna kartka: każdy klient ze swoimi sztukami, waga razem, kod najstarszej części — z obu zamówień ten sam', () => {
    const czesci = [cz('px', 'o9', 'c-beta', 'BETA', 4, 5), cz('p1', 'o1', 'c-polat', 'POLAT GMBH', 1, 15)]
    const o = { ...order, pallets: order.pallets.map(p => (p.no === 1 ? { ...p, wspolny: czesci } : p)) }
    const k = zbudujKartki(o, [1], nazwy.klient, nazwy.receptura)[0]
    expect(k).toMatchObject({ cornerNo: '000701', qr: 'PAL|o9|4\r', totalKg: 1000, orderNo: 'BETA/1 + POLAT GMBH/1',
      czesci: [{ klient: 'BETA', linie: ['5 X 50KG BEYAZ'], kg: 250, szt: 5 }, { klient: 'POLAT', linie: ['15 X 50KG BEYAZ'], kg: 750, szt: 15 }] })
  })
})
