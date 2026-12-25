/**
 * masowanie.tsx — samodzielny entry dla Tauri „Masowanie HMI".
 *
 * Trzecie stanowisko hali. Rama i motyw jak w kiosku rozbioru i produkcji;
 * zasady pracy z prototypu 0.9: dwa tory (przyprawy do pojemnika / załadunek
 * masownicy) i bramka partii wskazanych przez biuro.
 *
 * Backend: ten sam serwer co główna aplikacja MES.
 */
import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import { ErrorBoundary, installGlobalErrorLogger } from '@/components/ErrorBoundary'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AuthProvider } from '@/features/auth/AuthContext'
import { MasowanieHmiPage } from '@/pages/tablet/MasowanieHmiPage'
import { KioskGuards, SplashGate, dropServiceWorker } from '@/features/kiosk/KioskFrame'
import { RamaPolaczenia } from '@/features/kiosk/RamaPolaczenia'
import { wylaczPodpowiedziPrzegladarki } from '@/lib/bezPodpowiedzi'

// Wstrzykiwane przez Vite z pliku conf tego kiosku (vite.config.ts).
declare const __MASOWANIE_VERSION__: string

installGlobalErrorLogger()
// Bez podpowiedzi przeglądarki w polach (właściciel 27.11.2026: zapamiętane sztuki wklepywały się same).
wylaczPodpowiedziPrzegladarki()
dropServiceWorker()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <AuthProvider>
        <TooltipProvider>
          <KioskGuards />
          {/* Rama na cały ekran — dzieci używają h-full/w-full */}
          <RamaPolaczenia>
            <SplashGate department="masowanie" label="Masowanie" channel="masowanie" version={__MASOWANIE_VERSION__}>
              <MasowanieHmiPage />
            </SplashGate>
          </RamaPolaczenia>
        </TooltipProvider>
      </AuthProvider>
    </ErrorBoundary>
  </React.StrictMode>
)
