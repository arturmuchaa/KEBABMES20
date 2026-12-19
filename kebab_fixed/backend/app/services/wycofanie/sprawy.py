"""Sprawa wycofania z rynku (albo testu wycofania) — założenie, odczyt, lista.

Sprawa trzyma MIGAWKĘ wyniku śledzenia z chwili założenia: dokument wycofania
nie może się zmieniać, gdy później dojdą dokumenty albo zmienią się stany.
"""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import HTTPException

from app.db import cx_execute, cx_query_one, query_all, query_one, transaction
from app.services.sledzenie.wynik import policz
from app.utils.ids import cuid, next_seq
from app.utils.unit_codes import best_before

#: Procedura 2.7: brak potwierdzenia w ciągu 24 h → ponowny komunikat.
TERMIN_POTWIERDZENIA = timedelta(hours=24)
#: Procedura 2.7: test wycofania maks. 4 godziny.
LIMIT_TESTU_MIN = 240


def _iso(v: Any) -> Optional[str]:
    return v.isoformat() if hasattr(v, "isoformat") else (str(v) if v else None)


def _js(v: Any) -> Any:
    return json.loads(v) if isinstance(v, str) else v


def zdarzenie(conn, case_id: str, kto: str, tekst: str) -> None:
    cx_execute(conn, "INSERT INTO recall_events (case_id, by_subject, text) VALUES (%s,%s,%s)", (case_id, kto, tekst))


def _dane_wyrobu(partie: List[Dict[str, Any]]) -> Dict[str, Optional[str]]:
    if not partie:
        return {"product_name": None, "packaging": None, "tps": None}
    p = partie[0]
    fg = query_one(
        "SELECT fg.product_type_name, fg.recipe_name, fg.packaging_name, fg.produced_date, r.shelf_life_days "
        "FROM finished_goods fg LEFT JOIN recipes r ON r.id = fg.recipe_id WHERE fg.batch_no = %s "
        "ORDER BY fg.produced_date LIMIT 1", (p["batch_no"],)) or {}
    nazwa = " ".join(x for x in [fg.get("product_type_name"), fg.get("recipe_name")] if x) or p.get("recipe")
    tps = best_before(_iso(fg.get("produced_date")) or "", int(fg.get("shelf_life_days") or 0)) or None
    return {"product_name": nazwa, "packaging": fg.get("packaging_name"), "tps": tps}


def zaloz(typ: str, klucz: str, kind: str, kto: str) -> Dict[str, Any]:
    if kind not in ("wycofanie", "test"):
        raise HTTPException(422, "Rodzaj: wycofanie albo test")
    wynik = policz(typ, klucz)
    partie = wynik["do_przodu"]["partie"]
    dane = _dane_wyrobu(partie)
    rok = datetime.now().strftime("%Y")
    lit = "W" if kind == "wycofanie" else "T"
    numer = f"{lit}/{next_seq(f'recall_{lit.lower()}_{rok}')}/{rok[2:]}"
    case_id = cuid()
    with transaction() as conn:
        cx_execute(conn,
                   "INSERT INTO recall_cases (id, number, kind, start_typ, start_klucz, snapshot, product_name, packaging, tps, "
                   "responsible, created_by) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                   (case_id, numer, kind, typ, klucz, json.dumps(wynik, default=str), dane["product_name"], dane["packaging"],
                    dane["tps"], None, kto))
        for seq, k in enumerate(wynik["do_przodu"]["klienci"]):
            cx_execute(conn,
                       "INSERT INTO recall_recipients (id, case_id, client_id, name, address, phone, email, contact, shipped_szt, "
                       "shipped_kg, documents, bez_hdi, seq) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                       (cuid(), case_id, k["client_id"], k["name"], k["address"], k["phone"], k["email"], k["contact"],
                        k["szt"], k["kg"], json.dumps(k["dokumenty"]), k["bez_hdi"], seq))
        zdarzenie(conn, case_id, kto,
                  f"Założono sprawę {numer} ({'test wycofania' if kind == 'test' else 'wycofanie z rynku'}) dla: {wynik['start']['opis']}")
    return sprawa(case_id)


