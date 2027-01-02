import React, { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Minus, Plus, Printer } from 'lucide-react'
import { useNaZywo } from '@/hooks/useNaZywo'
import { drukApi, type KomputerDruku, type WydrukZdalny } from '@/lib/api'
import { doZlecenia } from '@/lib/druk/zdalny'
import { ile } from '../data/tekst'
import type { PapierKursu } from '../modules/wysylki/kurs'
import { Dialog } from '../shell/context'
import { Kolko } from '../ui/Praca'

const KLUCZ = 'druk.komputer', MAKS_KOPII = 10, CO_ILE_MS = 3000, SZUKAM_MS = 6000
const numerPaczki = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
const pamietany = () => { try { return localStorage.getItem(KLUCZ) } catch { return null } }
const tekst = (e: unknown) => (e instanceof Error ? e.message : 'Nie udało się. Spróbuj jeszcze raz')
const nazwa = (k: KomputerDruku) => (k.subiekt ? 'Komputer z Subiektem' : k.id)
const STAN: Record<WydrukZdalny['stan'], string> = { czeka: 'Czeka na komputer', drukuje: 'Drukuje się', wydrukowane: 'Wysłane do drukarki', blad: 'Nie wydrukowano',
  niepewne: 'Nie wiadomo, czy papier wyszedł. Sprawdź przy drukarce', wygaslo: 'Komputer nie odebrał, nic nie wyszło', anulowane: 'Anulowane' }
const KONIEC: WydrukZdalny['stan'][] = ['wydrukowane', 'blad', 'niepewne', 'wygaslo', 'anulowane']

