import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

/**
 * Android bierze ikonę „maskable” dwa razy: na pulpit (83 dp) i na swój ekran startowy (192 dp),
 * za każdym razem najmniejszą nie mniejszą od potrzebnej. Ekran startowy ma dostać puste tło,
 * żeby przed animacją nie wyskakiwało duże logo, a pulpit zawsze prawdziwą ikonę (właściciel 28.12.2026).
 */
const m = JSON.parse(readFileSync('public/manifest-protrima.json', 'utf8'))
const wybierz = (px: number) => {
  const i = m.icons.filter((x: any) => x.purpose === 'maskable').map((x: any) => ({ src: x.src as string, px: parseInt(x.sizes) })).sort((a: any, b: any) => a.px - b.px)
  return (i.find((x: any) => x.px >= px) ?? i[i.length - 1]).src
}
it.each([2, 2.625, 2.75, 3, 3.5, 4])('gęstość ekranu %s: ikona na pulpicie, puste tło na starcie', g => {
  expect(wybierz(Math.round(83 * g))).toContain('ikona_pelna')
  expect(wybierz(Math.round(192 * g))).toContain('start_tlo')
})
it('tło startu jest takie samo w systemie, na stronie i w animacji', () => {
  expect(m.background_color).toBe('#EBEEF2')
  expect(readFileSync('telefon.html', 'utf8')).toContain('background: #EBEEF2')
  expect(readFileSync('src/protrima/telefon/telefon.css', 'utf8')).toMatch(/\.t-start \{[^}]*background: #EBEEF2/)
})
