import type { SledzenieWynik } from '@/lib/api'

/** Fikcyjny wynik śledzenia do testów ekranu i raportu. */
export const WYNIK: SledzenieWynik = {
  start: { typ: 'partia_wyrobu', klucz: '051126 683', opis: 'Partia wyrobu · KIRMIZI · 05.11.2026 · 160 szt' },
  czasMs: 72,
  wstecz: {
    surowiec: [{ wsad: '683', znaleziona: true, material: 'Mięso z/s', receptionNo: '12/11', receivedDate: '2026-11-04', supplier: 'Hurtownia Testowa',
      documentNo: 'WZ 5', supplierBatches: [{ no: 'P-77', slaughterDate: '2026-11-03', kg: 2000 }], rozbior: { dni: [{ date: '2026-11-04', kg: 1500 }], kgMiesa: 1500 } }],
    karty: [{ cardId: 'c1', cardNo: 'PK/3/11/26', date: '2026-11-05', recipe: 'KIRMIZI', recipeId: 'r1', status: 'zatwierdzona',
      dostawy: [{ name: 'Pieprz', unit: 'kg', dfNo: 'DF/3/11', qty: 3.1 }] }],
  },
  doPrzodu: {
    partie: [{ batchNo: '051126 683', recipe: 'KIRMIZI', producedDate: '2026-11-05', szt: 160, kg: 4605, wMrozniSzt: 0, wyslanoSzt: 160,
      hdi: [{ number: '15/11/26', client: 'Klient A', clientId: 'k1', dateIso: '2026-11-07', szt: 13, kg: 485, wariant: false, powod: null },
        { number: '19/11/26/1', client: 'Klient A', clientId: 'k1', dateIso: '2026-11-09', szt: 5, kg: 100, wariant: true, powod: 'wariant do faktury' }],
      wydania: [{ number: 'WM/17/11/26', date: '2026-11-09', szt: 120 }] }],
    klienci: [
      { clientId: 'k1', name: 'Klient A', address: 'ul. Próbna 1, 00-001 Testowo', phone: '+48 600 000 000', email: 'a@example.com', contact: 'Jan', szt: 13, kg: 485, dokumenty: ['15/11/26'], bezHdi: false },
      { clientId: 'k2', name: 'Odbiorca B', address: null, phone: null, email: null, contact: null, szt: 147, kg: 4120, dokumenty: ['WM/17/11/26'], bezHdi: true },
    ],
    bilans: { wyprodukowanoSzt: 160, wyprodukowanoKg: 4605, wyslanoSzt: 160, wMrozniSzt: 0, naHdiSzt: 13, naHdiKg: 485, roznicaSzt: 0, hdiMinusWyslaneSzt: -147, wydanoBezHdiSzt: 147 },
  },
}
