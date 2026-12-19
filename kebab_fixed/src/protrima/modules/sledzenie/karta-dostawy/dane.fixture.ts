import type { KartaDostawy } from '@/lib/api'

/** Fikcyjna dostawa: partia 801 z pełnym zapisem, 802 bez masowania, z nadwyżką i wyrobem wspólnym. */
export const KARTA: KartaDostawy = {
  dostawa: { nr: '11/11', data: '2026-11-07', dokument: 'WZ 1/T', hdi: 'H-1', kgDok: 1100, dostawca: 'Hurtownia Testowa', wni: 'PL 99999999 WE',
    adres: 'ul. Próbna 1, Testowo', surowiec: 'Ćwiartka z kurczaka', kontrola: { tempKomory: 2.3, tempMiesa: 2.7, wygladZgodny: true, masaZgodna: true, przyjeto: true } },
  sumy: { przyjeto: 1100, mieso: 735, wyprodukowanoSzt: 37, wMrozniSzt: 0, wyslanoSzt: 37 },
  partie: [
    { nr: '801', material: 'Ćwiartka z kurczaka', kg: 700, dostawcy: [{ nr: 'P-1', uboj: '2026-11-05', tps: '2026-11-12', kg: 700 }],
      rozbior: { dni: [{ data: '2026-11-09', cwiartka: 700, mieso: 470 }], zwazono: 700, mieso: 470, grzbiety: 110, kosci: 80, ubytek: 40, roznicaPrzyjecie: 0 },
      paletyMiesa: [{ nr: 'PAL/1', kg: 200, data: '2026-11-09', wsad: '801' }, { nr: 'PAL/2', kg: 200, data: '2026-11-09', wsad: '801' }],
      uboczne: [{ rodzaj: 'Grzbiety', kg: 110, dokument: 'WZ/5/11/26', data: '2026-11-10', odbiorca: 'Odbiorca Grzbietów' },
        { rodzaj: 'Kości', kg: 80, dokument: 'WZ/6/11/26', data: '2026-11-27', odbiorca: 'Utylizacja Testowa' }],
      masowanie: [{ zrodlo: 'wsad', zlecenie: 'MAS/1', receptura: 'TEST-K', recipeId: 'r1', data: '2026-11-10', start: '2026-11-10T06:10:00+00:00', koniec: '2026-11-10T07:05:00+00:00',
        kgZPartii: 400, kgMiesa: 400, wodaL: 72, partiaM: '801', kgM: 507, paletyM: [{ nr: 1, kg: 507 }],
        przyprawy: [{ nazwa: 'Pieprz', ilosc: 8.1, jednostka: 'kg', odwazono: true, dostawaDf: 'DF/3/11' }, { nazwa: 'Woda', ilosc: 72, jednostka: 'L', odwazono: false, dostawaDf: null }] }],
      produkcja: [{ data: '2026-11-11', receptura: 'TEST-B', wyrob: 'KEBAB', partia: '111126 801', szt: 2, kg: 60, zMasowania: null, wspolnieZ: [], tps: '2027-11-10' },
        { data: '2026-11-11', receptura: 'TEST-K', wyrob: 'KEBAB', partia: '111126 801', szt: 20, kg: 400, zMasowania: 'MAS/1', wspolnieZ: [], tps: '2027-11-10' }],
      odbiorcy: [{ odbiorca: 'Klient Testowy', partia: '111126 801', dokument: 'HDI 30/11/26', data: '2026-11-16', szt: 20, kg: 400, bezHdi: false },
        { odbiorca: 'Odbiorca Bez HDI', partia: '111126 801', dokument: 'WZ/9/11/26', data: '2026-11-17', szt: 2, kg: 60, bezHdi: true }],
      wMrozniSzt: 0, wyprodukowanoSzt: 22,
      bilans: { mieso: 470, doMasowania: 400, bezMasowania: 59.4, wspolne: 0, nierozliczone: 10.6 },
      bilansM: [{ partiaM: '801', kgM: 507, wWyrobach: 400, pozostalo: 107 }] },
    { nr: '802', material: 'Ćwiartka z kurczaka', kg: 400, dostawcy: [{ nr: 'P-2', uboj: '2026-11-06', tps: '2026-11-13', kg: 400 }],
      rozbior: { dni: [{ data: '2026-11-09', cwiartka: 200, mieso: 130 }, { data: '2026-11-10', cwiartka: 200, mieso: 135 }], zwazono: 400, mieso: 265, grzbiety: 80, kosci: 70, ubytek: -15, roznicaPrzyjecie: 0 },
      paletyMiesa: [], uboczne: [], masowanie: [],
      produkcja: [{ data: '2026-11-12', receptura: 'TEST-K', wyrob: 'KEBAB', partia: '121126 802', szt: 10, kg: 300, zMasowania: null, wspolnieZ: [], tps: '2027-11-11' },
        { data: '2026-11-12', receptura: 'TEST-K', wyrob: 'KEBAB MIX', partia: '121126 802/803', szt: 5, kg: 100, zMasowania: null, wspolnieZ: ['803'], tps: '2027-11-11' }],
      odbiorcy: [{ odbiorca: 'Inny Klient', partia: '121126 802', dokument: 'HDI 31/11/26', data: '2026-11-18', szt: 10, kg: 300, bezHdi: false }],
      wMrozniSzt: 5, wyprodukowanoSzt: 15,
      bilans: { mieso: 265, doMasowania: 0, bezMasowania: 250, wspolne: 41.6, nierozliczone: -26.6 }, bilansM: [] },
  ],
}
