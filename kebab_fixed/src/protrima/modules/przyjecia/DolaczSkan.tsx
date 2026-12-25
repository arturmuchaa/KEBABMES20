import React, { useRef, useState } from 'react'
import { Printer, ScanLine } from 'lucide-react'
import { receptionsApi } from '@/lib/api'
import { errorText, isDesktopApp, scanDocument } from '@/lib/desktopScanner'
import { BladSkanera, opisPostepu, skaner, type Zrodlo } from '@/lib/skaner'
import { useApp } from '../../shell/context'
import { KolkoSkanera, Praca } from '../../ui/Praca'

/**
 * Skan HDI dostawcy do przyjęcia, które jest już zapisane. Tu niczego nie odczytujemy,
 * więc wzór dokumentu nie ma znaczenia: ma być do okazania przy kontroli.
 */
export function DolaczSkan({ receptionId, nr, onDone }: { receptionId: string; nr: string; onDone: () => void }) {
  const app = useApp()
  const plikRef = useRef<HTMLInputElement>(null)
  const [praca, setPraca] = useState<string | null>(null), [blad, setBlad] = useState<{ t: string; kod: string } | null>(null)
  const dolacz = async (plik: File) => {
    setBlad(null); setPraca('Dołączam skan do przyjęcia…')
    try { await receptionsApi.attachHdiScan(receptionId, plik); app.toast({ kind: 'ok', title: `Dołączono skan HDI do przyjęcia ${nr}` }); onDone() }
    catch (e) { setBlad({ t: errorText(e), kod: 'zapis' }) } finally { setPraca(null) }
  }
  const skanuj = async (zrodlo: Zrodlo = 'podajnik') => {
    setBlad(null); setPraca('Łączę się ze skanerem…')
    try {
      const u = await skaner.ustawienia()
      const plik = u?.sposob === 'siec' && u.skaner?.adres ? await skaner.skanuj(zrodlo, p => setPraca(opisPostepu(p))) : await scanDocument()
      await dolacz(plik)
    } catch (e) { setBlad({ t: errorText(e), kod: e instanceof BladSkanera ? e.kod : 'inny' }) } finally { setPraca(null) }
  }
  return (
    <span className="dolacz-skan">
      <input ref={plikRef} type="file" accept=".pdf,.png,.jpg,.jpeg" hidden aria-label={`Plik ze skanem HDI, przyjęcie ${nr}`}
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void dolacz(f) }} />
      <span className="dolacz-skan-akcje">
        {isDesktopApp() && <button type="button" className="btn sm" disabled={!!praca} onClick={() => void skanuj()}><Printer size={14} />Skanuj</button>}
        {blad?.kod === 'pusty_podajnik' && <button type="button" className="btn sm" onClick={() => void skanuj('szyba')}><ScanLine size={14} />Skanuj z szyby</button>}
        <button type="button" className="btn sm" disabled={!!praca} onClick={() => plikRef.current?.click()}><ScanLine size={14} />Dołącz z pliku</button>
      </span>
      {blad && <span className="dolacz-skan-blad" role="alert">{blad.t}</span>}
      {praca && <Praca nakladka tytul={praca} kolko={<KolkoSkanera />} />}
    </span>
  )
}