/** Zaznaczone dokumenty na drukarkę w biurze: wybór komputera z otwartą PROTRIMĄ, kopie, potem stan każdego dokumentu. */
export function DrukujWBiurze({ papiery, onClose }: { papiery: PapierKursu[]; onClose: () => void }) {
  const [lista, setLista] = useState<KomputerDruku[]>([]), [szukam, setSzukam] = useState(true), [wybor, setWybor] = useState(pamietany)
  const [kopie, setKopie] = useState<Record<string, number>>({}), [wydruki, setWydruki] = useState<WydrukZdalny[] | null>(null)
  const [blad, setBlad] = useState(''), [zajete, setZajete] = useState(false)
  // Jeden numer na całe okno: druga próba po zerwanym połączeniu nie drukuje drugi raz.
  const paczka = useRef(numerPaczki())
  useEffect(() => {
    if (wydruki) return
    let zywe = true
    const pytaj = () => drukApi.komputery().then(k => { if (zywe) { setLista(k); if (k.length) setSzukam(false) } }, e => { if (zywe) setBlad(tekst(e)) })
    void pytaj()
    const t = setInterval(pytaj, CO_ILE_MS), koniec = setTimeout(() => setSzukam(false), SZUKAM_MS)
    return () => { zywe = false; clearInterval(t); clearTimeout(koniec) }
  }, [!!wydruki]) // eslint-disable-line react-hooks/exhaustive-deps
  const wTrakcie = !!wydruki?.some(w => !KONIEC.includes(w.stan))
  const odswiez = () => drukApi.paczka(paczka.current).then(setWydruki, () => {})
  useNaZywo(['druk'], () => void odswiez(), { aktywny: !!wydruki, zapasMs: wTrakcie ? CO_ILE_MS : 15_000 })

  const gotowe = lista.filter(k => k.drukarka), wybrany = gotowe.find(k => k.id === wybor) ?? gotowe[0]
  const ileKopii = (p: PapierKursu) => kopie[p.key] ?? p.kopie ?? 1
  const zmien = (p: PapierKursu, o: number) => setKopie(k => ({ ...k, [p.key]: Math.min(MAKS_KOPII, Math.max(1, ileKopii(p) + o)) }))
  const akcja = async (f: () => Promise<unknown>) => { setBlad(''); setZajete(true); try { await f() } catch (e) { setBlad(tekst(e)) } finally { setZajete(false) } }
  const drukuj = () => akcja(async () => {
    setWydruki(await drukApi.zlec({ komputerId: wybrany!.id, paczka: paczka.current, dokumenty: papiery.map(p => ({ ...doZlecenia(p), kopie: ileKopii(p) })) }))
    try { localStorage.setItem(KLUCZ, wybrany!.id) } catch { /* prywatne okno */ }
  })
  const poAkcji = (f: () => Promise<unknown>) => akcja(async () => { await f(); await odswiez() })

  return <Dialog title="Drukuj w biurze" icon={<Printer size={20} />} onClose={onClose} footer={wydruki
    ? <>{wydruki.some(w => w.stan === 'czeka') && <button type="button" className="btn" disabled={zajete} onClick={() => void poAkcji(() => drukApi.anuluj(paczka.current))}>Anuluj druk</button>}
      <button type="button" className="btn primary" onClick={onClose}>{wTrakcie ? 'Zamknij, niech drukuje' : 'Gotowe'}</button></>
    : <><button type="button" className="btn" onClick={onClose}>Wróć</button>
      <button type="button" className="btn primary" disabled={zajete || !wybrany} onClick={() => void drukuj()}>{zajete && <Kolko maly />}Drukuj {ile(papiery.length, 'dokument', 'dokumenty', 'dokumentów')}</button></>}>
    {blad && <div className="t-blad" role="alert">{blad}</div>}
    {wydruki ? <><p className="t-dr-gdzie">{wydruki[0]?.komputer}</p>
      <ul className="t-dr" aria-live="polite">{wydruki.map(w => <li key={w.id} className={w.stan}><span className="ik" aria-hidden="true">{w.stan === 'wydrukowane' ? <Check size={18} /> : KONIEC.includes(w.stan) ? <AlertTriangle size={18} /> : <Kolko maly />}</span>
        <span><b>{w.tytul}</b><small>{STAN[w.stan]}</small>{w.powod && <small>{w.powod}</small>}</span>
        {['blad', 'niepewne', 'wygaslo', 'anulowane'].includes(w.stan) && <span className="ak">{w.stan === 'niepewne' && <button type="button" className="btn" disabled={zajete} aria-label={`Papier wyszedł, ${w.tytul}`} onClick={() => void poAkcji(() => drukApi.wyszlo(w.id))}>Papier wyszedł</button>}
          <button type="button" className="btn" disabled={zajete} aria-label={`Drukuj jeszcze raz, ${w.tytul}`} onClick={() => void poAkcji(() => drukApi.ponow(w.id))}>Drukuj jeszcze raz</button></span>}</li>)}</ul></>
    : <><fieldset className="t-dr-k"><legend>Komputer</legend>
      {lista.map(k => <label key={k.id} className={k.drukarka ? '' : 'nie'}><input type="radio" name="druk-komputer" checked={k.id === wybrany?.id} disabled={!k.drukarka} onChange={() => setWybor(k.id)} />
        <span><b>{nazwa(k)}</b><small>{k.drukarka || 'nie drukował jeszcze dokumentów z PROTRIMY'}</small><small>{[k.subiekt && k.id, k.kto && `konto: ${k.kto}`].filter(Boolean).join(', ')}</small></span></label>)}
      {!lista.length && (szukam ? <p className="t-dr-brak"><Kolko maly />Szukam komputerów w biurze…</p> : <p className="t-dr-brak">Żaden komputer teraz nie odpowiada. Włącz PROTRIMĘ na komputerze w biurze i zaloguj się, a pojawi się tutaj sam.</p>)}</fieldset>
      <p className="t-dr-n" aria-hidden="true"><span>Dokument</span><span>Kopie</span></p>
      <ul className="t-dr-d" aria-label="Dokumenty i kopie">{papiery.map(p => { const n = doZlecenia(p).tytul; return <li key={p.key}><b>{n}</b>
        <span className="t-kopie"><button type="button" aria-label={`Mniej kopii, ${n}`} disabled={ileKopii(p) <= 1} onClick={() => zmien(p, -1)}><Minus size={18} /></button>
          <output aria-label={`Kopie, ${n}`}>{ileKopii(p)}</output><button type="button" aria-label={`Więcej kopii, ${n}`} disabled={ileKopii(p) >= MAKS_KOPII} onClick={() => zmien(p, 1)}><Plus size={18} /></button></span></li> })}</ul></>}
  </Dialog>
}
