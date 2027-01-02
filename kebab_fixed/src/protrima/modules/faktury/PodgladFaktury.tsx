import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { blobToBase64, fakturySubiektApi, fetchBlob } from '@/lib/api'
import { stronyPodgladu, type StronaPodgladu } from '@/lib/druk/podglad'
import { FlagIcon } from '../../ui/Glyphs'

/** Wydruk z Subiekta w panelu faktury: ten sam plik, który idzie do drukarki. Chwila zwłoki, żeby szybkie klikanie po liście nie pobierało każdej. */
export function PodgladFaktury({ id, numer }: { id: string; numer: string }) {
  const [strony, setStrony] = useState<StronaPodgladu[]>([])
  const [blad, setBlad] = useState('')
  const [proba, setProba] = useState(0)
  useEffect(() => {
    let zywe = true
    setStrony([]); setBlad('')
    const t = window.setTimeout(async () => {
      try {
        const b64 = await blobToBase64(await fetchBlob(fakturySubiektApi.pdfUrl(id)))
        if (zywe) await stronyPodgladu(b64, (_i, s) => { if (zywe) setStrony(x => [...x, s]) }, () => zywe)
      } catch (e) { if (zywe) setBlad(e instanceof Error ? e.message : 'Nieznany błąd') }
    }, 250)
    return () => { zywe = false; window.clearTimeout(t) }
  }, [id, proba])
  return (
    <div className="dk-podglad-skala fk-wydruk" role="region" aria-label={`Wydruk faktury ${numer}`}>
      {blad ? <div className="note warn" role="alert"><FlagIcon level="warn" size={15} /><div><b>Nie udało się wczytać podglądu.</b> {blad}
          <div style={{ marginTop: 8 }}><button className="btn sm" onClick={() => setProba(n => n + 1)}>Spróbuj ponownie</button></div></div></div>
        : !strony.length && <div className="dk-podglad-ladowanie" aria-live="polite"><RefreshCw size={16} className="spin" aria-hidden="true" /><div><b>Wczytywanie podglądu…</b></div></div>}
      {strony.map((s, i) => <img key={i} className="dk-kartka" src={s.src} alt={`Strona ${i + 1}`} style={{ aspectRatio: `${s.szer} / ${s.wys}` }} />)}
    </div>
  )
}
