// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Nav } from './Chrome'
import { AppCtx } from './context'

vi.mock('../data/store', () => ({ useOrders: () => ({ error: null, loading: false, stamp: null, refresh: vi.fn() }) }))
vi.mock('../zaklad/firma', () => ({ useFirma: () => null }))
afterEach(cleanup)

const onOpen = vi.fn()
const nav = (p: Partial<React.ComponentProps<typeof Nav>> = {}) => (
  <AppCtx.Provider value={{ appRef: { current: null }, scale: 1 } as never}>
    <Nav current="pulpit" onOpen={onOpen} badges={{}} collapsed={false} onToggle={vi.fn()} {...p} />
  </AppCtx.Provider>
)
const przycisk = (name: RegExp | string) => screen.queryByRole('button', { name })

describe('nawigacja boczna: działy', () => {
  it('klik w dział rozwija go bez otwierania ekranu; naraz rozwinięty jest jeden', () => {
    onOpen.mockClear(); render(nav())
    expect(przycisk('Wyrób gotowy')).toBeNull()
    fireEvent.click(przycisk('Magazyn')!)
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.click(przycisk('Wyrób gotowy')!)
    expect(onOpen).toHaveBeenCalledWith('magazyn-wg')
    fireEvent.click(przycisk('Klienci')!)
    expect(przycisk('Wyrób gotowy')).toBeNull()
    expect(przycisk('Rozrachunki')).not.toBeNull()
  })
  it('przejście do ekranu z innego miejsca rozwija jego dział i zaznacza pozycję', () => {
    const { rerender } = render(nav())
    rerender(nav({ current: 'sledzenie' }))
    expect(przycisk('Śledzenie partii')!.getAttribute('aria-current')).toBe('page')
  })
  it('dział z jednym ekranem otwiera go od razu i pokazuje licznik', () => {
    onOpen.mockClear(); render(nav({ badges: { zamowienia: { n: 4, level: 'crit' } } }))
    fireEvent.click(przycisk(/^Zamówienia/)!)
    expect(onOpen).toHaveBeenCalledWith('zamowienia')
    expect(within(przycisk(/^Zamówienia/)!).getByText('4')).toBeTruthy()
  })
  it('zwinięty pasek: dział pokazuje listę obok, wybór otwiera ekran', () => {
    onOpen.mockClear(); render(nav({ collapsed: true }))
    fireEvent.click(przycisk('Planowanie')!)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Plan produkcji' }))
    expect(onOpen).toHaveBeenCalledWith('plan-produkcji')
    expect(screen.queryByRole('menu')).toBeNull()
  })
})
