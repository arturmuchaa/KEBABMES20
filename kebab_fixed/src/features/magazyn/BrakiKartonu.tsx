/**
 * Karton, z którego biuro ujęło sztuki — co magazyn ma wiedzieć i zrobić.
 * Na karcie kartonu zajmuje miejsce ważenia: stare ważenie jest już nieważne.
 */
import type { UjecieKartonu } from '@/lib/api'
import { brakSztuk, kiedyKto, oSztuk, podsumujUjecia } from './ujecia'
import { kgPl } from './wazenieMrozni'

export function NaglowekBrakow({ ujecia }: { ujecia: UjecieKartonu[] }) {
  const s = podsumujUjecia(ujecia)
  return (
    <section data-testid="braki-kartonu" className="shrink-0 rounded-2xl px-7 py-5"
      style={{ background: 'var(--ambSoft)', border: '4px solid var(--amb)' }}>
      <div className="text-[44px] font-extrabold leading-none" style={{ color: '#92400e' }}>
        {s.brakuje ? `BRAKUJE ${brakSztuk(s.szt)}` : `KARTON ZMNIEJSZONY O ${oSztuk(s.szt)}`}
      </div>
      {s.pokaz.map(u => (
        <div key={u.id} className="mt-3">
          <div className="text-[28px] font-extrabold leading-tight">{u.qty} × {kgPl(u.kgPerUnit, 3)} kg {u.recipeName}
            {u.packagingName ? <span className="text-[20px] font-bold" style={{ color: 'var(--mut)' }}> tuleja {u.packagingName}</span> : null}</div>
          <div className="text-[18px]" style={{ color: 'var(--mut)' }}>{kiedyKto(u)}</div>
        </div>
      ))}
    </section>
  )
}

export function KrokiKartonu({ ujecia, qty, netKg, nowaKartka }: { ujecia: UjecieKartonu[]; qty: number; netKg: number; nowaKartka?: boolean }) {
  const s = podsumujUjecia(ujecia)
  const wyjmij = ['Wyjmij ujęte sztuki', 'jeśli jeszcze leżą w kartonie']
  const kroki = s.brakuje
    ? [wyjmij, ['Dołóż dorobione', s.pokaz.map(u => `${u.qty} × ${kgPl(u.kgPerUnit, 3)} kg`).join(', ')], ['Zważ karton', `znów ${qty} szt., ${kgPl(netKg)} kg netto`]]
    : [wyjmij, ['Naklej nową kartkę z biura', nowaKartka ? 'biuro jeszcze jej nie wydrukowało' : `wydrukowana, ma być na niej ${qty} szt.`], ['Zważ karton', `ma być ${qty} szt., ${kgPl(netKg)} kg netto`]]
  return (
    <ol className="flex shrink-0 gap-3">
      {kroki.map(([t, d], i) => {
        const czeka = i === 1 && !s.brakuje && nowaKartka
        return (
          <li key={t} className="flex flex-1 items-center gap-4 rounded-2xl px-5 py-4" style={{ background: czeka ? 'var(--ambSoft)' : 'var(--panel)', border: `1px solid ${czeka ? 'var(--amb)' : 'var(--line)'}` }}>
            <span className="grid shrink-0 place-items-center rounded-full text-[22px] font-extrabold text-white" style={{ width: 44, height: 44, background: 'var(--accent)' }}>{i + 1}</span>
            <span><span className="block text-[20px] font-extrabold leading-tight">{t}</span><span className="mt-0.5 block text-[16px]" style={{ color: czeka ? '#92400e' : 'var(--mut)', fontWeight: czeka ? 700 : 400 }}>{d}</span></span>
          </li>
        )
      })}
    </ol>
  )
}

export function BrakiKartonu(p: { ujecia: UjecieKartonu[]; qty: number; netKg: number; nowaKartka?: boolean }) {
  return <><NaglowekBrakow ujecia={p.ujecia} /><KrokiKartonu {...p} /></>
}
