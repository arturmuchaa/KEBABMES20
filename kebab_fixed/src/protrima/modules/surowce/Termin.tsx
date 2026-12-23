import React from 'react'
import type { terminOpis } from './model'

/** Ile zostało do terminu: po terminie czerwono, dziś i jutro bursztynowo, reszta zwykłym tekstem. */
export const Termin = ({ o }: { o: ReturnType<typeof terminOpis> }) =>
  o.uwaga ? <span className={`sr-termin${o.tekst.endsWith(' po') ? ' po' : ''}`}>{o.tekst}</span> : <>{o.tekst}</>
