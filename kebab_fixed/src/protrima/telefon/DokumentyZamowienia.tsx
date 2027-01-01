import React, { useMemo, useState } from 'react'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { clientOrdersApi } from '@/lib/api'
import { isClosed, type Order } from '../data/model'
import { papieryPozycji, type PapierKursu } from '../modules/wysylki/kurs'
import { Paczka } from './Paczka'
import { PodgladPdf } from './PodgladPdf'
import { adresWyjazdu } from './Wyjazdy'

/** Papiery jednego zamówienia, także zrealizowanego: WZ, HDI, CMR, faktura i palety do podglądu i wysłania. */
export function DokumentyZamowienia({ o }: { o: Order }) {
  const res = useApi(() => clientOrdersApi.documents(o.id), [o.id])
  useNaZywo(['zamowienia'], res.refetch, { aktywny: true, minOdstepMs: 5000 })
  const [otwarty, setOtwarty] = useState<PapierKursu | null>(null)
  const papiery = useMemo(() => res.data ? papieryPozycji(res.data) : [], [res.data])
  // Otwarte bez papierów: od tego jest „Przygotuj do wyjazdu” wyżej.
  if (!isClosed(o) && !papiery.length) return null
  return <section className="t-p" aria-label="Dokumenty"><h2>Dokumenty{papiery.length > 0 && <small>{papiery.length}</small>}</h2>
    {papiery.length ? <Paczka papiery={papiery} zrodlo={res.data ?? undefined} nazwa={res.data?.client_name || o.client.name} onOtworz={setOtwarty} onZmiana={res.refetch} />
      : <p className="t-czeka">{res.data ? 'Do tego zamówienia nie wystawiono dokumentów w PROTRIMIE' : res.error ? 'Nie udało się pobrać dokumentów' : 'Wczytuję dokumenty…'}</p>}
    {res.data?.kurs && <p><a className="btn" href={adresWyjazdu(res.data.kurs.id)}>Papiery kursu, zmiana podziału</a></p>}
    {otwarty && <PodgladPdf tytul={otwarty.numer.startsWith('W') ? otwarty.numer : `${otwarty.etykieta} ${otwarty.numer}`} url={otwarty.url} plik={otwarty.plik} onClose={() => setOtwarty(null)} />}</section>
}
