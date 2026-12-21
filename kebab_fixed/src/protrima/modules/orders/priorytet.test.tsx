// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'
import * as api from '@/lib/api'
import { PriorytetZnak, PriorytetWybor, PRIORYTETY } from './priorytet'

afterEach(cleanup)

describe('Priorytet zamówienia', () => {
  it('znak na liście: Wysoki / Najwyższy, przy normalnym nic', () => {
    const { container, rerender } = render(<PriorytetZnak n={0} />)
    expect(container.textContent).toBe('')
    rerender(<PriorytetZnak n={2} />)
    expect(screen.getByTestId('priorytet-znak').textContent).toBe('Najwyższy')
    rerender(<PriorytetZnak n={1} />)
    expect(screen.getByTestId('priorytet-znak').textContent).toBe('Wysoki')
    expect(PRIORYTETY).toEqual(['Normalny', 'Wysoki', 'Najwyższy'])
  })

  it('wybór zapisuje priorytet zamówienia', async () => {
    const spy = vi.spyOn(api.clientOrdersApi, 'ustawPriorytet').mockResolvedValue({ ok: true, priorytet: 2 })
    const onZmiana = vi.fn()
    render(<PriorytetWybor orderId="o1" n={0} onZmiana={onZmiana} />)
    fireEvent.change(screen.getByLabelText('Priorytet'), { target: { value: '2' } })
    await waitFor(() => expect(spy).toHaveBeenCalledWith('o1', 2))
    await waitFor(() => expect(onZmiana).toHaveBeenCalledWith(2))
  })
})
