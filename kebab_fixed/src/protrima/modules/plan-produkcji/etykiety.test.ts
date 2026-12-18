import { describe, expect, it } from 'vitest'
import { etykietaSztukiZpl, numerKebaba } from './etykiety'

describe('numer kebaba', () => {
  it('ddmmrr i partia', () => {
    expect(numerKebaba('2026-11-27', 'PP7')).toBe('271126 PP7')
    expect(numerKebaba('2026-11-27', '355/356')).toBe('271126 355/356')
  })
})

describe('etykieta sztuki 100 × 150', () => {
  const zpl = etykietaSztukiZpl({
    id: 'abc', qrCode: 'U|6ecfaf91b52e45cb8816', qrSeq: 3, razem: 20, planLineId: 'l1', linePosition: 1, batchNo: '724',
    recipeName: 'KIRMIZI', productTypeName: 'KEBAB 40', packagingName: 'METAL 65', clientName: 'YALCIN',
    weightKg: 40, producedDate: '2026-11-27', status: 'planned', labelPrintedAt: null,
  })
  it('ma kod sztuki (DataMatrix w miejscu dawnego QR 29 mm), polskie znaki i rozmiar rolki', () => {
    expect(zpl).toContain('^FO454,422^BXN,11,200,20,20^FDU6ecfaf91b52e45cb8816^FS')
    expect(zpl).not.toContain('^BQ')
    expect(zpl).toContain('^CI28')
    expect(zpl).toContain('^PW799')
    expect(zpl).toContain('^LL1199')
  })
  it('ma numer kebaba, wagę i numer sztuki', () => {
    expect(zpl).toContain('271126 724')
    expect(zpl).toContain('40 kg')
    expect(zpl).toContain('3/20')
    expect(zpl).toContain('YALCIN')
    expect(zpl).toContain('27.11.2026')
  })
  it('dane nie rozbijają komend ZPL', () => {
    const z = etykietaSztukiZpl({
      id: 'x', qrCode: 'U|x', qrSeq: 1, razem: 1, planLineId: 'l', linePosition: 1, batchNo: '7^24',
      recipeName: 'A~B', productTypeName: '', packagingName: '', clientName: '', weightKg: 40,
      producedDate: '2026-11-27', status: 'planned', labelPrintedAt: null,
    })
    expect(z).not.toContain('7^24')
    expect(z).not.toContain('A~B')
  })
})
