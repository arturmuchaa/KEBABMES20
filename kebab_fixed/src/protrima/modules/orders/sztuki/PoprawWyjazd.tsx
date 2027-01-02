import { useEffect, useRef, useState } from 'react'
import { Pencil } from 'lucide-react'
import { towaryApi, wyjazdySztukApi, type KebabDoDodania, type OknoPoprawki, type PartiaPoprawki, type PoprawkaWyjazdu, type Towar, type WyjazdSztuk } from '@/lib/api'
import { Dialog } from '../../../shell/context'
import { num } from '../../../data/model'
import { MiejsceRozladunku } from './MiejsceRozladunku'
import { FlagIcon } from '../../../ui/Glyphs'

const k = (z: PartiaPoprawki) => `${z.goods_id}|${z.pallet_id ?? ''}`
const sztuki = (t: string) => (/^\d{0,5}$/.test(t.trim()) ? Number(t || 0) : null)
const ilosc = (t: string) => { const s = t.trim().replace(',', '.'); return /^\d+(\.\d{1,3})?$/.test(s) ? Number(s) : null }
const klucz = (d: KebabDoDodania) => `${d.product_type_id}|${d.recipe_id}|${d.kg_per_unit}`
type WierszTowaru = { id: string; nazwa: string; jm: string; bylo: number; jest: string }

/**
 * Auto pojechało, a w programie jest inna firma, partia albo ilość (właściciel 2.01.2027). Biuro wpisuje, jak było naprawdę;
 * serwer poprawia stan, WM i HDI pod tymi samymi numerami.
 */
