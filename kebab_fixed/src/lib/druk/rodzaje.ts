/** Rodzaje dokumentów — każdy ma osobne zapamiętane ustawienia druku na komputerze. */
export type RodzajDruku =
  | 'kartki-palet' | 'faktura' | 'wz' | 'wm' | 'cmr' | 'hdi' | 'lista-kompletacji' | 'zamowienie'
  | 'rozrachunki' | 'rozliczenie-dostawy' | 'paski-wyplat' | 'plan-masowania' | 'karta-produkcji' | 'karta-pk' | 'raport-sledzenia' | 'raport-wycofania' | 'karta-dostawy' | 'wz-pojemniki' | 'etykiety' | 'inne'

export const NAZWA_RODZAJU: Record<RodzajDruku, string> = {
  'kartki-palet': 'Kartki palet',
  faktura: 'Faktura',
  wz: 'WZ',
  wm: 'WM',
  cmr: 'CMR',
  hdi: 'HDI',
  'lista-kompletacji': 'Lista kompletacji',
  zamowienie: 'Zamówienie',
  rozrachunki: 'Rozrachunki',
  'rozliczenie-dostawy': 'Rozliczenie dostawy',
  'paski-wyplat': 'Paski wypłat',
  'plan-masowania': 'Plan masowania',
  'karta-produkcji': 'Karta produkcji',
  'karta-pk': 'Karta realizacji produkcji (HACCP)',
  'raport-sledzenia': 'Raport identyfikowalności',
  'raport-wycofania': 'Raport z wycofania',
  'karta-dostawy': 'Karta identyfikowalności dostawy',
  'wz-pojemniki': 'WZ na pojemniki',
  etykiety: 'Etykiety',
  inne: 'Inne dokumenty',
}
