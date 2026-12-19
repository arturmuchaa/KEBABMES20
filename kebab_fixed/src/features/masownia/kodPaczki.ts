/**
 * Kod paczki przypraw na etykiecie z ważalni (19.12.2026): `PRZ<numer>`.
 * Numer paczki jest ciągły i jednorazowy (licznik `spice_pack_seq`), więc
 * sam wystarcza do jej znalezienia w masowni.
 */
export const kodPaczki = (cartNo: number): string => `PRZ${cartNo}`

export function czytajKodPaczki(s: string): number | null {
  const m = /^PRZ(\d{1,9})$/i.exec((s ?? '').trim())
  return m ? Number(m[1]) : null
}
