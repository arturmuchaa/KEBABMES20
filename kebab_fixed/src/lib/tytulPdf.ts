import { useEffect } from 'react'

/**
 * Znak dla serwera, że strona wydruku jest KOMPLETNA: numer dokumentu w tytule,
 * który Chrome wpisuje do PDF. Tylko taki PDF serwer odkłada do zapasu
 * (backend `pdf_zapas.py`) — strona z błędem albo „Ładowanie…” znaku nie ma.
 */
export function useTytulPdf(isPdf: boolean, numer: string | null | undefined): void {
  useEffect(() => { if (isPdf && numer) document.title = numer }, [isPdf, numer])
}
