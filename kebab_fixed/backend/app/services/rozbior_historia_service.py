"""Historia rozbioru: cena 1 kg mięsa i wydajność — dzień po dniu, okresy, dostawcy, stanowiska.

Zasady kilogramów są te same co w `deboning_service.deboning_stats` (dzień = dzień
POBRANIA w Polsce, uboczne w dniu ważenia palety, partia ważona zbiorczo nie liczy
ubocznych z wpisów). Tu wszystko liczy się z JEDNEGO pobrania danych dla całego
zakresu, bo pulpit odświeża się przy każdym ważeniu — trzydzieści pełnych raportów
dziennie na raz byłoby za ciężkie. Zgodność z raportem pilnują testy.

Cena 1 kg mięsa = (ćwiartka + robocizna rozbioru) / mięso, tylko z partii ze znaną
ceną. Pieniędzy ze sprzedaży grzbietów i kości NIE odejmujemy (raport dnia odejmuje):
sprzedaż przychodzi później i dotyczy całej partii, więc jeden dzień wychodziłby
sztucznie tani, a miesiące nie dałyby się porównać.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
from typing import Any, Dict, Iterable, List, Optional, Tuple

from fastapi import HTTPException

from app.db import query_all

DNI_W_HISTORII = 25
DWA_TYGODNIE = 14
MIESIECY_WSTECZ = 3
MIN_PARTIA_KG = 500


def _f(v: Any) -> float:
    return float(v or 0)


_WPISY = """
    SELECT (d.created_at AT TIME ZONE 'Europe/Warsaw')::date AS dzien,
           COALESCE(d.raw_batch_no, '—') AS partia,
           COALESCE(d.worker_id, d.worker_name, '—') AS stanowisko,
           COALESCE(d.meat_type, 'zs') AS typ,
           SUM(COALESCE(d.kg_quarter, 0)) AS q,
           SUM(COALESCE(d.kg_meat, 0)) AS m,
           SUM(COALESCE(d.kg_quarter, 0)) * MAX(COALESCE(w.rate_per_kg, 0)) AS robocizna,
           CASE WHEN bool_or(b.backs_kg IS NOT NULL) THEN 0 ELSE SUM(COALESCE(d.kg_backs, 0)) END AS grzbiety,
           CASE WHEN bool_or(b.bones_kg IS NOT NULL) THEN 0 ELSE SUM(COALESCE(d.kg_bones, 0)) END AS kosci
      FROM deboning_entries d
      LEFT JOIN workers w ON w.id = d.worker_id
      LEFT JOIN batch_byproducts b ON b.raw_batch_no = d.raw_batch_no
     WHERE COALESCE(d.status, 'complete') = 'complete' AND {warunek}
     GROUP BY 1, 2, 3, 4
"""

# Każda paleta liczy się w dniu swojego ważenia; frakcja bez palet — w dniu znacznika.
_UBOCZNE = """
    WITH pal AS (
        SELECT b.raw_batch_no AS partia, 'grzbiety' AS co,
               COALESCE((p->>'weighedAt')::timestamptz, b.backs_at, b.finished_at) AS at,
               COALESCE((p->>'net')::numeric, 0) AS kg
          FROM batch_byproducts b CROSS JOIN LATERAL jsonb_array_elements(b.backs_pallets) p
         WHERE jsonb_array_length(COALESCE(b.backs_pallets, '[]'::jsonb)) > 0
        UNION ALL
        SELECT b.raw_batch_no, 'kosci',
               COALESCE((p->>'weighedAt')::timestamptz, b.bones_at, b.finished_at),
               COALESCE((p->>'net')::numeric, 0)
          FROM batch_byproducts b CROSS JOIN LATERAL jsonb_array_elements(b.bones_pallets) p
         WHERE jsonb_array_length(COALESCE(b.bones_pallets, '[]'::jsonb)) > 0
        UNION ALL
        SELECT b.raw_batch_no, 'grzbiety', COALESCE(b.backs_at, b.finished_at), b.backs_kg
          FROM batch_byproducts b
         WHERE jsonb_array_length(COALESCE(b.backs_pallets, '[]'::jsonb)) = 0 AND b.backs_kg IS NOT NULL
        UNION ALL
        SELECT b.raw_batch_no, 'kosci', COALESCE(b.bones_at, b.finished_at), b.bones_kg
          FROM batch_byproducts b
         WHERE jsonb_array_length(COALESCE(b.bones_pallets, '[]'::jsonb)) = 0 AND b.bones_kg IS NOT NULL
    )
    SELECT (at AT TIME ZONE 'Europe/Warsaw')::date AS dzien, COALESCE(partia, '—') AS partia, co, SUM(kg) AS kg
      FROM pal
     WHERE at IS NOT NULL AND (at AT TIME ZONE 'Europe/Warsaw')::date BETWEEN %s AND %s
     GROUP BY 1, 2, 3
