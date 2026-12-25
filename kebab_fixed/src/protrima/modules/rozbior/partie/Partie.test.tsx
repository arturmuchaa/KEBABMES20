// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import React from 'react'
import type { PartiaSurowca } from '@/lib/api'

const deb = vi.hoisted(() => ({ partie: vi.fn() }))
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object), deboningApi: deb }))
vi.mock('@/hooks/useNaZywo', () => ({ useNaZywo: () => {} }))
import { filtruj, posortuj, scalenia, suma } from './model'
import { Partie } from './Partie'
import { PasekPartii, useFiltrPartii } from './PasekPartii'

const dni = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const C = (partia: string, prz: string, x: Partial<PartiaSurowca> = {}): PartiaSurowca => ({ id: partia, partia, przyjecieId: prz, przyjecie: prz, data: dni(2), dostawca: 'FERMA WZÓR', surowiec: 'Ćwiartka z kurczaka', usluga: false,
  doRozbioru: true, wTrakcie: false, przyszloKg: 1000, rozebranoKg: 1000, miesoKg: 650, grzbietyKg: 190, kosciKg: 150, miesoPct: 65, grzbietyPct: 19, kosciPct: 15, zostaloDoRozbioruKg: 0, magazynKg: 0, ...x })
const F = (partia: string, prz: string, x: Partial<PartiaSurowca> = {}) => C(partia, prz, { surowiec: 'Filet z kurczaka', doRozbioru: false, przyszloKg: 300, rozebranoKg: null, miesoKg: null, grzbietyKg: null, kosciKg: null, miesoPct: null, grzbietyPct: null, kosciPct: null, zostaloDoRozbioruKg: null, magazynKg: 80, ...x })
const L = [C('911', '5/12'), C('912', '5/12', { miesoPct: 67, miesoKg: 670 }), F('910', '4/12', { dostawca: 'DROB TESTOWY' }), C('800', '1/9', { data: dni(80), miesoPct: 60, miesoKg: 600 })]
const nr = (l: PartiaSurowca[]) => l.map(p => p.partia)
afterEach(cleanup)

describe('Partie surowca — logika', () => {
  it('zakres, magazyn i szukanie w całości mimo okresu', () => {
    const f = (zakres: '30' | 'magazyn' | '90', szukaj = '') => nr(filtruj(L, { zakres, szukaj }, dni(0)))
    expect([f('30'), f('90').length, f('magazyn'), f('30', '1/9'), f('30', 'drob')]).toEqual([['911', '912', '910'], 4, ['910'], ['800'], ['910']])
  })
  it('sortowanie: przyjęcie odwraca dostawy, nie partie; puste procenty zawsze na końcu', () => {
    expect(nr(posortuj(L, { k: 'przyjecie', dir: 1 }))).toEqual(['800', '910', '911', '912'])
    expect(nr(posortuj(L, { k: 'miesoPct', dir: -1 }))).toEqual(['912', '911', '800', '910']); expect(nr(posortuj(L, { k: 'miesoPct', dir: 1 }))).toEqual(['800', '911', '912', '910'])
    expect(nr(posortuj(L, { k: 'surowiec', dir: 1 }))).toEqual(['911', '912', '800', '910'])
    expect(scalenia(L)).toEqual([2, 0, 1, 1])
  })
  it('suma: niezważone kości nie zaniżają procentu', () => {
    const s = suma([C('1', 'a'), C('2', 'a', { kosciKg: null, kosciPct: null })]); expect([s.przyszloKg, s.miesoPct, s.kosciPct]).toEqual([2000, 65, 15]); expect(suma([F('3', 'b')]).rozebrane).toBe(false)
  })
})

describe('Partie surowca — ekran', () => {
  const onPartia = vi.fn()
  function Ekran() { const st = useFiltrPartii(); return <><PasekPartii st={st} onDrukuj={() => {}} /><Partie active st={st} setCtx={() => {}} druk={0} onPartia={onPartia} /></> }
  const rzedy = () => within(screen.getByRole('table')).getAllByRole('row').map(r => (r.textContent ?? '').replace(/[\u00a0\u202f]/g, ' '))
  it('ćwiartka przed rozbiorem i w trakcie mówi to słowami', async () => {
    const bez = { miesoKg: null, miesoPct: null, grzbietyKg: null, grzbietyPct: null, kosciKg: null, kosciPct: null, rozebranoKg: 0 }
    deb.partie.mockResolvedValue([C('1', 'a', { ...bez, zostaloDoRozbioruKg: 1000 }), C('2', 'b', { ...bez, zostaloDoRozbioruKg: 0 }), C('3', 'c', { wTrakcie: true, zostaloDoRozbioruKg: 400 })])
    render(<Ekran />); await screen.findByText('jeszcze nie rozbierano'); expect(screen.getByText('brak ważeń z rozbioru')).toBeTruthy(); expect(screen.getByText('w rozbiorze').closest('tr')!.textContent).toContain('400')
  })
  it('dwie partie pod jednym przyjęciem, filet bez uzysku, suma, filtr i sortowanie po surowcu', async () => {
    deb.partie.mockResolvedValue(L); render(<Ekran />)
    const p = await screen.findByRole('button', { name: 'Partia 911' })
    expect(screen.getAllByText('5/12')).toHaveLength(1); expect(screen.getByText('5/12').closest('td')!.rowSpan).toBe(2)
    expect(rzedy()[3]).toContain('910Filet z kurczaka300'); expect(rzedy()[3]).toMatch(/80$/); expect(rzedy()[4]).toContain('Razem, partii 32 300')
    fireEvent.click(p); expect(onPartia).toHaveBeenCalledWith('911')
    fireEvent.click(screen.getByRole('button', { name: 'Surowiec' })); expect(rzedy()[1]).toContain('Ćwiartka z kurczaka, partii 2')
    fireEvent.click(screen.getByRole('button', { name: /^Filet z kurczaka/ })); expect(screen.queryByRole('button', { name: 'Partia 911' })).toBeNull()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '800' } }); expect(screen.getByRole('button', { name: 'Partia 800' })).toBeTruthy()
  })
})
