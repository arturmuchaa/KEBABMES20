/** Program do faktur wbudowany w PROTRIMĘ (src-tauri/src/subiekt.rs): działa tylko na komputerze z Subiektem. */
import { jestTauri } from '../../okno'

export interface SubiektTu { tu: boolean; dziala: boolean; jest: boolean; opis: string }

async function wolaj<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<T>(cmd, args)
}
/** null = przeglądarka albo starsza PROTRIMA, która nie ma programu w środku. */
export const stanTu = async (): Promise<SubiektTu | null> => (jestTauri() ? wolaj<SubiektTu | null>('subiekt_stan').catch(() => null) : null)
export const polaczTu = (kod: string) => wolaj<void>('subiekt_polacz', { kod })