export function PoprawWyjazd({ w, onClose, onZapis }: { w: WyjazdSztuk; onClose: () => void; onZapis: (x: WyjazdSztuk) => void }) {
  const [okno, setOkno] = useState<OknoPoprawki | null>(null)
  const [wpisy, setWpisy] = useState<Record<string, Record<string, string>>>({})
  const [towary, setTowary] = useState<WierszTowaru[]>([])
  const [firma, setFirma] = useState('')
  const [rozladunek, setRozladunek] = useState('')
  const [dodane, setDodane] = useState<KebabDoDodania[]>([])
  const [kartoteka, setKartoteka] = useState<Towar[]>([])
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  useEffect(() => {
    let zywe = true
    wyjazdySztukApi.oknoPoprawki(w.id).then(o => { if (!zywe) return
      setOkno(o); setFirma(o.client_id ?? ''); setRozladunek(o.rozladunek ?? ''); setTowary(o.towary.map(t => ({ id: t.towar_id, nazwa: t.nazwa, jm: t.jednostka, bylo: t.ilosc, jest: String(t.ilosc).replace('.', ',') })))
    }).catch(e => { if (zywe) setBlad(e instanceof Error ? e.message : 'Nie udało się pobrać wyjazdu') })
    towaryApi.list().then(t => { if (zywe) setKartoteka(t) }).catch(() => {})
    return () => { zywe = false }
  }, [w.id])
  const pole = (pid: string, z: PartiaPoprawki) => wpisy[pid]?.[k(z)] ?? String(z.szt)
  const pozycje: Array<OknoPoprawki['pozycje'][number] & { nowy?: KebabDoDodania }> = [...(okno?.pozycje ?? []), ...dodane.map(d => ({ id: klucz(d), rodzaj: d.rodzaj, receptura: d.receptura, kg_per_unit: d.kg_per_unit, qty: 0, partie: d.partie, nowy: d }))]
  const poz = pozycje.map(p => {
    const partie = p.partie.map(z => ({ z, n: sztuki(pole(p.id, z)) }))
    return { p, partie, razem: partie.reduce((s, x) => s + (x.n ?? 0), 0), zle: partie.some(x => x.n === null || x.n > x.z.max), zmiana: partie.some(x => x.n !== x.z.szt) }
  })
  const tow = towary.map(t => ({ t, n: ilosc(t.jest) }))
  const zleTowary = tow.some(x => x.n === null), zmianaTowarow = tow.some(x => x.n !== x.t.bylo)
  const zmianaFirmy = !!okno?.client_id && firma !== okno.client_id
  const zmianaRozladunku = !!okno && rozladunek.trim() !== (okno.rozladunek ?? '')
  const dodanyBezSztuk = poz.some(x => x.p.nowy && !x.razem)
  const pusto = okno !== null && poz.every(x => !x.razem)
  const mozna = !!okno && !okno.przeszkoda && !busy && !pusto && !dodanyBezSztuk && !zleTowary && !poz.some(x => x.zle) && (zmianaFirmy || zmianaRozladunku || zmianaTowarow || poz.some(x => x.zmiana))
  const zapisz = async () => {
    if (!mozna || lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    const dto: PoprawkaWyjazdu = {
      ...(zmianaFirmy ? { client_id: firma } : {}), ...(zmianaRozladunku ? { rozladunek: rozladunek.trim() } : {}),
      pozycje: poz.map(x => ({ ...(x.p.nowy ? { id: '', nowy: { product_type_id: x.p.nowy.product_type_id, recipe_id: x.p.nowy.recipe_id, kg_per_unit: x.p.nowy.kg_per_unit } } : { id: x.p.id }), partie: x.partie.filter(y => y.n).map(y => ({ goods_id: y.z.goods_id, pallet_id: y.z.pallet_id, qty: y.n! })) })),
      towary: tow.filter(x => x.n).map(x => ({ towar_id: x.t.id, ilosc: x.t.jest.trim().replace(',', '.') })),
    }
    try { onZapis(await wyjazdySztukApi.popraw(w.id, dto)) }
    catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się zapisać'); lock.current = false; setBusy(false) }
  }
  const doDodania = kartoteka.filter(t => t.aktywny !== false && (!t.wlasciciel || t.wlasciciel === okno?.pula) && !towary.some(x => x.id === t.id))
  const kebabDoDodania = (okno?.mozna_dodac ?? []).filter(d => !dodane.some(x => klucz(x) === klucz(d)))
  const firmy = okno?.firmy ?? []
  const papiery = [w.dokumenty?.wm, w.dokumenty?.hdi && `HDI ${w.dokumenty.hdi}`].filter(Boolean).join(' i ')
  return (
    <Dialog wide title={`Popraw wyjazd: ${w.klient}`} icon={<Pencil size={19} />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Anuluj</button><button className="btn primary" disabled={!mozna} onClick={() => void zapisz()}>{busy ? 'Zapisuję…' : 'Zapisz poprawkę'}</button></>}>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      {okno?.przeszkoda && <div className="note warn"><FlagIcon level="warn" size={15} /><div>{okno.przeszkoda}</div></div>}
      {!okno && !blad && <p className="muted" role="status">Wczytuję…</p>}
      {okno && !okno.przeszkoda && <>
        <p className="muted">Wpisz, co naprawdę pojechało. Stan magazynu poprawi się sam{papiery && <>, a {papiery} zachowają numery. Potem wydrukuj je jeszcze raz</>}.</p>
        {firmy.length > 1 && <label className="fld"><span className="label">Firma na WM i HDI</span>
          <select className="field" value={firma} onChange={e => setFirma(e.target.value)}>{firmy.map(f => <option key={f.id} value={f.id}>{[f.nazwa, f.miasto, f.nip && `NIP ${f.nip}`].filter(Boolean).join(', ')}</option>)}</select></label>}
        {firmy.length > 0 && <MiejsceRozladunku firmy={firmy} clientId={firma} value={rozladunek} onChange={setRozladunek} />}
        {poz.map(({ p, partie, razem, zmiana }) => <section key={p.id} className="box ws-pop" aria-label={`${num(p.kg_per_unit)} kg ${p.receptura}`}>
          <div className="ws-pop-h"><h3>{num(p.kg_per_unit)} kg</h3><span>{p.rodzaj} {p.receptura}</span><b className={zmiana ? 'zm' : ''}>{zmiana && razem !== p.qty ? `${p.qty} → ${razem}` : razem} szt.</b>
            {p.nowy && <button type="button" className="btn sm ghost" onClick={() => { setDodane(s => s.filter(d => klucz(d) !== p.id)); setWpisy(({ [p.id]: _, ...s }) => s) }}>Usuń</button>}</div>
          <table className="tbl"><thead><tr><th>Partia</th><th>Skąd</th><th className="num">Było</th><th className="num">Pojechało</th></tr></thead>
            <tbody>{partie.map(({ z, n }) => { const zly = n === null || n > z.max; return <tr key={k(z)} className="row">
              <td><b>{z.partia || 'bez partii'}</b></td><td style={{ whiteSpace: 'normal' }}>{z.karton ? `karton ${z.karton}` : 'luzem'}{z.obcy && <div className="sub">zrobione dla: {z.obcy}</div>}</td>
              <td className="num">{z.szt || <span className="faint">0</span>}</td>
              <td className="num"><span className="wz-p-in ws-pop-in"><input className={`field num${zly ? ' invalid' : ''}`} inputMode="numeric" aria-invalid={zly} aria-label={`${num(p.kg_per_unit)} kg, partia ${z.partia}${z.karton && `, karton ${z.karton}`}`}
                value={pole(p.id, z)} onFocus={e => e.currentTarget.select()} onChange={e => { const v = e.target.value; setWpisy(s => ({ ...s, [p.id]: { ...s[p.id], [k(z)]: v } })) }} /><span className={zly ? 'crit-ink' : ''}>z {z.max} szt.</span></span></td></tr> })}</tbody></table></section>)}
        {kebabDoDodania.length > 0 && <select className="field ws-pop-dodaj" value="" aria-label="Dodaj kebab" onChange={e => { const d = kebabDoDodania[Number(e.target.value)]; if (d) setDodane(s => [...s, d]) }}>
          <option value="">Dodaj kebab, którego tu nie ma…</option>{kebabDoDodania.map((d, i) => <option key={klucz(d)} value={i}>{num(d.kg_per_unit)} kg {d.receptura}, {d.rodzaj}</option>)}</select>}
        {pusto && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>W wyjeździe musi zostać przynajmniej jedna sztuka kebabu.</div></div>}
        <section className="box ws-pop" aria-label="Towary w wyjeździe">
          <div className="ws-pop-h"><h3>Towary</h3>
            {doDodania.length > 0 && <select className="field" value="" aria-label="Dodaj towar" onChange={e => { const t = doDodania.find(x => x.id === e.target.value); if (t) setTowary(s => [...s, { id: t.id, nazwa: t.nazwa, jm: t.jednostka, bylo: 0, jest: '' }]) }}>
              <option value="">Dodaj towar…</option>{doDodania.map(t => <option key={t.id} value={t.id}>{t.nazwa}</option>)}</select>}</div>
          {tow.length > 0 && <table className="tbl"><thead><tr><th>Towar</th><th className="num">Było</th><th className="num">Pojechało</th></tr></thead><tbody>
            {tow.map(({ t, n }) => <tr key={t.id} className="row"><td style={{ whiteSpace: 'normal' }}><b>{t.nazwa}</b></td><td className="num">{t.bylo ? num(t.bylo) : <span className="faint">0</span>}</td>
              <td className="num"><span className="wz-p-in ws-pop-in"><input className={`field num${n === null ? ' invalid' : ''}`} inputMode="decimal" aria-invalid={n === null} aria-label={t.nazwa} value={t.jest} onFocus={e => e.currentTarget.select()}
                onChange={e => { const v = e.target.value; setTowary(s => s.map(x => (x.id === t.id ? { ...x, jest: v } : x))) }} /><span>{t.jm}</span></span></td></tr>)}</tbody></table>}
        </section>
        {poz.some(x => x.partie.some(y => y.z.karton && y.n !== null && y.n < y.z.szt)) && <p className="muted">Sztuki, które wracają z kartonu, będą na stanie luzem. Kartonu program nie zmienia.</p>}
      </>}
    </Dialog>
  )
}
