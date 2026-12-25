import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useSearchParams } from 'react-router-dom'
import '../../../styles/print.css'
import { kartaDostawyApi, productionCardsApi, sledzenieApi, type KartaDostawy, type KartaPk, type SledzenieWynik, type TypStartu } from '@/lib/api'
import { wczytajFirme } from '../../../zaklad/firma'
import { WydrukKartyPk } from '../../karty-pk/WydrukKartyPk'
import { KartaDostawyDokument } from '../karta-dostawy/KartaDostawy'
import { RaportIdentyfikowalnosci } from '../Raport'

type Tresc = { raport: SledzenieWynik } | { dostawa: KartaDostawy } | { karta: KartaPk }
/** Te same tytuły zna serwer (`teczka.py`): bez tytułu strona jest niekompletna i nie wychodzi. */
const TYTUL = { raport: 'Raport identyfikowalnosci', dostawa: 'Karta dostawy', karta: 'Karta produkcji' }

/** Arkusz jest na ekranie ukryty, więc przeglądarka sama nie pobrałaby czcionek i wydruk wyszedłby zastępczą. */
const KROJE = /IBM Plex Sans|Fira Sans|Archivo/
const wczytajCzcionki = () => Promise.allSettled([...(document.fonts ?? [])].filter(f => KROJE.test(f.family)).map(f => f.load()))

/** Strona, z której serwer składa PDF dokumentów śledzenia do kompletu dla weterynarii. */
export default function DrukPage() {
  const [sp] = useSearchParams()
  const [t, setT] = useState<Tresc | null>(null), [blad, setBlad] = useState('')
  useEffect(() => {
    const p = (k: string) => sp.get(k) ?? ''
    const dane = async (): Promise<Tresc> => {
      if (p('czesc') === 'raport') return { raport: await sledzenieApi.wynik(p('typ') as TypStartu, p('klucz')) }
      if (p('czesc') === 'dostawa') return { dostawa: await kartaDostawyApi.karta(p('przyjecie')) }
      return { karta: await productionCardsApi.card(p('data'), p('receptura')) }
    }
    Promise.all([dane(), wczytajFirme(), wczytajCzcionki()]).then(([d]) => setT(d)).catch(e => setBlad(String((e as Error).message || e)))
  }, [sp])
  useEffect(() => { if (t) document.title = TYTUL[Object.keys(t)[0] as keyof typeof TYTUL] }, [t])
  if (!t) return <p>{blad || 'Ładowanie…'}</p>
  return createPortal(<div className={`print-sheet doc-print${'dostawa' in t ? ' kd-druk' : ''}`}>
    {'raport' in t ? <RaportIdentyfikowalnosci w={t.raport} /> : 'dostawa' in t ? <KartaDostawyDokument k={t.dostawa} /> : <WydrukKartyPk karty={[t.karta]} />}
  </div>, document.body)
}
