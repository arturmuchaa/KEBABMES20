/** Ustawienia startowe druku, gdy dla dokumentu nic nie zapamiętano. Wspólne dla okna druku i druku z telefonu. */
import { natywny } from './natywny'
import type { RodzajDruku } from './rodzaje'
import type { Drukarka, Funkcja, Mozliwosci } from './typy'
import type { UstawieniaDruku } from './ustawienia'

export const lokalna = (id: string) => id.slice(id.lastIndexOf('}') + 1)
export const jestZasobnik = (f: Funkcja) => ['PageInputBin', 'JobInputBin'].includes(lokalna(f.id))

/** Drukarką domyślną Windows bywa Zebra do etykiet: dokument A4 bierze drukarkę innych dokumentów. */
export function drukarkaDokumentow(u: UstawieniaDruku, lista: Drukarka[], rodzaje: readonly RodzajDruku[] = ['faktura', 'wz', 'cmr', 'hdi', 'wm']): string | undefined {
  return rodzaje.map(r => u.dokumenty[r]?.drukarka).find(n => n && lista.some(d => d.nazwa === n))
}

/** Zasobnik 1 i czarno-biało. */
export async function ustawStartowe(m: Pick<Mozliwosci, 'ticket' | 'funkcje' | 'zasobnikDomyslny'>): Promise<{ ticket: string; funkcje: Funkcja[] }> {
  let ticket = m.ticket, funkcje = m.funkcje
  const ustaw = async (fid: string, oid: string) => {
    ticket = await natywny.ustawOpcje(ticket, fid, oid)
    funkcje = funkcje.map(f => (f.id === fid ? { ...f, wybrana: oid } : f))
  }
  if (m.zasobnikDomyslny) await ustaw(m.zasobnikDomyslny[0], m.zasobnikDomyslny[1])
  const kolor = funkcje.find(f => lokalna(f.id) === 'PageOutputColor')
  const mono = kolor?.opcje.find(o => /Monochrome|Grayscale/.test(lokalna(o.id)))
  if (kolor && mono) await ustaw(kolor.id, mono.id)
  return { ticket, funkcje }
}
