/**
 * magazyn.tsx — samodzielny entry dla Tauri „Magazyn HMI".
 *
 * Czwarte stanowisko hali. Rama i motyw jak w rozbiorze, produkcji i masowni:
 * ludzie chodzą między stanowiskami i nie mają się uczyć drugiego wyglądu.
 *
 * BEZ ROUTERA i bez stron biura — do bundla wchodzi tylko łańcuch
 * MagazynHmiPage + features/magazyn/* + lib/api + features/auth.
 *
 * Backend: ten sam serwer co główna aplikacja MES.
 */
import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import { ErrorBoundary, installGlobalErrorLogger } from '@/components/ErrorBoundary'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AuthProvider } from '@/features/auth/AuthContext'
import { MagazynHmiPage } from '@/pages/tablet/MagazynHmiPage'
import { KioskGuards, SplashGate, dropServiceWorker } from '@/features/kiosk/KioskFrame'
import { RamaPolaczenia } from '@/features/kiosk/RamaPolaczenia'
import { wylaczPodpowiedziPrzegladarki } from '@/lib/bezPodpowiedzi'

// Wstrzykiwane przez Vite z pliku conf tego kiosku (vite.config.ts).
declare const __MAGAZYN_VERSION__: string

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
            <SplashGate department="magazyn" label="Magazyn" channel="magazyn" version={__MAGAZYN_VERSION__}>
              <MagazynHmiPage />
            </SplashGate>
          </RamaPolaczenia>
        </TooltipProvider>
      </AuthProvider>
    </ErrorBoundary>
  </React.StrictMode>
)
