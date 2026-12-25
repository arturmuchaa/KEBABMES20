import { useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { wzApi, WzDoc } from '@/lib/api'
import { WzDocumentView } from '@/components/wz/WzDocumentView'
import { drukuj } from '@/lib/print'
import { useTytulPdf } from '@/lib/tytulPdf'
import { PrintToolbar } from '@/components/print/PrintToolbar'

export function WzPrintPage() {
  const { id = '' } = useParams()
  const [sp] = useSearchParams()
  const isPdf = sp.get('pdf') === '1'
  const bezCen = sp.get('bez_cen') === '1'
  const [doc, setDoc] = useState<WzDoc | null>(null)

  useEffect(() => { wzApi.byId(id).then(setDoc) }, [id])
  useEffect(() => { if (doc && !isPdf) setTimeout(() => void drukuj({ rodzaj: doc.doc_series === 'WM' ? 'wm' : 'wz', tytul: `${doc.doc_series || 'WZ'} ${doc.number}` }), 300) }, [doc, isPdf])

  useTytulPdf(isPdf, doc?.number)

  if (!doc) return <div style={{ padding: 24 }}>Ładowanie…</div>
  return (
    <>
      <PrintToolbar powrot="/office/wz" />
      <WzDocumentView doc={doc} bezCen={bezCen} />
    </>
  )
}