"""


def _partie(numery: Iterable[str]) -> Tuple[Dict[str, float], Dict[str, str]]:
    ceny: Dict[str, float] = {}
    dostawcy: Dict[str, str] = {}
    for r in query_all(
        "SELECT rb.internal_batch_no AS nr, rb.price_per_kg AS cena, "
        "       COALESCE(NULLIF(s.display_name, ''), rb.supplier_name) AS dostawca "
        "  FROM raw_batches rb LEFT JOIN suppliers s ON s.id = rb.supplier_id "
        " WHERE rb.internal_batch_no = ANY(%s)", (list(numery) or [""],),
    ):
        dostawcy[r["nr"]] = r["dostawca"] or ""
        if r["cena"] is not None:
            ceny[r["nr"]] = float(r["cena"])
    return ceny, dostawcy


def _rozlicz(wpisy: List[Dict], uboczne: List[Dict], ceny: Dict[str, float]) -> Dict[str, Any]:
    """Kilogramy, procenty i ceny dowolnego wycinka (dzień, okres, partia, dostawca)."""
    partie: Dict[str, List[float]] = defaultdict(lambda: [0.0, 0.0, 0.0])
    grzbiety = kosci = 0.0
    for w in wpisy:
        p = partie[w["partia"]]
        p[0] += _f(w["q"])
        p[1] += _f(w["m"])
        p[2] += _f(w["robocizna"])
        grzbiety += _f(w["grzbiety"])
        kosci += _f(w["kosci"])
    for u in uboczne:
        if u["co"] == "grzbiety":
            grzbiety += _f(u["kg"])
        else:
            kosci += _f(u["kg"])
    q = sum(p[0] for p in partie.values())
    m = sum(p[1] for p in partie.values())
    q_cena = sum(p[0] for nr, p in partie.items() if nr in ceny)
    wartosc = sum(p[0] * ceny[nr] for nr, p in partie.items() if nr in ceny)
    z_miesem = [(nr, p) for nr, p in partie.items() if nr in ceny and p[1] > 0]
    m_cena = sum(p[1] for _, p in z_miesem)
    brak = q - m - grzbiety - kosci
    proc = lambda v: round(v / q * 100, 1) if q else None
    return {
        "kgQuarter": round(q, 1), "kgMeat": round(m, 1),
        "kgBacks": round(grzbiety, 1), "kgBones": round(kosci, 1),
        # Dodatnie = brakuje na wadze, ujemne = nadwyżka nad wagę z dokumentu dostawcy.
        "missingKg": round(brak, 1),
        "avgYield": proc(m), "backsPct": proc(grzbiety), "bonesPct": proc(kosci), "missingPct": proc(brak),
        "pricePerKg": round(wartosc / q_cena, 4) if q_cena else None,
        "meatCostPerKg": round(sum(p[0] * ceny[nr] + p[2] for nr, p in z_miesem) / m_cena, 4) if m_cena else None,
        "kgBezCeny": round(q - q_cena, 1),
    }


def _miesiac(d: date, wstecz: int) -> Tuple[date, date]:
    y, m = d.year, d.month - wstecz
    while m < 1:
        y, m = y - 1, m + 12
    start = date(y, m, 1)
    nast = date(y + (m == 12), m % 12 + 1, 1)
    return start, min(d, nast - timedelta(days=1))


def _odchylenia(wpisy: List[Dict]) -> Dict[str, float]:
    """Kg mięsa więcej/mniej, niż dałaby średnia TYCH SAMYCH partii.

    Osobno z/s i b/s: bez skóry daje ~50–55%, więc wspólna średnia karałaby
    stanowisko, któremu kazano robić b/s.
    """
    sr: Dict[Tuple[str, str], List[float]] = defaultdict(lambda: [0.0, 0.0])
    for w in wpisy:
        s = sr[(w["partia"], w["typ"])]
        s[0] += _f(w["q"])
        s[1] += _f(w["m"])
    out: Dict[str, float] = defaultdict(float)
    for w in wpisy:
        s = sr[(w["partia"], w["typ"])]
        if s[0] > 0:
            out[w["stanowisko"]] += _f(w["m"]) - _f(w["q"]) * s[1] / s[0]
    return out


def historia(date_from: str, date_to: str) -> Dict[str, Any]:
    try:
        od, do = date.fromisoformat(date_from[:10]), date.fromisoformat(date_to[:10])
    except ValueError:
        raise HTTPException(400, "Nieprawidłowa data")
    if od > do:
        raise HTTPException(400, "Data „od” jest późniejsza niż „do”")

    # Dwudziesty piąty dzień pracy wstecz — po świętach bywa dalej niż miesiąc.
    dni_przed = [r["d"] for r in query_all(
        "SELECT DISTINCT (created_at AT TIME ZONE 'Europe/Warsaw')::date AS d FROM deboning_entries "
        " WHERE COALESCE(status, 'complete') = 'complete' "
        "   AND (created_at AT TIME ZONE 'Europe/Warsaw')::date < %s ORDER BY d DESC LIMIT %s",
        (od, DNI_W_HISTORII))]
    miesiace = [_miesiac(do, i) for i in range(MIESIECY_WSTECZ + 1)]
    dwa_tyg = do - timedelta(days=DWA_TYGODNIE - 1)
    start = min([od, dwa_tyg, od - timedelta(days=7), miesiace[-1][0], *dni_przed])

    wpisy = query_all(_WPISY.format(
        warunek="(d.created_at AT TIME ZONE 'Europe/Warsaw')::date BETWEEN %s AND %s"), (start, do))
    uboczne = query_all(_UBOCZNE, (start, do))
    ceny, dostawcy = _partie({w["partia"] for w in wpisy} | {u["partia"] for u in uboczne})

    wpisy_dnia: Dict[date, List[Dict]] = defaultdict(list)
    uboczne_dnia: Dict[date, List[Dict]] = defaultdict(list)
    for w in wpisy:
        wpisy_dnia[w["dzien"]].append(w)
    for u in uboczne:
        uboczne_dnia[u["dzien"]].append(u)

    def wytnij(a: date, b: date) -> Tuple[List[Dict], List[Dict]]:
        return ([w for d, l in wpisy_dnia.items() if a <= d <= b for w in l],
                [u for d, l in uboczne_dnia.items() if a <= d <= b for u in l])

    def okres(klucz: str, a: date, b: date) -> Dict[str, Any]:
        return {"klucz": klucz, "od": a.isoformat(), "do": b.isoformat(), **_rozlicz(*wytnij(a, b), ceny)}

    pierwszy = min(dni_przed) if dni_przed else od
    dni = [{"data": d.isoformat(), **_rozlicz(wpisy_dnia[d], uboczne_dnia.get(d, []), ceny)}
           for d in sorted(wpisy_dnia) if pierwszy <= d <= do]

    okresy = []
    if dni_przed:
        okresy.append(okres("poprzedni", dni_przed[0], dni_przed[0]))
    okresy.append(okres("tydzien", od - timedelta(days=7), od - timedelta(days=1)))
    okresy += [okres(f"miesiac{i}", a, b) for i, (a, b) in enumerate(miesiace)]

    w_okresie, u_okresie = wytnij(od, do)
    w_hist, u_hist = wytnij(pierwszy, do)

    def grupuj(wp: List[Dict], ub: List[Dict], klucz) -> Dict[str, Tuple[List[Dict], List[Dict]]]:
        g: Dict[str, Tuple[List[Dict], List[Dict]]] = defaultdict(lambda: ([], []))
        for w in wp:
            g[klucz(w["partia"])][0].append(w)
        for u in ub:
            k = klucz(u["partia"])
            if k in g:  # same uboczne bez mięsa w zakresie nie tworzą wiersza
                g[k][1].append(u)
        return g

    partie = [{"partia": nr, "dostawca": dostawcy.get(nr, ""), **_rozlicz(a, b, ceny)}
              for nr, (a, b) in sorted(grupuj(w_okresie, u_okresie, lambda nr: nr).items())]
    partie_hist = {nr: _rozlicz(a, b, ceny) for nr, (a, b) in grupuj(w_hist, u_hist, lambda nr: nr).items()}
    dost = []
    for nazwa, (a, b) in grupuj(w_hist, u_hist, lambda nr: dostawcy.get(nr, "")).items():
        moje = [partie_hist[nr] for nr in {w["partia"] for w in a} if partie_hist[nr]["avgYield"] is not None]
        # Resztka partii (kilka pojemników) ma przypadkowy procent — nie wyznacza rozrzutu dostawcy.
        yy = [p["avgYield"] for p in moje if p["kgQuarter"] >= MIN_PARTIA_KG] or [p["avgYield"] for p in moje]
        dost.append({"dostawca": nazwa, "partieMin": min(yy, default=None), "partieMax": max(yy, default=None),
                     **_rozlicz(a, b, ceny)})
    dost.sort(key=lambda x: -x["kgQuarter"])

    dev_okres, dev_tyg = _odchylenia(w_okresie), _odchylenia(wytnij(dwa_tyg, do)[0])
    stanowiska = [{"workerId": k, "okresKg": round(v, 1) + 0.0, "dwaTygodnieKg": round(dev_tyg.get(k, 0.0), 1) + 0.0}
                  for k, v in dev_okres.items()]

    return {
        "od": od.isoformat(), "do": do.isoformat(),
        "okres": okres("wybrany", od, do), "okresy": okresy, "dni": dni,
        "partie": partie, "dostawcy": dost, "dostawcyOd": pierwszy.isoformat(),
        "stanowiska": stanowiska, "stanowiskaOd": dwa_tyg.isoformat(),
    }


def koszt_miesa_partii(numery: Iterable[str]) -> Dict[str, float]:
    """Cena 1 kg mięsa partii z CAŁEGO jej rozbioru (partia bywa rozbierana kilka dni)."""
    numery = [n for n in set(numery) if n]
    if not numery:
        return {}
    wpisy = query_all(_WPISY.format(warunek="d.raw_batch_no = ANY(%s)"), (numery,))
    ceny, _ = _partie(numery)
    po: Dict[str, List[Dict]] = defaultdict(list)
    for w in wpisy:
        po[w["partia"]].append(w)
    koszt = {nr: _rozlicz(l, [], ceny)["meatCostPerKg"] for nr, l in po.items()}
    return {nr: k for nr, k in koszt.items() if k is not None}
