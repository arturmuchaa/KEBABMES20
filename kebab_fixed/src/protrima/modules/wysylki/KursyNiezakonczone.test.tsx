// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor, act } from '@testing-library/react'
import React from 'react'

const biuro = vi.hoisted(() => ({ kursyOtwarte: vi.fn() }))
vi.mock('@/lib/api', async (orig) => ({ ...(await orig() as object), biuroApi: biuro }))
const kanal = vi.hoisted(() => ({ l: null as unknown as ReturnType<typeof import('@/lib/liveFake').fakeLive> }))
vi.mock('@/lib/live', async () => { const { fakeLive } = await import('@/lib/liveFake'); kanal.l = fakeLive(); return { live: kanal.l } })
import { KursyNiezakonczone } from './KursyNiezakonczone'

beforeEach(() => { biuro.kursyOtwarte.mockReset(); biuro.kursyOtwarte.mockResolvedValue([]); kanal.l?.reset() })
afterEach(cleanup)

describe('Kursy niezakończone — na żywo', () => {
  it('zmiana załadunku albo zamówień → lista pobrana od razu', async () => {
    render(<KursyNiezakonczone />)
    await waitFor(() => expect(biuro.kursyOtwarte).toHaveBeenCalledTimes(1))
    act(() => kanal.l.emit('zaladunek'))
    await waitFor(() => expect(biuro.kursyOtwarte).toHaveBeenCalledTimes(2))
    expect(kanal.l.ile('zamowienia')).toBe(1)
  })
})
