/**
 * Własny most do skanera (polecenia `skaner_*` w src-tauri/src/skaner_okno.rs):
 * PROTRIMA sama łączy się z urządzeniem po sieci, bez NAPS2 i bez sterownika.
 * NAPS2 zostaje jako droga zapasowa (`scanDocument` w desktopScanner.ts).
 */
import { base64ToFile, errorText, isDesktopApp } from './desktopScanner'

export interface Skaner { nazwa: string; ip: string; id: string; /** pusty = skanowanie wyłączone w urządzeniu */ adres: string }
/** '' = jeszcze nie wybrano; 'siec' = własny most; 'naps' = dotychczasowy NAPS2. */
export interface UstawieniaSkanera { sposob: '' | 'siec' | 'naps'; skaner: Skaner | null }
export type Zrodlo = 'podajnik' | 'szyba'
export interface PostepSkanu { etap: 'lacze' | 'szukam' | 'skanuje' | 'skladam'; strona: number }

/** Powód z mostu: `kod` decyduje o przyciskach, treść czyta operator. */
export class BladSkanera extends Error {
  constructor(public kod: string, message: string) { super(message); this.name = 'BladSkanera' }
}

function blad(e: unknown): BladSkanera {
  const kod = e && typeof e === 'object' && typeof (e as { kod?: unknown }).kod === 'string' ? (e as { kod: string }).kod : 'inny'
  return new BladSkanera(kod, errorText(e))
}

async function wywolaj<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core')
  try { return await invoke<T>(cmd, args) } catch (e) { throw blad(e) }
}

export const skaner = {
  /** `null` = program bez tych poleceń (przeglądarka, starsza wersja) — zostaje NAPS2. */
  ustawienia: async (): Promise<UstawieniaSkanera | null> => {
    if (!isDesktopApp()) return null
    try { return await wywolaj<UstawieniaSkanera>('skaner_ustawienia') } catch { return null }
  },
  zapisz: (ustawienia: UstawieniaSkanera) => wywolaj<void>('skaner_zapisz', { ustawienia }),
  szukaj: (ip?: string) => wywolaj<Skaner[]>('skaner_szukaj', { ip: ip?.trim() || null }),
  skanuj: async (zrodlo: Zrodlo, onPostep: (p: PostepSkanu) => void): Promise<File> => {
    const { Channel } = await import('@tauri-apps/api/core')
    const postep = new Channel<PostepSkanu>()
    postep.onmessage = onPostep
    return base64ToFile(await wywolaj<string>('skaner_skanuj', { zrodlo, postep }), 'skan-hdi.pdf')
  },
  przerwij: () => wywolaj<void>('skaner_przerwij').catch(() => undefined),
  /** Przebieg ostatniego skanu — do wklejenia w wiadomość, gdy coś nie działa. */
  dziennik: () => wywolaj<string>('skaner_dziennik').catch(() => ''),
}

export function opisPostepu(p: PostepSkanu): string {
  if (p.etap === 'szukam') return 'Skaner zmienił adres w sieci — szukam go…'
  if (p.etap === 'skanuje') return p.strona > 1 ? `Skanuję stronę ${p.strona}…` : 'Skanuję…'
  if (p.etap === 'skladam') return 'Składam dokument…'
  return 'Łączę się ze skanerem…'
}
