// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import React from 'react'
import { ZrodloKarty, opisMiesa } from './ZrodloKarty'

afterEach(cleanup)

describe('ZrodloKarty — skąd karta wzięła kg mięsa', () => {
  it('karta z receptury pokazuje „szacunek z receptury”', () => {
    const { container } = render(<ZrodloKarty zrodlo="receptura" czescBezSkanu={false} ubytekProdukcjiKg={0} />)
    expect(container.textContent).toContain('szacunek z receptury')
    expect(container.textContent).not.toContain('część sztuk bez skanu partii')
  })
  it('karta mieszana pokazuje też „część sztuk bez skanu partii”', () => {
    const { container } = render(<ZrodloKarty zrodlo="receptura" czescBezSkanu ubytekProdukcjiKg={0} />)
    expect(container.textContent).toContain('szacunek z receptury')
    expect(container.textContent).toContain('część sztuk bez skanu partii')
  })
  it('karta z faktów nie ma dopisku i pokazuje „Ubytek produkcji: 2,5 kg”', () => {
    const { container } = render(<ZrodloKarty zrodlo="fakty" czescBezSkanu={false} ubytekProdukcjiKg={2.5} />)
    expect(container.textContent).not.toContain('szacunek')
    expect(container.textContent).toContain('Ubytek produkcji: 2,5 kg')
  })
  it('stara karta bez pola zrodlo — nic nie pokazuje', () => {
    const { container } = render(<ZrodloKarty />)
    expect(container.textContent).toBe('')
  })
})

describe('opisMiesa — przypis pod tabelą mięsa', () => {
  it('karta z faktów: partie z rozbioru, kg ze skanów', () => {
    expect(opisMiesa('fakty')).toBe('Mięso z partii przyprawionego zeskanowanych na hali (partie surowca z rozbioru), kg ze skanów.')
  })
  it('karta z receptury lub stara: jak dotąd', () => {
    expect(opisMiesa('receptura')).toBe('Mięso odtworzone z numeru partii wyrobu (wsad = partia surowca), kg wyliczone z receptury.')
    expect(opisMiesa(undefined)).toBe(opisMiesa('receptura'))
  })
})
