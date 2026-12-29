// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { BezEtykiety, NajpierwLaczony, SlupekEkran } from './SlupekPanel'

afterEach(cleanup)
const wolne = [{ lotNo: '900', kg: 50 }, { lotNo: '901', kg: 296 }]
/** Wózek 6 kg i dziewięć pojemników: mięso = brutto − 24 kg. */
function ekran(mieso: number, o: any = {}) {
  const onDrukuj = vi.fn(), onDodruk = vi.fn()
  render(<SlupekEkran scale={{ gross: mieso + 24, stable: true, connected: true, available: true, tare: () => {} }} cartTares={[6, 7]}
    wolne={wolne} reszty={[]} wRozbiorze={['901']} partiaStart="901" busy={false} zjedz={false} slupki={[]}
    onDrukuj={onDrukuj} onDodruk={onDodruk} onZamknij={() => {}} {...o} />)
  if (!o.bezWozka) fireEvent.click(screen.getByRole('button', { name: /wózek 6,0/ }))
  return { onDrukuj, onDodruk }
}
const guzik = (n: RegExp) => screen.getByRole('button', { name: n }) as HTMLButtonElement
const skladWydruku = (f: any) => f.mock.calls[0][0].sklad.lots

describe('SlupekEkran: słupek bez wybierania pracownika', () => {
  it('równo 200 kg: jedno dotknięcie drukuje skład, wózek i pojemniki', () => {
    const { onDrukuj } = ekran(200); fireEvent.click(guzik(/Drukuj etykietę 200,0 kg/))
    expect(onDrukuj.mock.calls[0][0]).toMatchObject({ partia: '901', containers: 9, tareKg: 6, sklad: { kg: 200, lots: [{ lotNo: '901', kg: 200 }] } })
  })
  it('mówi, ile dołożyć albo zdjąć, i nie drukuje', () => {
    ekran(156.5); expect(guzik(/Dołóż 43,5 kg/).disabled).toBe(true); cleanup()
    ekran(199.9); expect(guzik(/Dołóż 0,1 kg/).disabled).toBe(true); cleanup()
    ekran(203); expect(guzik(/Zdejmij 3,0 kg/).disabled).toBe(true)
  })
  it('zaczyna od dziewięciu pojemników, najwyżej dziesięć', () => {
    ekran(200); expect(guzik(/Drukuj etykietę 200,0 kg/).disabled).toBe(false)
    fireEvent.click(guzik(/Więcej pojemników/))
    expect(guzik(/Dołóż 2,0 kg/).disabled).toBe(true); expect(guzik(/Więcej pojemników/).disabled).toBe(true)
  })
  it('bez wybranego wózka nie zgaduje tary', () => {
    ekran(200, { bezWozka: true }); expect(guzik(/^Wybierz wózek/).disabled).toBe(true)
  })
  it('partię podpowiada sam, gdy żadna nie jest zaznaczona', () => {
    const { onDrukuj } = ekran(200, { partiaStart: '' }); fireEvent.click(guzik(/Drukuj etykietę/))
    expect(onDrukuj.mock.calls[0][0].partia).toBe('901')
  })
  it('reszta starej partii wchodzi w całości i nie da się jej zmienić', () => {
    const { onDrukuj } = ekran(200, { reszty: [wolne[0]] })
    expect(screen.queryByRole('button', { name: /z partii 900/ })).toBeNull()
    fireEvent.click(guzik(/Drukuj etykietę/))
    expect(skladWydruku(onDrukuj)).toEqual([{ lotNo: '900', kg: 50 }, { lotNo: '901', kg: 150 }])
  })
  it('stara partia ma jeszcze ćwiartkę: słupek czysty, nie da się jej dołożyć', () => {
    const { onDrukuj } = ekran(200, { wRozbiorze: ['900', '901'], cwiartka: { '900': 300, '901': 4000 } })
    expect(screen.queryByRole('button', { name: /z partii 900/ })).toBeNull()
    expect(screen.getByTestId('odlozone').textContent).toContain('Partia 900 stoi osobno: 50,0 kg')
    expect(screen.getByTestId('odlozone').textContent).toMatch(/jeszcze 300 kg ćwiartki/)
    fireEvent.click(guzik(/Drukuj etykietę/))
    expect(skladWydruku(onDrukuj)).toEqual([{ lotNo: '901', kg: 200 }])
  })
  it('po czystym słupku ze starej partii sam przechodzi na nową', () => {
    const w = [{ lotNo: '900', kg: 79.5 }, { lotNo: '901', kg: 296 }]
    const { onDrukuj } = ekran(200, { wolne: w, reszty: [w[0]], partiaStart: '900' }); fireEvent.click(guzik(/Drukuj etykietę/))
    expect(skladWydruku(onDrukuj)).toEqual([{ lotNo: '900', kg: 79.5 }, { lotNo: '901', kg: 120.5 }])
  })
  it('więcej na wadze, niż zważono pracownikom: nie drukuje', () => {
    ekran(200, { wolne: [{ lotNo: '901', kg: 182 }] })
    expect(screen.getByRole('alert').textContent).toContain('o 18,0 kg więcej'); expect(guzik(/Za mało zważonego/).disabled).toBe(true)
  })
  it('po wydruku czeka na zjazd z wagi', () => {
    ekran(200, { zjedz: true }); expect(guzik(/zjedź z wagi/).disabled).toBe(true)
  })
  it('niepełny słupek tylko na koniec zmiany i tylko z całym mięsem', () => {
    const o = { wolne: [{ lotNo: '901', kg: 146 }] }
    ekran(146, o); expect(guzik(/Dołóż 54,0 kg/).disabled).toBe(true); cleanup()
    const { onDrukuj } = ekran(146, { ...o, koniec: true }); fireEvent.click(guzik(/Drukuj etykietę 146,0 kg/))
    expect(skladWydruku(onDrukuj)).toEqual([{ lotNo: '901', kg: 146 }])
  })
  it('dodruk etykiety z dzisiejszej listy', () => {
    const p = { id: 'p', palletNo: 'PAL/1', kgNet: 200, lots: [{ lotNo: '901', kg: 200 }] }
    const { onDodruk } = ekran(0, { slupki: [p] }); fireEvent.click(guzik(/Dzisiejsze słupki/)); fireEvent.click(guzik(/Drukuj ponownie/))
    expect(onDodruk).toHaveBeenCalledWith(p)
  })
})

