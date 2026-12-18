import { describe, expect, it } from 'vitest'
import { SAMPLE_UNIT_QR } from './unitQr'
import { kodNaEtykiete, rozmiarDataMatrix } from './dataMatrix'
import { PRZYKLAD } from '@/protrima/modules/etykiety/model'
import { czyKompletnyKodSztuki } from '@/features/scan/skanKodu'

const PRAWDZIWA = 'U|6ecfaf91b52e45cb8816'

describe('próbki kodu w podglądach', () => {
  it('próbka A4 ma ten sam rozmiar DataMatrix co prawdziwa sztuka i nie jest sztuką', () => {
    expect(rozmiarDataMatrix(kodNaEtykiete(SAMPLE_UNIT_QR))).toBe(rozmiarDataMatrix(kodNaEtykiete(PRAWDZIWA)))
    expect(czyKompletnyKodSztuki(SAMPLE_UNIT_QR)).toBe(false)
  })
  it('przykład projektora ma ten sam rozmiar DataMatrix co prawdziwa sztuka', () => {
    expect(rozmiarDataMatrix(kodNaEtykiete(PRZYKLAD.qrCode))).toBe(rozmiarDataMatrix(kodNaEtykiete(PRAWDZIWA)))
  })
})
