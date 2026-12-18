// @vitest-environment node
/**
 * Co ładuje się przy STARCIE aplikacji (statyczne importy, bez `import type`
 * i bez leniwego `import()`). Przegląd 18.12.2026: kod DataMatrix wciągał
 * pdf-lib (~0,5 MB gz) do każdej aplikacji, a bwip-js (~0,26 MB gz) także do
 * aplikacji hali, które drukują tylko ZPL — tam wystarcza `kodEtykiety.ts`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(__dirname, '../..')
const ROZSZERZENIA = ['.ts', '.tsx', '/index.ts', '/index.tsx']
const IMPORT = /^\s*(?:import|export)\s+(?!type\b)(?:[^'"]*?\sfrom\s*)?['"]([^'"]+)['"]/gm

function rozwiaz(z: string, spec: string): string | null {
  const baza = spec.startsWith('@/') ? path.join(SRC, spec.slice(2))
    : spec.startsWith('.') ? path.resolve(path.dirname(z), spec) : null
  if (!baza) return null
  const czysta = baza.replace(/\?.*$/, '')
  for (const r of ['', ...ROZSZERZENIA]) {
    const p = czysta + r
    if (fs.existsSync(p) && fs.statSync(p).isFile() && /\.(ts|tsx)$/.test(p)) return p
  }
  return null
}

/** Pakiety npm osiągalne statycznymi importami od wejścia aplikacji. */
function pakietyNaStarcie(wejscie: string): Set<string> {
  const pliki = new Set([path.join(SRC, wejscie)])
  const pakiety = new Set<string>()
  const stos = [...pliki]
  while (stos.length) {
    const plik = stos.pop()!
    for (const m of fs.readFileSync(plik, 'utf8').matchAll(IMPORT)) {
      const spec = m[1]
      if (!spec.startsWith('.') && !spec.startsWith('@/')) { pakiety.add(spec); continue }
      const r = rozwiaz(plik, spec)
      if (r && !pliki.has(r)) { pliki.add(r); stos.push(r) }
    }
  }
  return pakiety
}

const pdfLib = (p: Set<string>) => [...p].filter(s => s === 'pdf-lib' || s.startsWith('@pdf-lib'))
const bwip = (p: Set<string>) => [...p].filter(s => s.startsWith('bwip-js'))

describe('paczki startowe aplikacji', () => {
  it.each(['main.tsx', 'protrima.tsx', 'magazyn.tsx', 'masowanie.tsx', 'produkcja.tsx', 'kiosk.tsx', 'rozbior-v10.tsx'])(
    '%s nie ładuje pdf-lib przy starcie', wejscie => {
      expect(pdfLib(pakietyNaStarcie(wejscie))).toEqual([])
    })

  it.each(['magazyn.tsx', 'masowanie.tsx', 'produkcja.tsx', 'kiosk.tsx', 'rozbior-v10.tsx'])(
    'aplikacja hali %s nie ładuje bwip-js (drukuje ZPL)', wejscie => {
      expect(bwip(pakietyNaStarcie(wejscie))).toEqual([])
    })
})
