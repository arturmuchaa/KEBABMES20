import type { SprawaWycofania } from '@/lib/api'

/** Fikcyjna sprawa wycofania do testów. */
export const SPRAWA: SprawaWycofania = {
  id: 's1', number: 'W/1/26', kind: 'wycofanie', status: 'otwarta', startTyp: 'partia_wyrobu', startKlucz: '271126 743',
  productName: 'KEBAB UDO KIRMIZI', packaging: 'METAL 65CM', tps: '2027-11-26', reasonKind: null, reasonText: '', initiator: null, scope: null,
  responsible: null, phone24h: null, plwNotifiedAt: null, plwNotes: '', plantBlockedSzt: 0, plantUtilizedSzt: 0,
  causeAnalysis: '', preventiveActions: '', assessment: '', closeNote: null, startedAt: '2026-11-29T10:00:00Z', closedAt: null, createdBy: 'am',
  snapshot: { doPrzodu: { partie: [{ batchNo: '271126 743' }] } },
  odbiorcy: [
    { id: 'o1', clientId: 'k1', name: 'Klient Testowy', address: 'ul. Próbna 1', phone: '+48 600 000 000', email: null, contact: 'Jan', shippedSzt: 20, shippedKg: 400,
      documents: ['52/11/26'], bezHdi: false, notifiedAt: null, notifiedHow: null, confirmedAt: null, confirmedBy: null, reportedSzt: null,
      returnedSzt: 0, utilizedSzt: 0, unrecoverableSzt: 0, notes: '', poTerminie: false, komunikat: 'PILNE WYCOFANIE PRODUKTU SPOŻYWCZEGO\nSprawa W/1/26' },
    { id: 'o2', clientId: null, name: 'Odbiorca Bez Kontaktu', address: null, phone: null, email: null, contact: null, shippedSzt: 7, shippedKg: 140,
      documents: ['WM/2/11/26'], bezHdi: true, notifiedAt: '2026-11-27T08:00:00Z', notifiedHow: 'telefon', confirmedAt: null, confirmedBy: null, reportedSzt: null,
      returnedSzt: 0, utilizedSzt: 0, unrecoverableSzt: 0, notes: '', poTerminie: true, komunikat: 'PILNE…' },
  ],
  bilans: { wyprodukowano: 30, wyslano: 27, wZakladzieStan: 3, uOdbiorcowZwrocono: 0, uOdbiorcowZutylizowano: 0, nieodzyskiwalne: 0,
    wZakladzieZablokowano: 0, wZakladzieZutylizowano: 0, nierozliczone: 30 },
  zdarzenia: [{ at: '2026-11-29T10:00:00Z', by: 'am', text: 'Założono sprawę W/1/26 (wycofanie z rynku)' }],
  czasMin: 35, wTerminie: true,
}
