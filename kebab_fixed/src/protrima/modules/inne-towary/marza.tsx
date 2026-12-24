import { doPolaCeny } from '../kontrahenci/Cennik'

/** Cena zakupu w walucie sprzedaży; bez kursu nie zgadujemy. */
export const zakupW = (zakupPln: number | null | undefined, waluta: string, kursEur?: number | null) =>
  zakupPln == null ? null : waluta === 'PLN' ? zakupPln : kursEur && kursEur > 0 ? zakupPln / kursEur : null
export const ponizejZakupu = (cena: number | null | undefined, zakup: number | null | undefined) =>
  cena != null && zakup != null && cena < zakup - 1e-9

/** Pod ceną innego towaru: ile zarabiamy albo że sprzedajemy ze stratą. Nic, gdy nie ma z czym porównać. */
export function Marza({ cena, zakup, waluta }: { cena: number | null | undefined; zakup: number | null | undefined; waluta: string }) {
  if (cena == null || zakup == null || !Number.isFinite(cena)) return null
  const z = `${doPolaCeny(Math.round(zakup * 100) / 100)} ${waluta === 'EUR' ? '€' : 'zł'}`
  if (ponizejZakupu(cena, zakup)) return <span className="tag crit">poniżej zakupu ({z})</span>
  return <span className="muted">{cena > zakup ? `marża ${Math.round(((cena - zakup) / cena) * 100)} %, zakup ${z}` : `po cenie zakupu (${z})`}</span>
}
