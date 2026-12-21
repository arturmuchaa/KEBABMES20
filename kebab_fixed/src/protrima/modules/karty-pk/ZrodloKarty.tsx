/** Skąd karta ma kg mięsa: z faktów hali (skany) czy szacunek z receptury (spec 2026-12-21-bilans-dnia). */
const kg = (n: number) => `${String(Math.round(n * 10) / 10).replace('.', ',')} kg`

export function ZrodloKarty({ zrodlo, czescBezSkanu, ubytekProdukcjiKg }: {
  zrodlo?: 'fakty' | 'receptura'; czescBezSkanu?: boolean; ubytekProdukcjiKg?: number
}) {
  if (!zrodlo) return null
  return (
    <span className="kp-zrodlo">
      {zrodlo === 'receptura'
        ? <i>szacunek z receptury{czescBezSkanu ? ' · część sztuk bez skanu partii' : ''}</i>
        : <span>z faktów hali (skany)</span>}
      {(ubytekProdukcjiKg ?? 0) > 0 && <span> · Ubytek produkcji: {kg(ubytekProdukcjiKg!)}</span>}
    </span>
  )
}

/** Przypis pod tabelą mięsa — mówi, skąd są partie i kg. */
export function opisMiesa(zrodlo?: 'fakty' | 'receptura'): string {
  return zrodlo === 'fakty'
    ? 'Mięso z partii przyprawionego zeskanowanych na hali (partie surowca z rozbioru), kg ze skanów.'
    : 'Mięso odtworzone z numeru partii wyrobu (wsad = partia surowca), kg wyliczone z receptury.'
}
