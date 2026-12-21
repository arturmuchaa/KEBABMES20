import { Truck, Check } from 'lucide-react'
import { useApp } from '../../shell/context'
import { useApi } from '@/hooks/useApi'
import { useNaZywo } from '@/hooks/useNaZywo'
import { biuroApi, type ZaladunekAuta } from '@/lib/api'
import { num } from '../../data/model'
import { ile } from '../../data/tekst'

const BEZ_RUCHU_MIN = 30
const godz = (iso: string) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })
/** Godzina, a gdy nie dziś — z datą (kurs niezamknięty od wczoraj). */
const kiedy = (iso: string) => {
  const d = new Date(iso), t = new Date()
  return d.toDateString() === t.toDateString() ? godz(iso) : `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')} ${godz(iso)}`
}
const minOd = (iso: string) => Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000))
const czasTrwania = (min: number) => min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`

function Pasek({ tu, z, etykieta }: { tu: number; z: number; etykieta: string }) {
  const p = z > 0 ? Math.min(100, tu / z * 100) : 0
  return <span className="zl-pasek" role="progressbar" aria-label={etykieta} aria-valuemin={0} aria-valuemax={z} aria-valuenow={tu}><i style={{ width: `${p}%` }} /></span>
}

/**
 * Pulpit: auta, które się TERAZ ładują — postęp palet i kg, zamówienia i klienci.
 * Chowa się, gdy nic się nie ładuje; na żywo (useNaZywo), gdy Pulpit jest aktywny.
 */
export function ZaladunekNaZywo({ active }: { active: boolean }) {
  const res = useApi(() => biuroApi.zaladunekNaZywo())
  const stanLive = useNaZywo(['zaladunek'], res.refetch, { aktywny: active })
  const auta = res.data ?? []
  if (!auta.length) return null
  return (
    <section className="panel p-load" aria-label="Załadunek na żywo">
      <div className="panel-h"><h2>Załadunek na żywo</h2><span className="sub">{ile(auta.length, 'auto', 'auta', 'aut')} w trakcie · {stanLive === 'offline' ? <span data-tip="Brak połączenia na żywo z serwerem — połączenie wznawia się samo">odświeżane co minutę</span> : <span className="rs-live">na żywo</span>}</span></div>
      <div className="zl-auta">{auta.map(a => <Auto key={a.vehicleId} a={a} />)}</div>
    </section>
  )
}

function Auto({ a }: { a: ZaladunekAuta }) {
  const app = useApp()
  const bezRuchu = a.lastLoadedAt && minOd(a.lastLoadedAt) > BEZ_RUCHU_MIN
  // Kolejność załadunku ustawiona przy aucie (vehicle_loading_orders.position).
  const zam = [...a.orders].sort((x, y) => (x.position ?? 0) - (y.position ?? 0))
  return (
    <article className="zl-auto" aria-label={`Auto ${a.plate || a.name}`}>
      <header className="zl-h">
        <Truck size={18} aria-hidden /><b className="zl-auto-nazwa">{a.name}</b>
        {a.plate ? <b className="code zl-rej">{a.plate}</b> : <span className="zl-rej-brak">bez numeru rej.</span>}
        <span className="zl-od">{a.startedAt ? `ładuje od ${kiedy(a.startedAt)} (${czasTrwania(minOd(a.startedAt))})` : 'czeka na pierwszą paletę'}</span>
      </header>
      <div className="zl-suma">
        <Pasek tu={a.unitsLoaded} z={a.unitsToLoad} etykieta={`Palety auta ${a.plate || a.name}`} />
        <span className="zl-liczby"><b>{`${a.unitsLoaded} / ${a.unitsToLoad}`}</b> palet i kartonów · {num(a.kgLoaded)} / {num(a.kgToLoad)} kg</span>
      </div>
      <div className="zl-tab" role="table" aria-label={`Zamówienia auta ${a.plate || a.name}`}>
        <div className="zl-wiersz zl-nagl" role="row">
          <span role="columnheader">Kolejność</span><span role="columnheader">Klient</span><span role="columnheader">Zamówienie</span>
          <span role="columnheader">Załadowane</span><span role="columnheader" className="r">kg</span><span />
        </div>
        {zam.map((o, i) => {
          const inne = o.unitsOtherVehicles ?? 0
          const doZal = o.unitsTotal - o.unitsShippedBefore - inne
          return (
            <div key={o.orderId} className={`zl-wiersz${o.complete ? ' komplet' : ''}`} role="row" data-testid="zl-zamowienie" data-komplet={String(!!o.complete)}>
              <span className="zl-lp">{i + 1}.</span>
              <span className="zl-klient ell" title={o.clientName}>{o.clientShortName || o.clientName}</span>
              <button type="button" className="zl-nr ell" onClick={() => app.openOrder(o.orderId)}>{o.orderNo}</button>
              <span className="zl-postep"><Pasek tu={o.unitsHere} z={doZal} etykieta={`Palety ${o.orderNo}`} /><span className="zl-liczby">{`${o.unitsHere} / ${doZal}`}</span></span>
              <span className="zl-kg zl-liczby r">{num(o.kgHere)} / {num(o.kgTotal)} kg</span>
              {o.complete ? <Check size={17} className="ok-ink" aria-label="komplet" /> : <span className="zl-nic" />}
              {(o.unitsShippedBefore > 0 || inne > 0) && <span className="faint zl-wcz">{[
                o.unitsShippedBefore > 0 ? `+${o.unitsShippedBefore} wysłane wcześniej` : '', inne > 0 ? `+${inne} na innym aucie` : '',
              ].filter(Boolean).join(' · ')}</span>}
            </div>
          )
        })}
      </div>
      {a.lastLoadedAt && <footer className={`zl-stopka${bezRuchu ? ' faint' : ''}`}>{bezRuchu ? `bez ruchu od ${kiedy(a.lastLoadedAt)}` : `ostatnia paleta ${kiedy(a.lastLoadedAt)}`}</footer>}
    </article>
  )
}
