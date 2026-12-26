/** Próbna treść kodu sztuki w podglądach i próbnych wydrukach.
 * 5 znaków → ten sam rozmiar DataMatrix (12×12) co prawdziwe `S00012340`
 * (`unitQr.test.ts`). Prefix TEST wyklucza pomylenie próbnego wydruku ze
 * sztuką produkcyjną — skaner MES nie weźmie go za sztukę. */
export const SAMPLE_UNIT_QR = 'TEST1'
