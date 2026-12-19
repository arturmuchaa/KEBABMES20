import React from 'react'
import '@fontsource/ibm-plex-sans/latin-400.css'
import '@fontsource/ibm-plex-sans/latin-ext-400.css'
import '@fontsource/ibm-plex-sans/latin-500.css'
import '@fontsource/ibm-plex-sans/latin-ext-500.css'
import '@fontsource/ibm-plex-sans/latin-600.css'
import '@fontsource/ibm-plex-sans/latin-ext-600.css'
import { useFirma } from '../zaklad/firma'
import { logoDokumentu } from '../zaklad/zaklad'
import './nadzorowany.css'

/**
 * Dokument nadzorowany systemu HACCP — wspólny wzór druków PROTRIMA (zaakceptowany 19.12.2026):
 * nagłówek-tabela (zakład z logo i WNI | tytuł z odwołaniem do księgi | symbol, wydanie, strona),
 * pola w kratkach, tabele z pełną siatką, kratki zgodności, pola podpisu. Czarny tusz — czytelny z ksero.
 */
export function DokumentNadzorowany({ tytul, podtytul, symbol, wydanie, strona, znak, children, stopka, aria }: {
  tytul: string; podtytul?: string; symbol: string; wydanie?: string; strona?: string
  /** Znak wodny, np. „SZKIC – niezatwierdzona”. */
  znak?: string; children: React.ReactNode; stopka: string; aria: string
}) {
  const firma = useFirma()
  const logo = logoDokumentu(firma)
  const adres = [firma?.address, [firma?.postalCode, firma?.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')
  return (
    <article className="dn" aria-label={aria}>
      {znak && <div className="dn-znak">{znak}</div>}
      <table className="dn-naglowek"><tbody><tr>
        <td className="dn-zaklad">
          {logo ? <img src={logo} alt={firma?.name ?? ''} /> : null}
          <div className={logo ? 'dn-adres' : 'dn-adres dn-adres-bez-logo'}>
            {firma?.name && <span className="dn-nazwa">{firma.name}</span>}
            {adres && <span>{adres}</span>}
            {firma?.vetNumber && <span>Weterynaryjny nr identyfikacyjny {firma.vetNumber}</span>}
          </div>
        </td>
        <td className="dn-tytul"><div>{tytul}</div>{podtytul && <span>{podtytul}</span>}</td>
        <td className="dn-symbol">
          <div><span>Symbol</span><b>{symbol}</b></div>
          {wydanie && <div><span>Wydanie</span><span>{wydanie}</span></div>}
          <div><span>Strona</span><span>{strona ?? '1 z 1'}</span></div>
        </td>
      </tr></tbody></table>
      {children}
      <div className="dn-stopka"><span>{stopka}</span><span>Wydruk z systemu PROTRIMA, {new Date().toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span></div>
    </article>
  )
}

/** Rząd pól pod nagłówkiem: mały opis w rogu, wartość duża. `szer` w procentach, puste = reszta. */
export function PolaDokumentu({ pola }: { pola: Array<{ opis: string; wartosc: React.ReactNode; szer?: number }> }) {
  return (
    <table className="dn-pola"><tbody><tr>
      {pola.map(p => <td key={p.opis} style={p.szer ? { width: `${p.szer}%` } : undefined}><span className="dn-opis">{p.opis}</span><span className="dn-wartosc">{p.wartosc}</span></td>)}
    </tr></tbody></table>
  )
}

export function Sekcja({ tytul, uwaga }: { tytul: string; uwaga?: string }) {
  return <h3 className="dn-sekcja">{tytul}{uwaga && <small>{uwaga}</small>}</h3>
}

/** Kratki „tak / nie” jak na papierowym formularzu. `null` — nie oceniono (obie puste). */
export function Zgodnosc({ ok }: { ok: boolean | null }) {
  const opis = ok == null ? 'brak oceny' : ok ? 'tak' : 'nie'
  return (
    <span className="dn-zgodnosc" role="img" aria-label={`zgodność: ${opis}`}>
      <span className={`dn-kratka${ok === true ? ' on' : ''}`} />tak<span className={`dn-kratka${ok === false ? ' on' : ''}`} />nie
    </span>
  )
}

export function Podpisy({ pola }: { pola: Array<{ opis: string; wartosc?: React.ReactNode }> }) {
  return (
    <div className="dn-podpisy" style={{ gridTemplateColumns: `repeat(${pola.length}, 1fr)` }}>
      {pola.map(p => <div key={p.opis}><span className="dn-opis">{p.opis}</span><span className="dn-podpis-wartosc">{p.wartosc ?? ' '}</span><span className="dn-linia">podpis</span></div>)}
    </div>
  )
}
