/** Próbna treść kodu sztuki w podglądach i próbnych wydrukach.
 * 22 bajty → ten sam rozmiar DataMatrix (20×20) co prawdziwe `U<20 hex>`
 * (`unitQr.test.ts`). Prefix TEST wyklucza pomylenie próbnego wydruku ze
 * sztuką produkcyjną — skaner MES nie weźmie go za sztukę. */
export const SAMPLE_UNIT_QR = 'TEST|a1b2c3d4e5f6a7b8c'
