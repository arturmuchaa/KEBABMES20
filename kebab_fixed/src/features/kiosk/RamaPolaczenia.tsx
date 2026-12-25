import type { ReactNode } from 'react'
import { WifiOff } from 'lucide-react'
import { useServerOnline } from './useServerOnline'

/** Pełny ekran stanowiska z paskiem u góry, gdy nie ma połączenia z serwerem. Pasek
 *  zsuwa ekran w dół zamiast go zasłaniać — żaden przycisk nie znika. */
export function RamaPolaczenia({ children }: { children: ReactNode }) {
  const online = useServerOnline()
  return (
    <div style={{ height: '100vh', width: '100vw', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
      {!online && (
        <div role="alert" style={{ flex: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14,
          padding: '12px 20px', background: '#a3231a', color: '#fff', fontSize: 22, fontWeight: 700 }}>
          <WifiOff size={26} aria-hidden />
          Brak połączenia z serwerem. Poczekaj z zapisem, połączenie wróci samo.
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0, width: '100%', overflow: 'hidden' }}>{children}</div>
    </div>
  )
}
