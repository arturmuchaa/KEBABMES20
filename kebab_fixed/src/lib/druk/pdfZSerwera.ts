import { fetchBlob, openDocument } from '@/lib/api'
import { drukuj } from '@/lib/print'
import { doBase64 } from './base64'
import { natywny } from './natywny'
import type { RodzajDruku } from './rodzaje'

/**
 * PDF z serwera → okno druku PROTRIMY z podglądem. Przeglądarka i starsza aplikacja bez okna druku
 * otwierają plik w programie systemowym. `przedOknem` woła się, gdy PDF jest już pobrany, a okno druku
 * zaraz się pokaże. Zwraca, co się stało.
 */
export async function drukujPdfZSerwera({ url, nazwa, tytul, rodzaj, dokumentId, przedOknem }: {
  url: string; nazwa: string; tytul?: string; rodzaj: RodzajDruku; dokumentId?: string; przedOknem?: () => void
}): Promise<'okno' | 'plik'> {
  if (!(await natywny.dostepny())) { await openDocument(url, nazwa); return 'plik' }
  const pdfBase64 = doBase64(new Uint8Array(await (await fetchBlob(url)).arrayBuffer()))
  przedOknem?.()
  await drukuj({ rodzaj, tytul: tytul ?? nazwa.replace(/\.pdf$/i, ''), pdfBase64, ...(dokumentId ? { rejestr: { dokumentId } } : {}) })
  return 'okno'
}
