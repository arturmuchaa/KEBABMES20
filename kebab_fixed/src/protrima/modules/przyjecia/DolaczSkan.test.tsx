// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import React from 'react'
import { AppCtx, type AppApi } from '../../shell/context'

const h = vi.hoisted(() => ({ attach: vi.fn() }))
vi.mock('@/lib/api', async orig => ({ ...(await orig() as object), receptionsApi: { attachHdiScan: h.attach } }))
import { DolaczSkan } from './DolaczSkan'

describe('Dołączanie skanu HDI do zapisanego przyjęcia', () => {
  afterEach(() => { cleanup(); h.attach.mockReset() })
  const mount = (onDone: () => void) => render(<AppCtx.Provider value={{ toast: vi.fn() } as unknown as AppApi}><DolaczSkan receptionId="r1" nr="8/12" onDone={onDone} /></AppCtx.Provider>)
  const wybierz = (p: File) => fireEvent.change(screen.getByLabelText('Plik ze skanem HDI, przyjęcie 8/12'), { target: { files: [p] } })
  const plik = new File(['x'], 'skan.pdf', { type: 'application/pdf' })

  it('wysyła plik do tego przyjęcia bez odczytywania treści', async () => {
    h.attach.mockResolvedValue(undefined); const gotowe = vi.fn(); mount(gotowe); wybierz(plik)
    await waitFor(() => expect(gotowe).toHaveBeenCalled()); expect(h.attach).toHaveBeenCalledWith('r1', plik)
  })
  it('błąd zostaje na ekranie', async () => {
    h.attach.mockRejectedValue(new Error('Nie udało się zapisać skanu na serwerze')); const gotowe = vi.fn(); mount(gotowe); wybierz(plik)
    expect((await screen.findByRole('alert')).textContent).toContain('Nie udało się zapisać skanu'); expect(gotowe).not.toHaveBeenCalled()
  })
})