def _bilans(s: Dict[str, Any], odbiorcy: List[Dict[str, Any]]) -> Dict[str, int]:
    b = _js(s["snapshot"])["do_przodu"]["bilans"]
    wyprodukowano = int(b["wyprodukowano_szt"])
    zwrocono = sum(o["returned_szt"] for o in odbiorcy)
    zutyl = sum(o["utilized_szt"] for o in odbiorcy)
    nieodz = sum(o["unrecoverable_szt"] for o in odbiorcy)
    blok, zutyl_z = int(s["plant_blocked_szt"] or 0), int(s["plant_utilized_szt"] or 0)
    return {
        "wyprodukowano": wyprodukowano, "wyslano": sum(o["shipped_szt"] for o in odbiorcy),
        "w_zakladzie_stan": int(b["w_mrozni_szt"]),
        "u_odbiorcow_zwrocono": zwrocono, "u_odbiorcow_zutylizowano": zutyl, "nieodzyskiwalne": nieodz,
        "w_zakladzie_zablokowano": blok, "w_zakladzie_zutylizowano": zutyl_z,
        "nierozliczone": wyprodukowano - zwrocono - zutyl - nieodz - blok - zutyl_z,
    }


def sprawa(case_id: str) -> Dict[str, Any]:
    s = query_one("SELECT * FROM recall_cases WHERE id=%s", (case_id,))
    if not s:
        raise HTTPException(404, "Nie ma takiej sprawy")
    teraz = datetime.now(timezone.utc)
    odbiorcy = []
    for o in query_all("SELECT * FROM recall_recipients WHERE case_id=%s ORDER BY seq, name", (case_id,)):
        po_terminie = bool(o["notified_at"] and not o["confirmed_at"] and o["notified_at"] + TERMIN_POTWIERDZENIA < teraz)
        odbiorcy.append({
            "id": o["id"], "client_id": o["client_id"], "name": o["name"], "address": o["address"], "phone": o["phone"],
            "email": o["email"], "contact": o["contact"], "shipped_szt": int(o["shipped_szt"]), "shipped_kg": float(o["shipped_kg"]),
            "documents": _js(o["documents"]) or [], "bez_hdi": o["bez_hdi"],
            "notified_at": _iso(o["notified_at"]), "notified_how": o["notified_how"],
            "confirmed_at": _iso(o["confirmed_at"]), "confirmed_by": o["confirmed_by"],
            "reported_szt": o["reported_szt"], "returned_szt": int(o["returned_szt"]), "utilized_szt": int(o["utilized_szt"]),
            "unrecoverable_szt": int(o["unrecoverable_szt"]), "notes": o["notes"], "po_terminie": po_terminie,
        })
    koniec = s["closed_at"] or teraz
    czas_min = int((koniec - s["started_at"]).total_seconds() // 60)
    out = {k: (_iso(v) if isinstance(v, (date, datetime)) else v) for k, v in s.items() if k != "snapshot"}
    out.update({
        "snapshot": _js(s["snapshot"]), "odbiorcy": odbiorcy, "bilans": _bilans(s, odbiorcy),
        "zdarzenia": [{"at": _iso(e["at"]), "by": e["by_subject"], "text": e["text"]} for e in query_all(
            "SELECT at, by_subject, text FROM recall_events WHERE case_id=%s ORDER BY at, id", (case_id,))],
        "czas_min": czas_min, "w_terminie": czas_min <= LIMIT_TESTU_MIN,
    })
    return out


def lista() -> List[Dict[str, Any]]:
    return [{
        "id": r["id"], "number": r["number"], "kind": r["kind"], "status": r["status"], "start_klucz": r["start_klucz"],
        "product_name": r["product_name"], "started_at": _iso(r["started_at"]), "closed_at": _iso(r["closed_at"]),
        "odbiorcow": int(r["odbiorcow"]),
    } for r in query_all(
        "SELECT c.*, (SELECT COUNT(*) FROM recall_recipients o WHERE o.case_id = c.id) AS odbiorcow "
        "FROM recall_cases c ORDER BY c.started_at DESC")]


# ── Edycja ─────────────────────────────────────────────────────────────

_NAZWY_POL = {
    "reason_kind": "Przyczyna", "reason_text": "Opis przyczyny", "initiator": "Inicjator", "scope": "Zasięg",
    "responsible": "Osoba odpowiedzialna", "phone_24h": "Telefon 24 h", "product_name": "Nazwa wyrobu",
    "packaging": "Opakowanie", "tps": "Termin przydatności", "plw_notified_at": "Powiadomienie PLW", "plw_notes": "Uwagi PLW",
    "plant_blocked_szt": "Zablokowano w zakładzie", "plant_utilized_szt": "Zutylizowano w zakładzie",
    "cause_analysis": "Analiza przyczyn", "preventive_actions": "Działania zapobiegawcze", "assessment": "Ocena przebiegu",
    "notified_at": "Komunikat wysłany", "notified_how": "Sposób", "confirmed_at": "Potwierdzenie", "confirmed_by": "Potwierdził",
    "reported_szt": "U odbiorcy zgłoszono", "returned_szt": "Zwrócono", "utilized_szt": "Zutylizowano u odbiorcy",
    "unrecoverable_szt": "Nieodzyskiwalne", "notes": "Uwagi", "phone": "Telefon", "email": "E-mail", "contact": "Osoba kontaktowa",
    "address": "Adres",
}


def _otwarta(conn, case_id: str) -> Dict[str, Any]:
    s = cx_query_one(conn, "SELECT * FROM recall_cases WHERE id=%s FOR UPDATE", (case_id,))
    if not s:
        raise HTTPException(404, "Nie ma takiej sprawy")
    if s["status"] == "zakonczona":
        raise HTTPException(409, "Sprawa jest zakończona — zapis jest archiwalny")
    return s


def _opis(pola: Dict[str, Any]) -> str:
    return "; ".join(f"{_NAZWY_POL.get(k, k)}: {'—' if v in (None, '') else v}" for k, v in pola.items())


def zmien(case_id: str, dto, kto: str) -> Dict[str, Any]:
    pola = dto.model_dump(exclude_unset=True)
    with transaction() as conn:
        _otwarta(conn, case_id)
        if pola:
            cx_execute(conn, f"UPDATE recall_cases SET {', '.join(f'{k}=%s' for k in pola)} WHERE id=%s", (*pola.values(), case_id))
            zdarzenie(conn, case_id, kto, _opis(pola))
    return sprawa(case_id)


def zmien_odbiorce(case_id: str, rid: str, dto, kto: str) -> Dict[str, Any]:
    pola = dto.model_dump(exclude_unset=True)
    with transaction() as conn:
        _otwarta(conn, case_id)
        o = cx_query_one(conn, "SELECT name FROM recall_recipients WHERE id=%s AND case_id=%s", (rid, case_id))
        if not o:
            raise HTTPException(404, "Nie ma takiego odbiorcy w sprawie")
        if pola:
            cx_execute(conn, f"UPDATE recall_recipients SET {', '.join(f'{k}=%s' for k in pola)} WHERE id=%s", (*pola.values(), rid))
            zdarzenie(conn, case_id, kto, f"{o['name']} — {_opis(pola)}")
    return sprawa(case_id)


def dopisz_odbiorce(case_id: str, dto, kto: str) -> Dict[str, Any]:
    with transaction() as conn:
        _otwarta(conn, case_id)
        seq = cx_query_one(conn, "SELECT COALESCE(MAX(seq), -1) + 1 AS n FROM recall_recipients WHERE case_id=%s", (case_id,))["n"]
        cx_execute(conn,
                   "INSERT INTO recall_recipients (id, case_id, name, address, phone, email, contact, shipped_szt, seq) "
                   "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                   (cuid(), case_id, dto.name.strip(), dto.address, dto.phone, dto.email, dto.contact, dto.shipped_szt, seq))
        zdarzenie(conn, case_id, kto, f"Dopisano odbiorcę {dto.name.strip()}")
    return sprawa(case_id)


def zakoncz(case_id: str, uwagi: Optional[str], kto: str) -> Dict[str, Any]:
    teraz = sprawa(case_id)
    nierozl = teraz["bilans"]["nierozliczone"]
    uwagi = (uwagi or "").strip()
    with transaction() as conn:
        _otwarta(conn, case_id)
        if nierozl != 0 and len(uwagi) < 3:
            raise HTTPException(409, {"nierozliczone": nierozl, "wymaga_uwag": True})
        cx_execute(conn, "UPDATE recall_cases SET status='zakonczona', closed_at=now(), close_note=%s WHERE id=%s",
                   (uwagi or None, case_id))
        zdarzenie(conn, case_id, kto, "Zakończono sprawę" + (f" (nierozliczone {nierozl} szt: {uwagi})" if nierozl else " — ilości rozliczone"))
    return sprawa(case_id)
