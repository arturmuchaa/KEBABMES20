import { Pencil } from 'lucide-react'
import { PasekAkcji } from '../../../ui/Akcje'
import { useApp } from '../../../shell/context'
import { kg, num, type Order } from '../../../data/model'
import { WyrobKomorki, WyrobNaglowki } from './WyrobPozycji'

/**
 * Pozycje: wiele wyrobów, receptur i gramatur w jednym zamówieniu — do odczytu.
 * Zmiany idą przez jeden edytor zamówienia (karta robocza, F2), nie przez osobną
 * edycję w tabeli: tam pilnujemy id pozycji, palet i wydań na WZ.
 */
export function LinesTab({ order }: { order: Order }) {
  const app = useApp()
  const editable = order.status === 'draft' || order.status === 'confirmed'
  const totalKg = order.lines.reduce((a, l) => a + l.qty * l.kgPerUnit, 0)
  const totalQty = order.lines.reduce((a, l) => a + l.qty, 0)

  return (
    <div className="dock-pad">
      <div className="sect-h">
        <h3>Pozycje zamówienia</h3>
        <span className="sub">{order.lines.length} poz. · {num(totalQty)} szt. · {kg(totalKg)}</span>
        <PasekAkcji akcje={[{ id: 'edit', label: 'Edytuj zamówienie', icon: <Pencil size={15} />, glowna: true, disabled: !editable,
          tip: editable ? 'Pozycje dodajesz i zmieniasz w edytorze zamówienia (F2)' : 'Edytować można szkic albo potwierdzone', run: () => app.editOrder(order.id) }]} />
      </div>
      <div className="box">
        <table className="tbl">
          <thead><tr>
            <WyrobNaglowki /><th className="num">Razem kg</th><th className="hide-m">Plan</th><th className="sd">Uwagi</th>
          </tr></thead>
          <tbody>
            {order.lines.map((l, i) => (
              <tr key={l.id} className={`row${i % 2 ? ' zebra' : ''}`}>
                <WyrobKomorki l={l} />
                <td className="num">{kg(l.qty * l.kgPerUnit)}</td>
                <td className="hide-m muted">{l.planNo ?? '—'}</td>
                <td className="ell muted sd" style={{ maxWidth: 260 }} title={l.note}>{l.note ?? ''}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td className="sd" /><td>Razem</td><td className="num">{num(totalQty)}</td><td /><td className="sd" /><td className="num">{kg(totalKg)}</td><td className="hide-m" /><td className="sd" /></tr></tfoot>
        </table>
      </div>
    </div>
  )
}
