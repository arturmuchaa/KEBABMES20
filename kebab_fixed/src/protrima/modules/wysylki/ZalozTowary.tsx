import { useEffect, useRef, useState } from 'react'
import { PackagePlus } from 'lucide-react'
import { Dialog } from '../../shell/context'
import { FlagIcon } from '../../ui/Glyphs'
import { fakturySubiektApi, towaryApi, type FakturaSubiekt, type Towar } from '@/lib/api'
import { StawkaVat } from '../inne-towary/TowarDialog'

/** „Nie ma takiego towaru w Subiekcie. Założyć?” Nazwa i VAT zostają przy towarze na następne faktury. */
export function ZalozTowaryDialog({ f, celKg, szt, onClose }: { f: FakturaSubiekt; celKg: number; szt?: Record<string, number>; onClose: () => void }) {
  const [towary, setTowary] = useState<Towar[] | null>(null)
  const [pola, setPola] = useState<Record<string, { nazwa: string; vat: number | null }>>({})
  const [blad, setBlad] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  useEffect(() => {
    towaryApi.list().then(l => {
      const t = l.filter(x => f.brakTowarow.includes(x.symbol))
      setTowary(t); setPola(Object.fromEntries(t.map(x => [x.id, { nazwa: x.nazwaFaktury || x.nazwa, vat: x.vat }])))
      if (!t.length) setBlad('Symbol towaru zmienił się w kartotece. Wystaw fakturę ponownie.')
    }).catch(e => setBlad(e instanceof Error ? e.message : 'Nie udało się pobrać towarów'))
  }, [f.brakTowarow])
  const gotowe = !!towary?.length && towary.every(t => pola[t.id]?.nazwa.trim() && pola[t.id]?.vat != null)
  const zaloz = async () => {
    if (!gotowe || lock.current) return
    lock.current = true; setBusy(true); setBlad(null)
    try { await fakturySubiektApi.zalozTowary(f.id, celKg, towary!.map(t => ({ id: t.id, nazwa: pola[t.id].nazwa.trim(), vat: pola[t.id].vat! })), szt); onClose() }
    catch (e) { setBlad(e instanceof Error ? e.message : 'Nie udało się'); lock.current = false; setBusy(false) }
  }
  const jeden = (towary?.length ?? 1) === 1
  return (
    <Dialog title={jeden ? 'Założyć towar w Subiekcie?' : 'Założyć towary w Subiekcie?'} icon={<PackagePlus size={20} />} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Nie zakładaj</button><button className="btn primary" disabled={!gotowe || busy} onClick={() => void zaloz()}>{busy ? 'Wysyłam…' : 'Załóż i wystaw fakturę'}</button></>}>
      <p>W Subiekcie nie ma {jeden ? 'tego towaru' : 'tych towarów'}. Powstanie {jeden ? 'nowa pozycja' : 'kilka nowych pozycji'} w kartotece, a potem faktura dla <b>{f.clientName}</b> z tymi samymi cenami.</p>
      {blad && <div className="note crit" role="alert"><FlagIcon level="crit" size={15} /><div>{blad}</div></div>}
      {towary?.map(t => { const ust = (z: Partial<{ nazwa: string; vat: number | null }>) => setPola(s => ({ ...s, [t.id]: { ...s[t.id], ...z } })); return (
        <div key={t.id} className="it-form it-zaloz">
          <label className="fld it-szer"><span className="label">Nazwa w Subiekcie i na fakturze</span><input className="field" maxLength={50} value={pola[t.id].nazwa} onChange={e => ust({ nazwa: e.target.value })} aria-label={`Nazwa w Subiekcie: ${t.nazwa}`} data-autofocus /></label>
          <StawkaVat vat={pola[t.id].vat} onZmiana={vat => ust({ vat })} opis={t.nazwa} />
          <p className="muted">Symbol <b>{t.symbol}</b>, jednostka <b>{t.jednostka}</b></p>
        </div>) })}
      <p className="muted">Program zapamięta nazwę i VAT przy tym towarze.</p>
    </Dialog>
  )
}
