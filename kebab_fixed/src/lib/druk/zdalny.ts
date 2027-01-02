/** Druk z telefonu (2.01.2027): zlecenie z serwera → drukarka tego komputera, bez okna i bez pytań. */
import { BASE, blobToBase64, fetchBlob, type DokumentDoDruku, type ZlecenieDruku } from '@/lib/api'
import { drukarkaDokumentow, jestZasobnik, ustawStartowe } from './domyslne'
import { natywny } from './natywny'
import type { RodzajDruku } from './rodzaje'
import { poPolsku } from './tlumaczenia'
import { czytajUstawienia } from './ustawienia'

const DOKUMENTY: RodzajDruku[] = ['faktura', 'wz', 'cmr', 'hdi', 'wm', 'inne', 'rozrachunki', 'wz-pojemniki', 'zamowienie']
const SCIEZKI: [RegExp, RodzajDruku][] = [[/^\/faktury-subiekt\//, 'faktura'], [/^\/wz\//, 'wz'], [/^\/hdi\//, 'hdi'], [/^\/cmr\//, 'cmr'], [/^\/containers\//, 'wz-pojemniki'], [/^\/rozliczenia\//, 'rozrachunki']]

/** Papier z telefonu → zlecenie: adres bez serwera (biuro łączy się innym) i rodzaj, od którego zależy zasobnik. */
export function doZlecenia(p: { etykieta: string; numer: string; url: string; kopie?: number }): DokumentDoDruku {
  const url = p.url.startsWith(BASE) ? p.url.slice(BASE.length) : p.url
  const rodzaj = p.etykieta.startsWith('WM') ? 'wm' : SCIEZKI.find(([r]) => r.test(url))?.[1] ?? 'inne'
  return { rodzaj, url, kopie: p.kopie ?? 1, tytul: /^W[ZM]/.test(p.numer) ? p.numer : `${p.etykieta} ${p.numer}`.trim() }
}

/** Drukarka, na którą ten komputer wyśle dokumenty z telefonu; '' = jeszcze żadnego tu nie drukowano. */
export async function drukarkaNaTelefon(): Promise<string> {
  const [lista, u] = await Promise.all([natywny.drukarki(), czytajUstawienia()])
  return drukarkaDokumentow(u, lista, DOKUMENTY) ?? ''
}

/** Rzuca z powodem dla człowieka przy telefonie; rzucone = nic nie poszło do drukarki. */
export async function drukujZlecenie(z: ZlecenieDruku): Promise<{ drukarka: string; zasobnik: string; stron: number }> {
  const [lista, u] = await Promise.all([natywny.drukarki(), czytajUstawienia()])
  const zapis = u.dokumenty[z.rodzaj]
  if (zapis && !lista.some(d => d.nazwa === zapis.drukarka)) throw new Error(`Drukarka „${zapis.drukarka}” jest niedostępna`)
  const drukarka = zapis?.drukarka ?? drukarkaDokumentow(u, lista, DOKUMENTY)
  if (!drukarka) throw new Error('Wydrukuj na tym komputerze jeden dokument z PROTRIMY i wybierz drukarkę. Potem druk z telefonu zadziała')
  const m = await natywny.mozliwosci(drukarka, zapis?.ticket ?? null)
  const { ticket, funkcje } = zapis ? m : await ustawStartowe(m)
  const pdfBase64 = await blobToBase64(await fetchBlob(`${BASE}${z.url}`))
  const stron = await natywny.drukujPdf({ drukarka, pdfBase64, ticket, kopie: z.kopie, tytul: z.tytul })
  const f = funkcje.find(jestZasobnik), o = f?.opcje.find(x => x.id === f.wybrana)
  return { drukarka, zasobnik: o ? poPolsku(o.id, o.nazwa) : '', stron }
}
