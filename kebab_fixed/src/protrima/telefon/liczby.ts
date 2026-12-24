/** Liczba do jednego miejsca, tysiące zawsze z odstępem (4 600, nie 4600). */
export const fmt = (n: number) => { const [c, u] = String(Math.round(Math.abs(n) * 10) / 10).split('.'); return `${n < -0.04 ? '−' : ''}${c.replace(/\B(?=(\d{3})+$)/g, '\u00a0')}${u ? `,${u}` : ''}` }
