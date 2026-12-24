import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import fs from 'fs'

// Wersja kiosku v10 z jedynego źródła prawdy (src-tauri/tauri.rozbior-v10.conf.json),
// wstrzykiwana w czasie builda — żeby na ekranie dało się na oko zweryfikować,
// że cichy auto-update faktycznie podmienił wersję (bez tego nie było jak
// odróżnić starej instalacji od nowej patrząc tylko na panel).
const rozbiorV10Version = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'src-tauri/tauri.rozbior-v10.conf.json'), 'utf-8')
).version as string
// Wariant „wzmocnione prowadzenie" — osobny build/instalator (v11).
const rozbiorV11Version = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'src-tauri/tauri.rozbior-v11.conf.json'), 'utf-8')
).version as string
// Stanowisko produkcyjne — osobny kiosk, osobny kanał aktualizacji.
const produkcjaVersion = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'src-tauri/tauri.produkcja.conf.json'), 'utf-8')
).version as string
// Masownia — osobny kiosk, osobny kanał aktualizacji.
const masowanieVersion = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'src-tauri/tauri.masowanie.conf.json'), 'utf-8')
).version as string
// Magazyn — czwarty kiosk hali, osobny kanał aktualizacji.
const magazynVersion = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'src-tauri/tauri.magazyn.conf.json'), 'utf-8')
).version as string
// PROTRIMA — osobne wejście protrima.html. Wersja z configu instalatora:
// `--mode produkcja` → tauri.protrima.conf.json (pilot na serwerze zakładu),
// każdy inny tryb → tauri.protrima-test.conf.json (próba na kopii bazy).
const wersjaZ = (plik: string) => JSON.parse(
  fs.readFileSync(path.resolve(__dirname, plik), 'utf-8')
).version as string

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  define: {
    __ROZBIOR_V10_VERSION__: JSON.stringify(rozbiorV10Version),
    __ROZBIOR_V11_VERSION__: JSON.stringify(rozbiorV11Version),
    __PRODUKCJA_VERSION__: JSON.stringify(produkcjaVersion),
    __MASOWANIE_VERSION__: JSON.stringify(masowanieVersion),
    __MAGAZYN_VERSION__: JSON.stringify(magazynVersion),
    __PROTRIMA_VERSION__: JSON.stringify(wersjaZ(mode === 'produkcja' ? 'src-tauri/tauri.protrima.conf.json' : 'src-tauri/tauri.protrima-test.conf.json')),
  },
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
  },
  build: {
    rollupOptions: {
      input: {
        // Główna aplikacja (web + desktop pełny)
        main: path.resolve(__dirname, 'index.html'),
        // Stary kiosk rozbioru (wszystkie warianty z przełącznikiem)
        kiosk: path.resolve(__dirname, 'kiosk.html'),
        // Standalone HMI v7 "Precision Light" — panel PC 21", bez przełącznika
        'rozbior-v7': path.resolve(__dirname, 'rozbior-v7.html'),
        // Standalone HMI v10 — biel + akcent indygo, panel PC 21.5", bez przełącznika
        'rozbior-v10': path.resolve(__dirname, 'rozbior-v10.html'),
        // Wariant v11 „wzmocnione prowadzenie" — ten sam ekran + baner kroków
        'rozbior-v11': path.resolve(__dirname, 'rozbior-v11.html'),
        // Stanowisko produkcyjne — plan dnia i liczenie sztuk
        'produkcja': path.resolve(__dirname, 'produkcja.html'),
        // Masownia — dwa tory pracy (przyprawy do pojemnika / załadunek
        // masownicy) i bramka partii wskazanych przez biuro
        'masowanie': path.resolve(__dirname, 'masowanie.html'),
        // Stanowisko magazynowe — kartony, wydanie, mroźnia (przyjęcie wkrótce)
        'magazyn': path.resolve(__dirname, 'magazyn.html'),
        // PROTRIMA — nowy interfejs biura (docs/protrima-ui); próba albo produkcja wg trybu
        'protrima': path.resolve(__dirname, 'protrima.html'),
        // PROTRIMA na telefon — sam podgląd, otwierana z przeglądarki
        'telefon': path.resolve(__dirname, 'telefon.html'),
      },
      output: {
        // Podział na paczki wg biblioteki.
        //
        // Powód jest sieciowy: `main` urósł do 1,18 MB po gzipie i na słabym
        // łączu biura schodził w 19% po 8 sekundach — MES nie wstawał wcale.
        // Mniejsze paczki z tego samego builda szły na tym samym łączu
        // w 0,000 s. Jedna wielka paczka to pojedynczy punkt awarii.
        //
        // WYDZIELAMY WYŁĄCZNIE BIBLIOTEKI, KTÓRE NIE DOTYKAJĄ REACTA.
        // Pierwsze podejście (2026-08-15) rozbiło też react / radix / charts
        // i wywróciło aplikację: „Cannot read properties of undefined
        // (reading 'useLayoutEffect')" — paczka `vendor` wykonywała się przed
        // paczką `react` i sięgała po niezainicjalizowany moduł. Wszystko,
        // co zależy od Reacta, MUSI zostać w jednej paczce.
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return
          if (id.includes('pdfjs-dist')) return 'pdfjs'
          if (id.includes('pdf-lib') || id.includes('@pdf-lib')) return 'pdflib'
          if (id.includes('html5-qrcode')) return 'qr'
          // Kody DataMatrix (18.12.2026) — osobno, żeby nie siedziały we wspólnej
          // paczce `vendor` aplikacji, które ich nie rysują (hala drukuje ZPL).
          if (id.includes('bwip-js')) return 'bwipjs'
          if (id.includes('@fontsource')) return 'fonts'
          return 'vendor'
        },
      },
    },
  },
  server: {
    port: 5173,
    host: '0.0.0.0',
    proxy: {
      '/api': {
        target: process.env.VITE_API_URL || 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
}))
