// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'

/**
 * Android bierze ikonę „maskable” dwa razy: na pulpit (83 dp, webapk_adaptive_icon_size) i na swój
 * ekran startowy (128 dp, webapp_splash_image_size_ideal), za każdym razem najmniejszą nie mniejszą
 * od potrzebnej. Ekran startowy ma dostać puste tło, żeby przed animacją nie wyskakiwało duże logo,
 * a pulpit zawsze prawdziwą ikonę (właściciel 28.12.2026). Jeden zestaw nie wystarcza na wszystkie
 * gęstości (83 × 4 > 128 × 2), dlatego strona wybiera manifest wg gęstości ekranu.
 */
const html = readFileSync('telefon.html', 'utf8')
const skrypt = /<script>(.*?)<\/script>/s.exec(html)![1]
const zwykla = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio')
afterEach(() => { document.head.innerHTML = ''; if (zwykla) Object.defineProperty(window, 'devicePixelRatio', zwykla) })
const manifest = (gestosc: number) => {
  document.head.innerHTML = /<link rel="manifest"[^>]*>/.exec(html)![0]
  Object.defineProperty(window, 'devicePixelRatio', { value: gestosc, configurable: true })
  new Function(skrypt)()
  return JSON.parse(readFileSync('public' + document.querySelector('link')!.getAttribute('href'), 'utf8'))
}
const wybierz = (m: any, px: number) => {
  const i = m.icons.filter((x: any) => x.purpose === 'maskable').map((x: any) => ({ src: x.src as string, px: parseInt(x.sizes) })).sort((a: any, b: any) => a.px - b.px)
  return (i.find((x: any) => x.px >= px) ?? i[i.length - 1]).src
}
it.each([1.5, 1.75, 1.875, 2, 2.25, 2.5, 2.625, 2.75, 2.8125, 3, 3.0625, 3.1875, 3.5, 4])('gęstość ekranu %s: ikona na pulpicie, puste tło na starcie', g => {
  const m = manifest(g)
  expect(wybierz(m, Math.round(83 * g))).toContain('ikona_pelna')
  expect(wybierz(m, Math.round(128 * g))).toContain('start_tlo')
  for (const i of m.icons) expect(existsSync('public' + i.src)).toBe(true)
})
it('zestawy różnią się tylko ikonami, a tło startu jest wszędzie takie samo', () => {
  const bez = (g: number) => ({ ...manifest(g), icons: null })
  expect(bez(2)).toEqual(bez(3)); expect(bez(4)).toEqual(bez(3))
  expect(bez(3)).toMatchObject({ background_color: '#EBEEF2', id: '/telefon.html' })
  expect(html).toContain('background: #EBEEF2')
  expect(readFileSync('src/protrima/telefon/telefon.css', 'utf8')).toMatch(/\.t-start \{[^}]*background: #EBEEF2/)
})
