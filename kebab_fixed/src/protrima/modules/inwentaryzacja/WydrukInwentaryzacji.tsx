import React from 'react'
import { DokumentNadzorowany, PolaDokumentu, Podpisy, Sekcja } from '../../druk/Nadzorowany'
import type { SekcjaSpisu, Spis } from '@/lib/api'
import { SEKCJE, dataPl, fmtIlosc, fmtRoznica, nazwaSekcji, roznica } from './model'

const PUSTE_WIERSZE = 6

/** Arkusz spisu z natury dla jednej sekcji — bez stanu z systemu (spis „na ślepo”). */
export function ArkuszSpisu({ spis, sekcja, nr }: { spis: Spis; sekcja: SekcjaSpisu; nr?: [number, number] }) {
  const ws = spis.wiersze.filter(w => w.sekcja === sekcja)
  const zPartia = ws.some(w => w.partia)
  const jedn = SEKCJE.find(s => s.key === sekcja)?.jednostka ?? 'kg'
  return (
    <DokumentNadzorowany aria={`Arkusz ${nazwaSekcji(sekcja)}`} tytul="Arkusz spisu z natury" podtytul={`Inwentaryzacja ${spis.numer} — ${nazwaSekcji(sekcja)}`}
      symbol="INW" strona={nr ? `arkusz ${nr[0]} z ${nr[1]}` : 'arkusz 1 z 1'} stopka={`Arkusz spisu ${spis.numer}, sekcja ${nazwaSekcji(sekcja)}. Wpisz policzoną ilość; pozycje spoza listy dopisz na dole.`}>
      <PolaDokumentu pola={[
        { opis: 'Numer spisu', wartosc: spis.numer, szer: 22 }, { opis: 'Data spisu', wartosc: dataPl(spis.dataSpisu), szer: 18 },
        { opis: 'Sekcja', wartosc: nazwaSekcji(sekcja) }, { opis: 'Liczący', wartosc: spis.liczacy || '' },
      ]} />
      <table className="dn-tabela inw-arkusz" aria-label={`Arkusz — ${nazwaSekcji(sekcja)}`}>
        <thead><tr><th className="lp">Lp</th>{zPartia && <th className="partia">Partia</th>}<th>Nazwa</th><th className="data">Data</th><th className="jedn">Jedn.</th><th className="ilosc">Policzono</th><th className="uwagi">Uwagi</th></tr></thead>
        <tbody>
          {ws.map(w => (
            <tr key={w.id}><td className="lp">{w.lp}</td>{zPartia && <td>{w.partia}</td>}<td className="nazwa">{w.nazwa}</td><td>{dataPl(w.data)}</td><td>{w.jednostka}</td><td className="ilosc" /><td /></tr>
          ))}
        </tbody>
      </table>
      <Sekcja tytul="Pozycje spoza listy" uwaga="towar znaleziony, którego nie ma na arkuszu" />
      <table className="dn-tabela inw-arkusz" aria-label="Pozycje spoza listy">
        <thead><tr><th className="lp">Lp</th>{zPartia && <th className="partia">Partia</th>}<th>Nazwa</th><th className="data">Data</th><th className="jedn">Jedn.</th><th className="ilosc">Policzono</th><th className="uwagi">Uwagi</th></tr></thead>
        <tbody>
          {Array.from({ length: PUSTE_WIERSZE }, (_, i) => (
            <tr key={i} data-testid="pusty-wiersz"><td className="lp" />{zPartia && <td />}<td /><td /><td>{jedn}</td><td className="ilosc" /><td /></tr>
          ))}
        </tbody>
      </table>
      <Podpisy pola={[{ opis: 'Liczący' }, { opis: 'Kontrolujący' }]} />
    </DokumentNadzorowany>
  )
}

export function ArkuszeSpisu({ spis, sekcje }: { spis: Spis; sekcje: SekcjaSpisu[] }) {
  return <>{sekcje.map((s, i) => <ArkuszSpisu key={s} spis={spis} sekcja={s} nr={[i + 1, sekcje.length]} />)}</>
}

/** Protokół — tylko pozycje z różnicą, ze stanem z systemu z chwili utworzenia spisu. */
export function ProtokolSpisu({ spis }: { spis: Spis }) {
  const szkic = spis.status !== 'zatwierdzony'
  return (
    <DokumentNadzorowany aria={`Protokół ${spis.numer}`} tytul={`Protokół inwentaryzacji ${spis.numer}`} podtytul="Spis z natury — różnice między stanem w programie a spisem"
      symbol="INW-P" znak={szkic ? 'SZKIC – niezatwierdzony' : undefined}
      stopka={`Protokół inwentaryzacji ${spis.numer}. Po zatwierdzeniu stany w programie ustawiono na wartości ze spisu.`}>
      <PolaDokumentu pola={[
        { opis: 'Numer spisu', wartosc: spis.numer, szer: 22 }, { opis: 'Data spisu', wartosc: dataPl(spis.dataSpisu), szer: 18 },
        { opis: 'Liczący', wartosc: spis.liczacy }, { opis: 'Zatwierdził', wartosc: spis.zatwierdzil ? `${spis.zatwierdzil}, ${dataPl(spis.zatwierdzono)}` : '' },
      ]} />
      {SEKCJE.map(s => {
        const ws = spis.wiersze.filter(w => w.sekcja === s.key)
        if (!ws.length) return null
        const zRoznica = ws.filter(w => { const r = roznica(w); return r != null && Math.abs(r) >= 0.001 })
        const suma = zRoznica.reduce((a, w) => a + (roznica(w) ?? 0), 0)
        return (
          <React.Fragment key={s.key}>
            <Sekcja tytul={s.label} uwaga={`${ws.length} poz., z różnicą ${zRoznica.length}`} />
            {zRoznica.length === 0 ? <p className="inw-bez">Bez różnic.</p> : (
              <table className="dn-tabela" aria-label={`Różnice — ${s.label}`}>
                <thead><tr><th className="lp">Lp</th><th>Partia</th><th>Nazwa</th><th>Jedn.</th><th className="num">W programie</th><th className="num">Spis</th><th className="num">Różnica</th></tr></thead>
                <tbody>
                  {zRoznica.map(w => (
                    <tr key={w.id}><td className="lp">{w.lp}</td><td>{w.partia || (w.dopisany ? 'dopisano' : '')}</td><td>{w.nazwa}</td><td>{w.jednostka}</td>
                      <td className="num">{fmtIlosc(w.stanSystemu)}</td><td className="num">{fmtIlosc(w.policzono)}</td><td className="num">{fmtRoznica(roznica(w) ?? 0)}</td></tr>
                  ))}
                  <tr className="suma"><td colSpan={6}>Razem różnica</td><td className="num">{fmtRoznica(suma)}</td></tr>
                </tbody>
              </table>
            )}
          </React.Fragment>
        )
      })}
      <Podpisy pola={[{ opis: 'Przewodniczący komisji' }, { opis: 'Członek komisji' }, { opis: 'Zatwierdził' }]} />
    </DokumentNadzorowany>
  )
}