describe('BezEtykiety', () => {
  it('przy dwóch partiach mówi, ile ćwiartki jeszcze jest', () => {
    render(<BezEtykiety wolne={wolne} cwiartka={{ '900': 300 }} />)
    expect(screen.getByTestId('bez-etykiety').textContent).toContain('odłóż osobno, jeszcze 300 kg ćwiartki'); cleanup()
    render(<BezEtykiety wolne={[wolne[0]]} cwiartka={{ '900': 300 }} />)
    expect(screen.getByTestId('bez-etykiety').textContent).not.toContain('ćwiartki')
  })
})

describe('NajpierwLaczony', () => {
  it('stara partia sama daje pełny słupek: bez słowa o łączeniu', () => {
    const r = [{ lotNo: '900', kg: 240 }]
    render(<NajpierwLaczony partia="901" wolne={[...r, wolne[1]]} reszty={r} onZwaz={() => {}} onBrakReszty={() => {}} />)
    const t = screen.getByRole('alert').textContent
    expect(t).toContain('Najpierw słupek ze starej partii'); expect(t).not.toContain('łączony')
  })
  it('mówi, ile świeżego mięsa dołożyć, i prowadzi do ważenia', () => {
    const onZwaz = vi.fn()
    render(<NajpierwLaczony partia="901" wolne={wolne} reszty={[wolne[0]]} onZwaz={onZwaz} onBrakReszty={() => {}} />)
    const t = screen.getByRole('alert').textContent
    expect(t).toContain('Partia 900reszta, całość50,0 kg'); expect(t).toContain('Partia 901świeże mięso150,0 kg')
    fireEvent.click(guzik(/Zważ słupek łączony/)); expect(onZwaz).toHaveBeenCalled()
  })
})
