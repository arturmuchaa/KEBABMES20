import React, { useEffect, useRef, useState } from 'react'
import { Share2, X } from 'lucide-react'
import { blobToBase64, fetchBlob } from '@/lib/api'
import { stronyPodgladu, type StronaPodgladu } from '@/lib/druk/podglad'
import { ile } from '../data/tekst'

/** Telefon: okno „Udostępnij” (WhatsApp, poczta, drukarka). Bez niego plik się pobiera. */
export async function wyslijPlik(plik: File): Promise<void> {
  if (navigator.canShare?.({ files: [plik] })) {
    try { await navigator.share({ files: [plik], title: plik.name }) } catch (e) { if ((e as Error).name !== 'AbortError') throw new Error('Nie udało się wysłać pliku') }
    return
  }
  const a = document.createElement('a'), u = URL.createObjectURL(plik)
  a.href = u; a.download = plik.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 10_000)
}

export function PodgladPdf({ tytul, url, plik: nazwa, onClose }: { tytul: string; url: string; plik: string; onClose: () => void }) {
  const [strony, setStrony] = useState<StronaPodgladu[]>([]), [ileStron, setIle] = useState(0)
  const [plik, setPlik] = useState<File | null>(null), [blad, setBlad] = useState('')
  const okno = useRef<HTMLDialogElement>(null)
  useEffect(() => { okno.current?.showModal?.() }, [])
  useEffect(() => {
    let zywe = true
    void (async () => {
      try {
        const b = await fetchBlob(url)
        if (!zywe) return
        setPlik(new File([b], nazwa, { type: 'application/pdf' }))
        await stronyPodgladu(await blobToBase64(b), (_i, s, n) => { if (zywe) { setIle(n); setStrony(x => [...x, s]) } }, () => zywe)
      } catch (e) { if (zywe) setBlad(e instanceof Error ? e.message : 'Nie udało się otworzyć dokumentu') }
    })()
    return () => { zywe = false }
  }, [url, nazwa])
  return <dialog ref={okno} className="t-podglad" aria-label={`Dokument ${tytul}`} onClose={onClose}>
    <header className="t-gora"><button type="button" className="t-ikona" aria-label="Zamknij" onClick={onClose}><X size={22} /></button><h1>{tytul}</h1>
      <button type="button" className="t-wyslij" disabled={!plik} onClick={() => { if (plik) wyslijPlik(plik).catch(e => setBlad((e as Error).message)) }}><Share2 size={18} aria-hidden="true" />Wyślij</button></header>
    <div className="t-strony">{blad && <div className="t-blad" role="alert">{blad}</div>}
      {!strony.length && !blad && <p className="t-czeka">Otwieram dokument…</p>}
      {strony.map((s, i) => <img key={i} src={s.src} alt={`Strona ${i + 1}`} />)}
      {ileStron > 1 && <p className="t-czeka">{ile(ileStron, 'strona', 'strony', 'stron')}</p>}</div>
  </dialog>
}
