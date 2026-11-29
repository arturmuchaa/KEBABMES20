import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createLive } from './live'

/** Na żywo (spec 2026-11-29): jedno połączenie SSE przez fetch (nagłówek Bearer), tematy, wznawianie. */
function strumienTestowy() {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(c) { ctrl = c } })
  const enc = new TextEncoder()
  return { body, wyslij: (s: string) => ctrl.enqueue(enc.encode(s)), zamknij: () => ctrl.close() }
}
const tick = () => new Promise(r => setTimeout(r, 0))

let strumienie: ReturnType<typeof strumienTestowy>[]
let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  strumienie = []
  fetchMock = vi.fn(async (_url: string, _init: RequestInit) => {
    const s = strumienTestowy(); strumienie.push(s)
    return new Response(s.body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
  })
})
afterEach(() => vi.useRealTimers())
const nowy = () => createLive({ url: 'http://x/api/live/zmiany', token: () => 'T', fetch: fetchMock as unknown as typeof fetch })

describe('live', () => {
  it('łączy się przy pierwszym subskrybencie, z nagłówkiem Bearer; rozłącza przy ostatnim', async () => {
    const l = nowy()
    expect(fetchMock).not.toHaveBeenCalled()
    const off = l.subscribe('rozbior', () => {})
    await tick()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer T')
    off()
    expect(init.signal?.aborted).toBe(true)
  })

  it('doręcza temat tylko jego subskrybentom; stan „online” po powitaniu', async () => {
    const l = nowy()
    const rozbior = vi.fn(), zal = vi.fn(), stany: string[] = []
    l.onStan(s => stany.push(s))
    l.subscribe('rozbior', rozbior); l.subscribe('zaladunek', zal)
    await tick()
    strumienie[0].wyslij('retry: 2000\nevent: hello\ndata: ok\n\n: ping\n\ndata: rozb')
    strumienie[0].wyslij('ior\n\n')
    await tick(); await tick()
    expect(rozbior).toHaveBeenCalledTimes(1)
    expect(zal).not.toHaveBeenCalled()
    expect(l.stan()).toBe('online')
    expect(stany).toContain('online')
  })

  it('po zerwaniu: „offline”, wznowienie po 1 s, po powitaniu sygnał do wszystkich (nadrobić przerwę)', async () => {
    const l = nowy()
    const rozbior = vi.fn(), zal = vi.fn()
    l.subscribe('rozbior', rozbior); l.subscribe('zaladunek', zal)
    await tick()
    strumienie[0].wyslij('event: hello\ndata: ok\n\n'); await tick()
    strumienie[0].zamknij(); await tick(); await tick()
    expect(l.stan()).toBe('offline')
    await vi.advanceTimersByTimeAsync(1100)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    strumienie[1].wyslij('event: hello\ndata: ok\n\n'); await tick(); await tick()
    expect(rozbior).toHaveBeenCalledTimes(1)
    expect(zal).toHaveBeenCalledTimes(1)
  })

  it('„*” z serwera = odśwież wszystkie tematy', async () => {
    const l = nowy()
    const rozbior = vi.fn()
    l.subscribe('rozbior', rozbior); await tick()
    strumienie[0].wyslij('event: hello\ndata: ok\n\ndata: *\n\n'); await tick(); await tick()
    expect(rozbior).toHaveBeenCalledTimes(1)
  })

  it('błąd serwera (np. 401): ponowna próba z rosnącą przerwą', async () => {
    fetchMock.mockResolvedValueOnce(new Response('x', { status: 401 }))
    const l = nowy()
    l.subscribe('rozbior', () => {}); await tick(); await tick()
    expect(l.stan()).toBe('offline')
    await vi.advanceTimersByTimeAsync(1100)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
  it('serwer zamknął długie połączenie (odnowienie co 5 min / restart): łączy od razu, bez „offline”', async () => {
    const l = nowy()
    const stany: string[] = []
    l.onStan(s => stany.push(s))
    l.subscribe('rozbior', () => {}); await tick()
    strumienie[0].wyslij('event: hello\ndata: ok\n\n'); await tick()
    await vi.advanceTimersByTimeAsync(10_000)
    stany.length = 0
    strumienie[0].zamknij(); await tick(); await tick(); await tick()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(stany).not.toContain('offline')
  })
})
