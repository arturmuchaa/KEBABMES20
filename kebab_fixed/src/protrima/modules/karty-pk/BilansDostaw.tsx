import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Boxes } from 'lucide-react'
import { Pusto } from '../../ui/Pusto'
import { SzkieletBloku } from '../../ui/Szkielet'
import { FlagIcon } from '../../ui/Glyphs'
import { productionCardsApi, type BilansDostawy } from '@/lib/api'
import { dataPl, fmtIle, fmtKg } from './model'

/**
 * Bilans dostaw DF: ile przyjęto, ile rozpisano na zatwierdzone karty, ile zostało.
 * Przekroczenia (rozpisano więcej, niż przyjęto) są na górze i na czerwono —
 * to lista rzeczy do wyjaśnienia zamiast blokady przy pracy.
 */
export function BilansDostaw({ onOtworz }: { onOtworz: (cardId: string) => void }) {
  const [dane, setDane] = useState<BilansDostawy[] | null>(null)
  const [blad, setBlad] = useState<string | null>(null)
  const [rodzaj, setRodzaj] = useState<'wszystko' | 'przyprawa' | 'opakowanie'>('wszystko')
  const [tylkoPrzekr, setTylkoPrzekr] = useState(false)
  const wczytaj = useCallback(() => {
    productionCardsApi.lotBalance().then(d => { setDane(d); setBlad(null) }).catch(e => setBlad(String((e as Error).message || e)))
  }, [])
  useEffect(() => { wczytaj() }, [wczytaj])
  const widoczne = useMemo(() => (dane ?? []).filter(b => (rodzaj === 'wszystko' || b.kind === rodzaj) && (!tylkoPrzekr || b.przekroczenie)), [dane, rodzaj, tylkoPrzekr])
  const przekr = (dane ?? []).filter(b => b.przekroczenie).length
  const miejsc = (u: string) => (u === 'szt' ? 0 : 1)

  return (
    <div className="kp-bilans">
      <div className="toolbar" role="toolbar" aria-label="Filtry bilansu">
        <div className="seg" role="group" aria-label="Rodzaj">
          {(['wszystko', 'przyprawa', 'opakowanie'] as const).map(r => <button key={r} type="button" aria-pressed={rodzaj === r} onClick={() => setRodzaj(r)}>
            {r === 'wszystko' ? 'Wszystko' : r === 'przyprawa' ? 'Przyprawy' : 'Opakowania'}</button>)}
        </div>
        <button type="button" className="btn sm" aria-pressed={tylkoPrzekr} onClick={() => setTylkoPrzekr(t => !t)}>
          Tylko przekroczenia<span className="count">{przekr}</span></button>
      </div>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad} <button type="button" className="btn sm" onClick={wczytaj}>Spróbuj ponownie</button></div></div>}
      {!dane && !blad && <SzkieletBloku linie={8} opis="Liczę bilans dostaw…" />}
      {dane && widoczne.length === 0 && <Pusto ikona={<Boxes size={20} />} tytul={tylkoPrzekr ? 'Brak przekroczeń' : 'Brak dostaw w ewidencji'}>
        {tylkoPrzekr ? 'Żadna dostawa nie jest rozpisana ponad przyjętą ilość.' : 'Dostawy przypraw i opakowań pojawią się tu po przyjęciu w Przyjęciach DF.'}</Pusto>}
      {widoczne.length > 0 && (
        <div className="box">
          <table className="tbl kp-tbl" aria-label="Bilans dostaw DF">
            <thead><tr><th>Dostawa</th><th>Pozycja</th><th className="hide-s">Przyjęto dnia</th><th className="num">Przyjęto</th>
              <th className="num">Otwarcie</th><th className="num">Rozpisano</th><th className="num">Zostało</th><th>Karty</th></tr></thead>
            <tbody>
              {widoczne.map(b => (
                <tr key={`${b.lotKind}-${b.lotRef}`} className={b.przekroczenie ? 'kp-przekroczenie' : ''}>
                  <td><b>{b.dfNo}</b></td>
                  <td>{b.name}</td>
                  <td className="hide-s tnum">{dataPl(b.receivedDate)}</td>
                  <td className="num tnum">{fmtKg(b.przyjeto, miejsc(b.unit))} <span className="sub">{b.unit}</span></td>
                  <td className="num tnum" data-tip="Stan w dniu startu ewidencji">{b.otwarcie != null ? fmtIle(b.otwarcie) : <span className="faint">—</span>}</td>
                  <td className="num tnum">{fmtKg(b.rozpisano, miejsc(b.unit))}</td>
                  <td className="num tnum">{b.przekroczenie
                    ? <span className="crit-ink"><b>rozpisano {fmtKg(b.rozpisano, 1)} z {fmtKg(b.otwarcie ?? b.przyjeto, 1)} {b.unit}</b></span>
                    : <b>{fmtKg(b.zostalo, miejsc(b.unit))}</b>}</td>
                  <td><span className="kp-karty-linki">{b.karty.length ? b.karty.map(k => <button key={k.cardId} type="button" className="linkish"
                    onClick={() => onOtworz(k.cardId)} data-tip={`${dataPl(k.date)} · ${fmtIle(k.qty)} ${b.unit}`}>{k.cardNo}</button>) : <span className="faint">—</span>}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
