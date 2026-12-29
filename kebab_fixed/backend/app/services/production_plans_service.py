"""Production plans.

All kg reservations on seasoned_meat happen inside a single transaction
with FOR UPDATE row locks on every touched seasoned_meat row, so a
concurrent plan cannot double-book the same lot.
"""
import json
import re
from typing import Any, Dict, List

from fastapi import HTTPException

from app.db import (
    cx_execute,
    cx_execute_returning,
    cx_execute_rowcount,
    cx_query_all,
    cx_query_one,
    query_all,
    query_one,
    transaction,
)
from app.logging_config import get_logger
from app.models.production import PlanLineCreate, ProductionPlanCreate
from app.utils.batch_numbers import production_mixed_batch_no
from app.utils.ids import cuid, next_dated_no, next_seq, now_iso

logger = get_logger(__name__)

# Tolerancja uzgodnienia teoria↔fizyka przy sprawdzaniu braków mięsa
# przyprawionego. kg_produced partii jest WYLICZONE z receptury, więc realnie
# potrafi brakować ~1 kg mimo że fizycznie mięso jest (np. 119 papierowo,
# 120 zważone). Do tego progu plan NIE blokuje — partia schodzi do 0. Większe
# różnice = biuro koryguje partię ręcznie (reconcile_seasoned_batch).
SEASONED_SHORTFALL_TOL_KG = 1.0


def _lock_seasoned_batches(conn, batch_ids: List[str]) -> Dict[str, Dict]:
    """Row-lock every requested seasoned_meat in a deterministic order."""
    locked: Dict[str, Dict] = {}
    for bid in sorted({b for b in batch_ids if b}):
        row = cx_query_one(
            conn,
            "SELECT * FROM seasoned_meat WHERE id=%s FOR UPDATE",
            (bid,),
        )
        if not row:
            raise HTTPException(404, f"Partia zamarynowana nie znaleziona: {bid}")
        locked[bid] = row
    return locked


# Klucz kubełka sztuk MIESZANYCH w batch_allocation. Sztuki składane z
# resztek kilku partii dostają jeden wspólny numer PM{n} — nadawany przy
# aktywacji planu (_assign_pm_numbers), do tego czasu trzymane pod sentinelem.
MIXED_KEY = "__MIXED__"

# ── Sztuka złożona z resztek kilku partii: JAK JĄ NUMEROWAĆ ───────────
# Przy planie na maksymalne wykorzystanie mięsa ostatnia sztuka bywa
# składana z resztek kilku partii (np. 16,2 + 8,5 + 5,3 kg). Trzy tryby:
#
#   "joined" — numer ŁĄCZONY z realnych partii ("471/472"), tak jak
#              w kebabie komponentowym 70/30. ODRZUCONE 13.08.2026: ten zapis
#              ZNACZY JUŻ CO INNEGO — wyrób złożony z dwóch rodzajów mięsa
#              (udo/filet, indyk). Ta sama forma na sztuce z resztek jednej
#              receptury myliłaby halę i kontrolę.
#   "pm"     — jeden zbiorczy numer PM{n} nadawany przy aktywacji planu.
#              ODRZUCONE: księga HACCP nie przewiduje takiego zapisu partii.
#   "off"    — takich sztuk NIE składamy; resztka poniżej masy sztuki
#              zostaje w partii, a niedobór łapie walidacja. DOMYŚLNY:
#              dopóki HACCP nie określi, jak zapisać sztukę z dwóch partii,
#              nie wolno jej tworzyć. Planista dokłada kolejną partię.
#
# JEDYNY przełącznik. Kod CZYTAJĄCY PM (etykiety, tablet, WZ) zostaje
# nietknięty — plany z numerami PM dalej działają.
MIXED_PIECE_NUMBERING = "off"


def _mixed_pieces_allowed() -> bool:
    return MIXED_PIECE_NUMBERING in ("joined", "pm")


def _mixed_bucket_key(batch_nos: list[str]) -> str:
    """Klucz kubełka sztuk z resztek: numer łączony albo sentinel PM."""
    if MIXED_PIECE_NUMBERING == "pm":
        return MIXED_KEY
    seen: list[str] = []
    for b in batch_nos:
        if b and b not in seen:
            seen.append(b)
    return "/".join(seen) or MIXED_KEY


def _compute_allocation(
    conn, line: PlanLineCreate, line_kg: float, locked: Dict[str, Dict]
) -> tuple[list[str], dict, str | None, str]:
    """Rozbij sztuki linii na partie wsadowe.

    Najpierw CAŁE sztuki mieszczące się w jednej partii — taka sztuka nosi
    jeden numer partii. Sztukę, na którą żadna pojedyncza partia nie ma już
    kg, składamy z resztek kilku partii; trafia do kubełka o numerze
    ŁĄCZONYM ("471/472") z rozbiciem kg per partia w ``parts``.
    Patrz ``MIXED_PIECE_NUMBERING`` (tryb "pm" = dawny kubełek PM,
    tryb "off" = takich sztuk nie składamy).

    Mutuje ``locked`` (podbija kg_reserved w snapshotcie), żeby kolejne
    linie tego samego planu liczyły się na pomniejszonej puli — DB i tak
    pilnuje tego w _apply_reservations, ale bez aktualizacji snapshotu
    dochodziło do fałszywych 409 przy wielu liniach z tej samej partii.
    """
    all_batch_ids = (
        list(line.seasoned_batch_ids)
        if line.seasoned_batch_ids
        else ([line.seasoned_batch_id] if line.seasoned_batch_id else [])
    )
    all_batch_nos: list[str] = []
    allocation: dict[str, dict] = {}
    primary_batch_id: str | None = all_batch_ids[0] if all_batch_ids else None
    primary_batch_no = ""

    if primary_batch_id:
        sb_row = locked.get(primary_batch_id) or cx_query_one(
            conn,
            "SELECT batch_no FROM seasoned_meat WHERE id=%s",
            (primary_batch_id,),
        )
        if sb_row:
            primary_batch_no = sb_row.get("batch_no") or ""

    if not all_batch_ids:
        return all_batch_nos, allocation, primary_batch_id, primary_batch_no

    # Pula wolnych kg per partia, w kolejności zaznaczenia (FEFO z planowania)
    pool: list[dict] = []
    for bid in all_batch_ids:
        sb_row = locked.get(bid) or cx_query_one(
            conn,
            "SELECT batch_no, kg_available, kg_reserved FROM seasoned_meat WHERE id=%s",
            (bid,),
        )
        if not sb_row:
            continue
        kg_free = max(
            0.0,
            float(sb_row.get("kg_available") or 0)
            - float(sb_row.get("kg_reserved") or 0),
        )
        pool.append({"bid": bid, "b_no": sb_row["batch_no"], "free": kg_free})

    kg_pu = float(line.kg_per_unit or 0)
    remaining_qty = int(line.qty)
    eps = 1e-6
    # Kubełki sztuk z resztek: klucz = numer łączony ("471/472") albo, w
    # trybie "pm", wspólny sentinel. Osobny kubełek dla każdej kombinacji
    # partii — dwie różne sztuki resztkowe mają różne numery.
    mixed_buckets: dict[str, dict] = {}

    # Partia po partii (kolejność zaznaczenia = FEFO): najpierw całe sztuki
    # z partii, a jej RESZTKĘ od razu zużyj w sztuce dopełnionej z kolejnych
    # partii. Dzięki temu resztka starszej partii (np. PP1) jest fizycznie
    # wykorzystana, nawet gdy następna partia sama pokryłaby całą linię —
    # planista dokłada partię właśnie po to.
    for i, b in enumerate(pool):
        # 1) Całe sztuki z tej partii
        if remaining_qty > 0:
            if kg_pu > 0:
                pcs = int(min(remaining_qty, b["free"] // kg_pu))
            else:
                pcs = remaining_qty
            pcs = max(0, min(pcs, remaining_qty))
        else:
            pcs = 0
        if pcs > 0 or b["b_no"] not in allocation:
            all_batch_nos.append(b["b_no"])
            allocation[b["b_no"]] = {
                "pieces": pcs,
                "kg": round(pcs * kg_pu, 3),
                "batch_id": b["bid"],
            }
            b["free"] -= pcs * kg_pu
            remaining_qty -= pcs

        # 2) Resztka tej partii → sztuka dopełniona z kolejnych partii.
        while (
            _mixed_pieces_allowed()
            and remaining_qty > 0
            and kg_pu > 0
            and b["free"] > eps
        ):
            need = kg_pu
            taken: list[tuple[dict, float]] = []
            for b2 in pool[i:]:
                if need <= eps:
                    break
                take = min(need, b2["free"])
                if take <= eps:
                    continue
                taken.append((b2, take))
                need -= take
            if need > eps:
                # Nie da się złożyć całej sztuki — zostaw nieprzydzielone,
                # niedobór złapie walidacja (_check_plan_shortfalls / aktywacja).
                break
            # Klucz zawiera "/" (sztuka z resztek ma zawsze ≥2 partie),
            # więc nie zderzy się z numerem czystej partii.
            key = _mixed_bucket_key([b2["b_no"] for b2, _ in taken])
            bucket = mixed_buckets.setdefault(
                key, {"pieces": 0, "kg": 0.0, "parts": {}}
            )
            for b2, take in taken:
                b2["free"] -= take
                part = bucket["parts"].setdefault(
                    b2["b_no"], {"kg": 0.0, "batch_id": b2["bid"]}
                )
                part["kg"] = round(float(part["kg"]) + take, 3)
            bucket["pieces"] += 1
            bucket["kg"] = round(bucket["pieces"] * kg_pu, 3)
            remaining_qty -= 1

    for key, bucket in mixed_buckets.items():
        allocation[key] = bucket
        if key not in all_batch_nos:
            all_batch_nos.append(key)

    # Zaktualizuj snapshot locked o kg tej linii (kolejne linie planu
    # liczą się już na pomniejszonej puli).
    # Kubełek sztuk z resztek (numer łączony albo PM) trzyma kg w ``parts``,
    # nie w ``batch_id`` — dlatego liczymy tak samo jak _allocation_kg_per_batch.
    # Inaczej migawka zaniża zużycie i kolejne linie planu dostają fałszywe 409.
    for bid, kg in _allocation_kg_per_batch(allocation).items():
        row = locked.get(bid)
        if row is not None:
            row["kg_reserved"] = float(row.get("kg_reserved") or 0) + kg

    return all_batch_nos, allocation, primary_batch_id, primary_batch_no


# ── Kebab komponentowy (np. 70/30): skład produkcyjny z receptury ──────
# Komponent = rodzaj mięsa przyprawionego (material_type) + udział %.
# Sztuka jest składana CELOWO z kilku partii (po jednej na komponent) →
# partia wyrobu = "355/356" (numery partii komponentów po ukośniku).
# Resztkowe sztuki, w których udział komponentu trzeba dosztukować z dwóch
# partii, lądują w kubełku MIXED (numer PM przy aktywacji) — jak dotąd.

def _recipe_components(conn, recipe_id: str) -> list[dict]:
    if not recipe_id:
        return []
    row = cx_query_one(
        conn, "SELECT components FROM recipes WHERE id=%s", (recipe_id,)
    )
    if not row:
        return []
    comps = row.get("components") or []
    if isinstance(comps, str):
        try:
            comps = json.loads(comps)
        except Exception:
            comps = []
    return [
        c for c in comps
        if isinstance(c, dict) and float(c.get("pct") or 0) > 0
    ]


def _product_type_components(conn, product_type_id: str | None) -> list[dict]:
    """Skład produkcyjny z RODZAJU produktu (kanoniczne źródło 70/30).

    Komponent rodzaju = {materialTypeId, name, pct}. Zwraca tylko komponenty
    z dodatnim udziałem i powiązanym material_type — w formacie zgodnym z
    ``_compute_component_allocation`` (klucz ``materialTypeId``)."""
    if not product_type_id:
        return []
    row = cx_query_one(
        conn, "SELECT components FROM product_types WHERE id=%s", (product_type_id,)
    )
    if not row:
        return []
    comps = row.get("components") or []
    if isinstance(comps, str):
        try:
            comps = json.loads(comps)
        except Exception:
            comps = []
    out: list[dict] = []
    for c in comps:
        if not isinstance(c, dict) or float(c.get("pct") or 0) <= 0:
            continue
        mat = c.get("materialTypeId") or c.get("material_type_id") or ""
        if not mat:
            continue
        out.append({
            "materialTypeId": mat,
            "materialName": c.get("name") or c.get("materialName") or "",
            "pct": float(c.get("pct") or 0),
        })
    return out


def _line_components(conn, line: PlanLineCreate) -> list[dict]:
    """Skład produkcyjny linii. Pierwszeństwo ma RODZAJ produktu, gdy ma ≥2
    komponenty z material_type (np. 70/30 udo/filet). W przeciwnym razie
    fallback na komponenty receptury (pełna zgodność wstecz)."""
    pt_comps = _product_type_components(conn, getattr(line, "product_type_id", None))
    if len(pt_comps) >= 2:
        return pt_comps
    return _recipe_components(conn, line.recipe_id)


def _allocate_components(
    qty: int, kg_pu: float, components: list[dict],
    pools: list[list[dict]],
) -> dict:
    """Czysta alokacja sztuk komponentowych.

    ``pools[i]`` = lista partii i-tego komponentu (FEFO):
    ``{"bid", "b_no", "free"}`` — mutowana (free maleje).

    Zwraca allocation: {"355/356": {pieces, kg, parts}, MIXED_KEY: {...}}.
    Sztuki nieprzydzielone (brak kg któregoś komponentu) zostają poza
    alokacją — niedobór łapie walidacja aktywacji.

    Bez ``ALLOW_MIXED_PIECES`` udział KAŻDEGO komponentu musi zmieścić się
    w JEDNEJ partii — sztuka nosi wtedy po jednym numerze na komponent
    ("355/356"). Partia, w której zostało mniej niż udział, jest pomijana
    (resztka zostaje w magazynie), a nie dosztukowywana z następnej.
    """
    eps = 1e-6
    comp_kg = [kg_pu * float(c.get("pct") or 0) / 100.0 for c in components]
    allocation: dict[str, dict] = {}
    mixed_pieces = 0
    mixed_parts: dict[str, dict] = {}

    for _ in range(int(qty)):
        taken_per_comp: list[list[tuple[dict, float]]] = []
        ok = True
        for ci in range(len(components)):
            need = comp_kg[ci]
            taken: list[tuple[dict, float]] = []
            if _mixed_pieces_allowed():
                for b in pools[ci]:
                    if need <= eps:
                        break
                    take = min(need, b["free"])
                    if take <= eps:
                        continue
                    taken.append((b, take))
                    need -= take
            else:
                # Cały udział komponentu z pierwszej partii, która go pomieści
                src = next(
                    (b for b in pools[ci] if b["free"] + eps >= need), None
                )
                if src is not None:
                    taken.append((src, need))
                    need = 0.0
            if need > eps:
                ok = False
                break
            taken_per_comp.append(taken)
        if not ok:
            break  # niedobór — reszta sztuk nieprzydzielona

        for taken in taken_per_comp:
            for b, take in taken:
                b["free"] -= take

        # Udział komponentu dosztukowany z >1 partii → sztuka niesie numery
        # WSZYSTKICH partii źródłowych (w trybie "pm" — wspólny kubełek PM).
        boundary = any(len(t) > 1 for t in taken_per_comp)
        if boundary and MIXED_PIECE_NUMBERING == "pm":
            mixed_pieces += 1
            for taken in taken_per_comp:
                for b, take in taken:
                    p = mixed_parts.setdefault(
                        b["b_no"], {"kg": 0.0, "batch_id": b["bid"]}
                    )
                    p["kg"] = round(float(p["kg"]) + take, 3)
        else:
            label = _mixed_bucket_key(
                [b["b_no"] for taken in taken_per_comp for b, _ in taken]
            ) if boundary else "/".join(
                t[0][0]["b_no"] for t in taken_per_comp
            )
            g = allocation.setdefault(
                label, {"pieces": 0, "kg": 0.0, "parts": {}}
            )
            g["pieces"] += 1
            g["kg"] = round(g["pieces"] * kg_pu, 3)
            for taken in taken_per_comp:
                for b, take in taken:
                    p = g["parts"].setdefault(
                        b["b_no"], {"kg": 0.0, "batch_id": b["bid"]}
                    )
                    p["kg"] = round(float(p["kg"]) + take, 3)

    if mixed_pieces > 0:
        allocation[MIXED_KEY] = {
            "pieces": mixed_pieces,
            "kg": round(mixed_pieces * kg_pu, 3),
            "parts": mixed_parts,
        }
    return allocation


def _compute_component_allocation(
    conn, line: PlanLineCreate, components: list[dict],
    locked: Dict[str, Dict] | None = None,
    remaining: Dict[str, float] | None = None,
) -> tuple[list[str], dict, str | None, str]:
    """Alokacja komponentowa: ręczny wybór ogranicza pulę, FEFO ustala kolejność."""
    kg_pu = float(line.kg_per_unit or 0)
    selected_ids = list(line.seasoned_batch_ids or [])
    if not selected_ids and line.seasoned_batch_id:
        selected_ids = [line.seasoned_batch_id]
    pools: list[list[dict]] = []
    all_ids: list[str] = []
    rows_by_comp: list[list[str]] = []
    for c in components:
        rows = ([r for r in locked.values()
                 if r.get("material_type_id") == c.get("materialTypeId")
                 and (not selected_ids or r["id"] in selected_ids)]
                if locked is not None else cx_query_all(
            conn,
            """
            SELECT id FROM seasoned_meat
            WHERE COALESCE(material_type_id,'') = %s
              AND recipe_id = %s
              AND status = 'available'
              AND (kg_available - COALESCE(kg_reserved,0)) > 0.01
              AND (%s OR id = ANY(%s))
            """,
            (c.get("materialTypeId") or "", line.recipe_id, not selected_ids, selected_ids),
        ))
        ids = [r["id"] for r in rows]
        rows_by_comp.append(ids)
        all_ids.extend(ids)

    # Lock deterministycznie (sorted) — potem pule w kolejności FEFO
    locked_rows: Dict[str, Dict] = {}
    for bid in sorted(set(all_ids)):
        r = locked.get(bid) if locked is not None else cx_query_one(
            conn, "SELECT * FROM seasoned_meat WHERE id=%s FOR UPDATE", (bid,)
        )
        if r:
            locked_rows[bid] = r

    for component, ids in zip(components, rows_by_comp):
        pool = []
        for bid in ids:
            r = locked_rows.get(bid)
            if (not r or r.get("status") != "available"
                    or r.get("recipe_id") != line.recipe_id
                    or r.get("material_type_id") != component.get("materialTypeId")):
                continue
            free = max(
                0.0,
                float(r.get("kg_available") or 0)
                - float(r.get("kg_reserved") or 0),
            )
            if remaining is not None:
                free = remaining.get(bid, free)
            if free <= 0.01:
                continue
            pool.append({
                "bid": bid,
                "b_no": r.get("batch_no") or "",
                "free": free,
                "expiry": str(r.get("expiry_date") or ""),
            })
        # Same numeric batch ordering as frontend fefoLotCompare (99 before 100).
        pool.sort(key=lambda b: (b["expiry"], [
            (0, int(part)) if part.isdigit() else (1, part.lower())
            for part in re.split(r"(\d+)", b["b_no"])
        ], b["bid"]))
        pools.append(pool)

    allocation = _allocate_components(int(line.qty), kg_pu, components, pools)

    if remaining is not None:
        for bid, kg in _allocation_kg_per_batch(allocation).items():
            remaining[bid] -= kg

    # Partie źródłowe (lineage / seasoned_batch_nos)
    src_nos: list[str] = []
    src_ids: list[str] = []
    for alloc in allocation.values():
        for bno, p in (alloc.get("parts") or {}).items():
            if bno not in src_nos:
                src_nos.append(bno)
            if p.get("batch_id") and p["batch_id"] not in src_ids:
                src_ids.append(p["batch_id"])
    primary_id = src_ids[0] if src_ids else None
    primary_no = src_nos[0] if src_nos else ""
    return src_nos, allocation, primary_id, primary_no


def _plan_batch_ids(conn, lines: List[PlanLineCreate]) -> list[str]:
    """Lock the entire plan pool in one deterministic order, including auto FEFO."""
    ids: set[str] = set()
    for line in lines:
        selected = line.seasoned_batch_ids or ([line.seasoned_batch_id] if line.seasoned_batch_id else [])
        ids.update(selected)
        if selected:
            continue
        components = _line_components(conn, line)
        if components:
            rows = cx_query_all(conn, """
                SELECT id FROM seasoned_meat
                WHERE recipe_id=%s AND material_type_id=ANY(%s)
                  AND status='available' AND kg_available-COALESCE(kg_reserved,0)>0.01
            """, (line.recipe_id, [c.get("materialTypeId") or "" for c in components]))
            ids.update(r["id"] for r in rows)
    return sorted(b for b in ids if b)


def _allocation_kg_per_batch(allocation: dict) -> Dict[str, float]:
    """Sumaryczne kg per batch_id z alokacji — wliczając kubełek sztuk
    mieszanych (MIXED/PM), którego kg siedzą w ``parts``."""
    out: Dict[str, float] = {}
    for key, alloc in (allocation.items() if isinstance(allocation, dict) else []):
        if not isinstance(alloc, dict):
            continue
        parts = alloc.get("parts")
        if isinstance(parts, dict):
            for p in parts.values():
                if not isinstance(p, dict):
                    continue
                bid = p.get("batch_id")
                kg = float(p.get("kg") or 0)
                if bid and kg > 0:
                    out[bid] = out.get(bid, 0.0) + kg
        else:
            bid = alloc.get("batch_id")
            kg = float(alloc.get("kg") or 0)
            if bid and kg > 0:
                out[bid] = out.get(bid, 0.0) + kg
    return out


def _apply_reservations(conn, allocation: dict) -> None:
    """Rezerwuj kg na seasoned_meat poprzez kg_reserved.

    Nie dotyka kg_available ani kg_used. Realna konsumpcja (zdjęcie z
    available + przeniesienie do used) dzieje się dopiero w finish_day
    razem z emisją OUT-movement. Sztuki mieszane (kubełek parts) rezerwują
    faktyczne kg w każdej partii źródłowej.
    """
    for bid, kg in _allocation_kg_per_batch(allocation).items():
        rowcount = cx_execute_rowcount(
            conn,
            """
            UPDATE seasoned_meat
            SET kg_reserved = COALESCE(kg_reserved, 0) + %s
            WHERE id = %s
              AND (kg_available - COALESCE(kg_reserved, 0)) >= %s
            """,
            (kg, bid, kg),
        )
        if rowcount == 0:
            raise HTTPException(
                409,
                f"Konflikt rezerwacji — partia {bid} nie ma już wymaganych kg "
                f"(równoczesna modyfikacja). Spróbuj ponownie.",
            )


def _check_plan_shortfalls(
    conn, valid_lines: List[PlanLineCreate], locked: Dict[str, Dict], szkic: bool = False,
) -> List[str]:
    """Sekwencyjnie symulujemy alokację mięsa między liniami planu.
    Zwraca listę komunikatów o niedoborach (puste = OK).

    Liczymy CAŁE SZTUKI, tak jak _compute_allocation: bez sztuk mieszanych
    same kilogramy nie wystarczą — dwie partie po 30 kg to 60 kg wolnego,
    ale ANI JEDNEJ sztuki 40 kg. Z ALLOW_MIXED_PIECES wracamy do sumy kg.

    Linie bez przydzielonych partii pomijamy — są dozwolone w szkicach;
    aktywacja planu (update_plan_status='active') zablokuje je później.

    Wolne kg = kg_available - kg_reserved (rezerwacje innych aktywnych
    planów są odejmowane razem z naszymi nowymi liniami w trakcie symulacji).
    """
    remaining: Dict[str, float] = {
        bid: max(
            0.0,
            float(row.get("kg_available") or 0) - float(row.get("kg_reserved") or 0),
        )
        for bid, row in locked.items()
    }
    shortfalls: List[str] = []
    for line in valid_lines:
        line_kg = round(line.qty * line.kg_per_unit, 3)
        if line_kg <= 0:
            continue
        if _is_remainders_pm(line):
            continue  # waga końcówek sprawdzona w _prepare_line_pallets / _remainders_allocation
        components = _line_components(conn, line)
        if components and szkic and not (line.seasoned_batch_ids or line.seasoned_batch_id):
            continue  # szkic mixu przed masowaniem: mięsa jeszcze nie ma, pilnuje aktywacja
        if components:
            _, allocation, _, _ = _compute_component_allocation(
                conn, line, components, locked=locked, remaining=remaining,
            )
            pieces = sum(int(g.get("pieces") or 0) for g in allocation.values())
            if pieces < int(line.qty):
                recipe_name, _, _ = _resolve_line_names(conn, line)
                composition = ", ".join(
                    f'{c.get("materialName") or c.get("materialTypeId")} {float(c["pct"]):g}%'
                    for c in components
                )
                shortfalls.append(
                    f'"{recipe_name or line.recipe_id}": skład {composition} — '
                    f'z wybranych partii wychodzi {pieces} z {line.qty} szt. '
                    'Wybierz wystarczającą ilość każdego składnika.'
                )
            continue
        ids = (
            list(line.seasoned_batch_ids)
            if line.seasoned_batch_ids
            else ([line.seasoned_batch_id] if line.seasoned_batch_id else [])
        )
        ids = [b for b in ids if b]
        if not ids:
            continue
        kg_pu = float(line.kg_per_unit or 0)
        allocated = 0.0
        if _mixed_pieces_allowed() or kg_pu <= 0:
            still_needed = line_kg
            for bid in ids:
                if still_needed <= 0:
                    break
                free = remaining.get(bid, 0.0)
                if free <= 0:
                    continue
                take = min(still_needed, free)
                allocated += take
                remaining[bid] = free - take
                still_needed -= take
        else:
            still_pieces = int(line.qty)
            for bid in ids:
                if still_pieces <= 0:
                    break
                free = remaining.get(bid, 0.0)
                pcs = min(still_pieces, int(free // kg_pu))
                if pcs <= 0:
                    continue
                remaining[bid] = free - pcs * kg_pu
                still_pieces -= pcs
            allocated = (int(line.qty) - still_pieces) * kg_pu
        if allocated < line_kg - SEASONED_SHORTFALL_TOL_KG:
            recipe_name, _, _ = _resolve_line_names(conn, line)
            recipe_name = recipe_name or line.recipe_id or "pozycja"
            shortage = round(line_kg - allocated, 3)
            if not _mixed_pieces_allowed() and kg_pu > 0:
                # Kilogramy mogą BYĆ, ale rozsypane po partiach poniżej masy
                # sztuki — powiedz to wprost, żeby planista dołożył partię.
                shortfalls.append(
                    f'"{recipe_name}": z zaznaczonych partii wychodzi '
                    f"{int(allocated // kg_pu)} z {int(line.qty)} szt — brakuje "
                    f"{int(round(shortage / kg_pu))} szt ({shortage:.0f} kg). "
                    f"Sztuka idzie w całości z jednej partii — dołóż kolejną."
                )
            else:
                shortfalls.append(
                    f'"{recipe_name}": potrzeba {line_kg:.0f} kg, '
                    f"dostępne {allocated:.0f} kg — brakuje {shortage:.0f} kg"
                )
    return shortfalls


def validate_plan_edit(existing: list[dict], incoming: list[dict]) -> list[str]:
    """Wyprodukowane pozycje (qty_done>0) są ZAMROŻONE przy edycji planu.

    Pozycja rozpoczęta ma już przypisaną alokację partii i (dla mieszanych)
    numer PM na wyprodukowanych/oetykietowanych sztukach — przeliczenie jej
    zepsułoby proweniencję i traceability. Dlatego produkcja jej NIE zmienia:
    nie można usunąć, zmienić ilości, receptury ani partii. Pozycje bez
    produkcji (qty_done=0) są w pełni edytowalne/usuwalne. Nowe (id puste)
    zawsze OK. Czysta funkcja — bez DB.

    ``existing``: [{id, qty_done, qty, recipe_id}] (żywy stan z bazy).
    ``incoming``: [{id, qty, recipe_id}] (payload; id puste = nowa).

    Partii NIE porównujemy: payload z formularza nie niesie wiarygodnie pełnego
    zbioru partii pozycji wielopartyjnej/komponentowej (70/30), a alokacja
    zamrożonej pozycji i tak jest brana z bazy (payload ignorowany). Blokujemy
    tylko usunięcie oraz zmianę ilości/receptury — te front niesie wiernie.
    """
    incoming_by_id = {str(l.get("id") or ""): l for l in incoming if l.get("id")}
    errors: list[str] = []
    for ex in existing:
        qd = int(ex.get("qty_done") or 0)
        if qd <= 0:
            continue
        lid = str(ex.get("id") or "")
        nl = incoming_by_id.get(lid)
        if nl is None:
            errors.append(
                f"Pozycja rozpoczęta ({qd} szt. spakowane) — nie można jej "
                f"usunąć z planu."
            )
            continue
        if int(nl.get("qty") or 0) != int(ex.get("qty") or 0):
            errors.append(
                f"Pozycja rozpoczęta ({qd} szt.) — nie można zmienić ilości."
            )
        if str(nl.get("recipe_id") or "") != str(ex.get("recipe_id") or ""):
            errors.append("Pozycja rozpoczęta — nie można zmienić receptury.")
    return errors


def _restore_reservations(conn, plan_id: str, skip_line_ids: set | None = None) -> None:
    """Zwalnia rezerwacje (kg_reserved) pozycji planu. ``skip_line_ids`` —
    pozycje ZAMROŻONE (wyprodukowane): ich rezerwacji nie ruszamy, bo zostają
    w planie nietknięte."""
    old_lines = cx_query_all(
        conn, "SELECT * FROM production_plan_lines WHERE plan_id=%s "
        "ORDER BY position, id", (plan_id,)
    )
    per_line_kg: list[Dict[str, float]] = []
    touched_ids: set[str] = set()
    for old in old_lines:
        if skip_line_ids and old.get("id") in skip_line_ids:
            continue
        ba = old.get("batch_allocation") or {}
        if isinstance(ba, str):
            try:
                ba = json.loads(ba)
            except Exception:
                ba = {}
        kg_map = _allocation_kg_per_batch(ba if isinstance(ba, dict) else {})
        # Skany zjadły już część rezerwacji (przyprawione schodzi przy skanie) — oddajemy resztę.
        from app.services.przyprawione_skan_service import zjedzona_rezerwacja
        for bid, kg in zjedzona_rezerwacja(old).items():
            if bid in kg_map:
                kg_map[bid] = max(0.0, kg_map[bid] - kg)
        per_line_kg.append(kg_map)
        touched_ids.update(kg_map.keys())
    # Lock all touched rows in deterministic order first
    for bid in sorted(touched_ids):
        cx_query_one(
            conn, "SELECT id FROM seasoned_meat WHERE id=%s FOR UPDATE", (bid,)
        )
    for kg_map in per_line_kg:
        for bid, kg_back in kg_map.items():
            if kg_back > 0:
                # Plan był rezerwacją — zwracamy kg_reserved bez ruszania
                # kg_available/kg_used (konsumpcja dzieje się dopiero w
                # finish_day).
                cx_execute(
                    conn,
                    """
                    UPDATE seasoned_meat
                    SET kg_reserved = GREATEST(0, COALESCE(kg_reserved, 0) - %s)
                    WHERE id = %s
                    """,
                    (kg_back, bid),
                )


def get_plan(plan_id: str) -> Dict:
    """Jeden plan z pozycjami — dla wydruku karty produkcji.

    Karta ciągnie POJEDYNCZY plan po id; bez tej funkcji front musiałby
    pobierać wszystkie plany i filtrować po stronie przeglądarki."""
    plan = query_one("SELECT * FROM production_plans WHERE id = %s", (plan_id,))
    if not plan:
        raise HTTPException(404, "Plan nie znaleziony")
    plan["lines"] = query_all(
        "SELECT * FROM production_plan_lines WHERE plan_id = %s "
        "ORDER BY priorytet DESC, position, id",
        (plan_id,),
    )
    _attach_pallets(plan["lines"])
    return plan


def _attach_pallets(lines: List[Dict]) -> None:
    """Palety pozycji (plan z PROTRIMA) — `line["pallets"]`, w kolejności."""
    from app.services import seasoned_pallets_service as palety
    with transaction() as conn:
        by_line = palety.line_pallets(conn, [ln["id"] for ln in lines])
    for ln in lines:
        ln["pallets"] = by_line.get(ln["id"], [])


def list_plans() -> List[Dict]:
    plans = query_all("SELECT * FROM production_plans ORDER BY created_at DESC")
    for p in plans:
        p["lines"] = query_all(
            "SELECT * FROM production_plan_lines WHERE plan_id = %s "
            "ORDER BY priorytet DESC, position, id", (p["id"],)
        )
    _attach_pallets([ln for p in plans for ln in p["lines"]])
    from app.services import seasoned_pallets_service as palety
    summary = palety.plans_summary([p["id"] for p in plans])
    for p in plans:
        p["summary"] = summary[p["id"]]
    return plans


def _prepare_line_pallets(conn, numbered_lines, gate: bool, plan_id: str | None = None) -> Dict[int, list]:
    """Palety pozycji planu z PROTRIMA — przed blokadą partii i alokacją.

    `numbered_lines` = [(nr pozycji w formularzu, PlanLineCreate)]. Plan
    z blokadą palet nie bierze mięsa bez palety; kebab z kilku rodzajów
    mięsa potrzebuje palety każdego rodzaju."""
    from app.services import seasoned_pallets_service as palety
    by_line: Dict[int, list] = {}
    for n, line in numbered_lines:
        if not line.recipe_name:
            line.recipe_name = _resolve_line_names(conn, line)[0]
        nazwa = line.recipe_name or line.product_type_name or "pozycja"
        if not line.pallet_ids:
            if gate:
                raise HTTPException(
                    400,
                    f"Pozycja {n} ({nazwa}): wybierz palety — plan z kontrolą palet "
                    "nie bierze mięsa bez palety",
                )
            continue
        rows = palety.resolve_line_pallets(conn, line, plan_id=plan_id)
        by_line[id(line)] = rows
        if line.from_remainders:
            suma = round(sum(float(r.get("kg_weighed") or 0) for r in rows), 3)
            kg_pu = float(line.kg_per_unit or 0)
            if line.qty * kg_pu > suma + SEASONED_SHORTFALL_TOL_KG:
                pelne = int(suma // kg_pu) if kg_pu > 0 else 0
                slowo = ("pełna sztuka" if pelne == 1 else
                         "pełne sztuki" if 2 <= pelne % 10 <= 4 and not 12 <= pelne % 100 <= 14 else
                         "pełnych sztuk")
                raise HTTPException(
                    400,
                    f"Pozycja {n} ({nazwa}): końcówki ważą {palety._fmt_kg(suma)} kg — to {pelne} {slowo} "
                    f"po {palety._fmt_kg(kg_pu)} kg, a pozycja ma {line.qty}",
                )
        comps = _line_components(conn, line)
        if comps:
            maty = {r.get("material_type_id") or "" for r in rows}
            udzialy = "/".join(f"{float(c.get('pct') or 0):g}" for c in comps)
            for c in comps:
                if (c.get("materialTypeId") or "") not in maty:
                    mat = c.get("materialName") or c.get("name") or c.get("materialTypeId") or "?"
                    raise HTTPException(
                        400,
                        f"Pozycja {n} ({nazwa}): brak palety z mięsem {mat} — kebab {udzialy} "
                        "potrzebuje palet każdego rodzaju",
                    )
    return by_line


def _frozen_line_pallets(conn, plan_id: str, lines: List[PlanLineCreate], frozen_ids: set) -> None:
    """Palety pozycji, którą hala już zaczęła: można DOŁOŻYĆ (np. paleta
    zważyła mniej), nie można zdjąć — inaczej zapis gubiłby je po cichu
    (przegląd B, I2). Pusty `palletIds` (stary MES) zostawia palety bez zmian."""
    from app.services import seasoned_pallets_service as palety
    for n, line in enumerate(lines, start=1):
        lid = str(line.id or "")
        if lid not in frozen_ids or not line.pallet_ids:
            continue
        juz = [r["pallet_id"] for r in cx_query_all(
            conn, "SELECT pallet_id FROM plan_line_pallets WHERE plan_line_id=%s ORDER BY position", (lid,))]
        zdjete = [pid for pid in juz if pid not in line.pallet_ids]
        if zdjete:
            nry = [str(r["pallet_no"]) for r in cx_query_all(
                conn, "SELECT pallet_no FROM seasoned_pallets WHERE id = ANY(%s) ORDER BY pallet_no", (zdjete,))]
            raise HTTPException(
                400,
                f"Pozycja {n} ({line.recipe_name or line.recipe_id}) jest już w produkcji — palet nie można "
                f"z niej zdejmować (P{', P'.join(nry)}), można tylko dołożyć",
            )
        nowe = [pid for pid in line.pallet_ids if pid not in juz]
        if not nowe:
            continue
        palety.resolve_line_pallets(conn, line.model_copy(update={"pallet_ids": nowe}), plan_id=plan_id)
        for i, pid in enumerate(nowe, start=len(juz) + 1):
            cx_execute(
                conn,
                "INSERT INTO plan_line_pallets (plan_line_id, pallet_id, position) VALUES (%s,%s,%s) "
                "ON CONFLICT DO NOTHING",
                (lid, pid, i),
            )


def _is_remainders_pm(line: PlanLineCreate) -> bool:
    """Pozycja z końcówek KILKU partii — sztuki PM. Z jednej partii: zwykła."""
    return bool(line.from_remainders) and len(set(line.seasoned_batch_ids or [])) > 1


def _remainders_allocation(
    line: PlanLineCreate, pallets: list, locked: Dict[str, Dict]
) -> tuple[list[str], dict, str | None, str]:
    """Wszystkie sztuki pozycji z końcówek to jeden kubełek PM (MIXED_KEY,
    numer nadaje aktywacja). Kg części brane po kolei z palet, do ich wagi
    i wolnego stanu partii. Mutuje ``locked`` jak pozostałe alokacje."""
    kg_pu = float(line.kg_per_unit or 0)
    need = round(int(line.qty) * kg_pu, 3)
    free = {
        bid: max(0.0, float(row.get("kg_available") or 0) - float(row.get("kg_reserved") or 0))
        for bid, row in locked.items()
    }
    parts: dict[str, dict] = {}
    nos: list[str] = []
    for p in pallets:
        if need <= 1e-6:
            break
        bid = p.get("seasoned_meat_id")
        take = min(need, float(p.get("kg_weighed") or 0), free.get(bid, 0.0))
        if take <= 1e-6:
            continue
        free[bid] -= take
        need = round(need - take, 3)
        b_no = p.get("batch_no") or ""
        part = parts.setdefault(b_no, {"kg": 0.0, "batch_id": bid})
        part["kg"] = round(float(part["kg"]) + take, 3)
        if b_no not in nos:
            nos.append(b_no)
    if need > SEASONED_SHORTFALL_TOL_KG:
        raise HTTPException(
            400,
            f"Końcówki pozycji {line.recipe_name or line.recipe_id} mają w magazynie za mało mięsa "
            f"— brakuje {need:.0f} kg (inne plany mogły je zarezerwować)",
        )
    allocation = {MIXED_KEY: {"pieces": int(line.qty), "kg": round(int(line.qty) * kg_pu, 3), "parts": parts}}
    for bid, kg in _allocation_kg_per_batch(allocation).items():
        row = locked.get(bid)
        if row is not None:
            row["kg_reserved"] = float(row.get("kg_reserved") or 0) + kg
    first = next(iter(parts.values()), {})
    return nos, allocation, first.get("batch_id"), (nos[0] if nos else "")


def _insert_line(
    conn,
    plan_id: str,
    line: PlanLineCreate,
    line_kg: float,
    recipe_name: str,
    product_type_name: str,
    packaging_name: str,
    primary_batch_id: str | None,
    primary_batch_no: str,
    all_batch_nos: list[str],
    allocation: dict,
    position: int = 0,
) -> str:
    line_id = str(getattr(line, "id", "") or "") or cuid()
    cx_execute(
        conn,
        """
        INSERT INTO production_plan_lines
            (id, plan_id, position, qty, kg_per_unit, total_kg,
             product_type_id, product_type_name, recipe_id, recipe_name,
             packaging_id, packaging_name, seasoned_batch_id, seasoned_batch_no,
             seasoned_batch_nos, batch_allocation,
             client_order_id, client_order_no, client_order_line_id, client_name,
             kg_assigned, status)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s,%s,%s,%s)
        """,
        (
            # Zachowaj id pozycji z DTO (edycja planu — dopasowanie i qty_done);
            # brak = nowa pozycja → nowy cuid.
            line_id,
            plan_id,
            position,
            line.qty,
            line.kg_per_unit,
            line_kg,
            line.product_type_id or None,
            product_type_name or None,
            line.recipe_id,
            recipe_name,
            line.packaging_id or None,
            packaging_name or None,
            primary_batch_id,
            primary_batch_no or None,
            all_batch_nos,
            json.dumps(allocation),
            line.client_order_id or None,
            line.client_order_no or None,
            line.client_order_line_id or None,
            line.client_name or None,
            line_kg if primary_batch_id else 0,
            "assigned" if primary_batch_id else "pending",
        ),
    )
    if getattr(line, "pallet_ids", None):
        from app.services import seasoned_pallets_service as palety
        palety.write_line_pallets(conn, line_id, list(line.pallet_ids))
    return line_id


def _resolve_line_names(conn, line: PlanLineCreate) -> tuple[str, str, str]:
    recipe_name = line.recipe_name
    product_type_name = line.product_type_name
    packaging_name = line.packaging_name
    if not recipe_name and line.recipe_id:
        r = cx_query_one(
            conn,
            "SELECT name, product_type_name FROM recipes WHERE id=%s",
            (line.recipe_id,),
        )
        if r:
            recipe_name = r["name"] or ""
            if not product_type_name:
                product_type_name = r.get("product_type_name") or ""
    if not packaging_name and line.packaging_id:
        pkg = cx_query_one(
            conn, "SELECT name FROM packaging WHERE id=%s", (line.packaging_id,)
        )
        if pkg:
            packaging_name = pkg["name"] or ""
    return recipe_name, product_type_name, packaging_name


def create_plan(dto: ProductionPlanCreate) -> Dict:
    if not dto.plan_date:
        raise HTTPException(400, "Brak daty planu (planDate)")
    valid_lines = [
        l for l in dto.lines if l.recipe_id and l.qty > 0 and l.kg_per_unit > 0
    ]
    if not valid_lines:
        raise HTTPException(400, "Brak poprawnych pozycji")

    total_kg = sum(l.qty * l.kg_per_unit for l in valid_lines)
    total_units = sum(l.qty for l in valid_lines)

    with transaction() as conn:
        pallets_by_line = _prepare_line_pallets(
            conn, list(enumerate(valid_lines, start=1)), bool(dto.pallet_gate))
        # Lock every seasoned_meat row required by the plan up-front,
        # in deterministic order, to avoid deadlocks between concurrent
        # plan creates.
        locked = _lock_seasoned_batches(conn, _plan_batch_ids(conn, valid_lines))

        # Walidacja: czy zaznaczone partie mają wystarczająco kg na wszystkie linie?
        # Jeśli nie — rzuć 400 PRZED nadaniem numeru planu i utworzeniem rekordu.
        shortfalls = _check_plan_shortfalls(conn, valid_lines, locked, szkic=True)
        if shortfalls:
            raise HTTPException(
                400,
                "Niewystarczająca ilość mięsa — plan nie został utworzony:\n"
                + "\n".join("• " + s for s in shortfalls),
            )

        # Spójna numeracja procesu: ROZ/dd/mm/rr (rozbiór), MAS/… (masowanie),
        # PROD/… (produkcja). Stare plany zostają z prefiksem PP.
        plan_no = next_dated_no(conn, "PROD", dto.plan_date)

        plan = cx_execute_returning(
            conn,
            """
            INSERT INTO production_plans
                (id, plan_no, plan_date, total_kg, total_units,
                 status, notes, created_at, pallet_gate)
            VALUES (%s,%s,%s,%s,%s,'draft',%s,%s,%s)
            RETURNING *
            """,
            (
                cuid(),
                plan_no,
                dto.plan_date,
                round(total_kg, 3),
                total_units,
                dto.notes or None,
                now_iso(),
                bool(dto.pallet_gate),
            ),
        )
        assert plan is not None

        for pos, line in enumerate(valid_lines, start=1):
            line_kg = round(line.qty * line.kg_per_unit, 3)
            recipe_name, product_type_name, packaging_name = _resolve_line_names(
                conn, line
            )
            comps = _line_components(conn, line)
            if _is_remainders_pm(line):
                nos, allocation, primary_id, primary_no = _remainders_allocation(
                    line, pallets_by_line.get(id(line), []), locked)
            elif comps:
                # Selected batches (or automatic FEFO) in component proportions.
                nos, allocation, primary_id, primary_no = (
                    _compute_component_allocation(conn, line, comps, locked=locked)
                )
                for bid, kg in _allocation_kg_per_batch(allocation).items():
                    locked[bid]["kg_reserved"] = float(locked[bid].get("kg_reserved") or 0) + kg
            else:
                nos, allocation, primary_id, primary_no = _compute_allocation(
                    conn, line, line_kg, locked
                )
            _insert_line(
                conn,
                plan["id"],
                line,
                line_kg,
                recipe_name,
                product_type_name,
                packaging_name,
                primary_id,
                primary_no,
                nos,
                allocation,
                pos,
            )
            _apply_reservations(conn, allocation)

        plan["lines"] = cx_query_all(
            conn,
            "SELECT * FROM production_plan_lines WHERE plan_id = %s "
            "ORDER BY position, id",
            (plan["id"],),
        )
    logger.info("plan.created", extra={"plan_id": plan["id"], "total_kg": total_kg})
    return plan


def update_plan(plan_id: str, dto: ProductionPlanCreate) -> Dict:
    valid_lines = [
        l for l in dto.lines if l.recipe_id and l.qty > 0 and l.kg_per_unit > 0
    ]

    with transaction() as conn:
        plan = cx_query_one(
            conn, "SELECT * FROM production_plans WHERE id=%s FOR UPDATE", (plan_id,)
        )
        if not plan:
            raise HTTPException(404, "Plan nie znaleziony")
        if plan["status"] not in ("draft", "active"):
            raise HTTPException(
                400, "Edytować można tylko plan w statusie Szkic lub Aktywny."
            )

        # Żywy stan pozycji (FOR UPDATE) — blokady liczymy od realnego qty_done
        # (nie z payloadu; tablet mógł spakować więcej między załadowaniem a zapisem).
        old_lines = cx_query_all(
            conn,
            "SELECT id, qty_done, recipe_id, qty, total_kg, position, priorytet, przeniesiono_z, "
            "EXISTS (SELECT 1 FROM finished_units u WHERE u.plan_line_id = l.id "
            "        AND u.status <> 'planned') AS scanned "
            "FROM production_plan_lines l WHERE plan_id=%s FOR UPDATE",
            (plan_id,),
        )
        # Pozycja zamrożona = hala ją zaczęła: wpis postępu ALBO zeskanowana
        # sztuka (skan nie podbija qty_done — przegląd B, I3d).
        produced_ids = {r["id"] for r in old_lines if int(r.get("qty_done") or 0) > 0 or r.get("scanned")}

        edit_errs = validate_plan_edit(
            [
                {"id": r["id"], "qty_done": r.get("qty_done"),
                 "qty": r.get("qty"), "recipe_id": r.get("recipe_id")}
                for r in old_lines
            ],
            [{"id": l.id, "qty": l.qty, "recipe_id": l.recipe_id} for l in valid_lines],
        )
        if edit_errs:
            raise HTTPException(
                400, "Nie można zapisać zmian:\n• " + "\n• ".join(edit_errs)
            )

        # Pozycje ZAMROŻONE (qty_done>0) zostają w bazie NIETKNIĘTE (wiersz +
        # alokacja + rezerwacja + PM na sztukach). Przebudowujemy i re-rezerwujemy
        # WYŁĄCZNIE pozycje edytowalne (bez produkcji). Totale planu = edytowalne
        # (payload) + zamrożone (z bazy — payload zamrożonych jest ignorowany).
        editable_lines = [l for l in valid_lines if str(l.id or "") not in produced_ids]
        frozen_rows = [r for r in old_lines if r["id"] in produced_ids]
        pallets_by_line = _prepare_line_pallets(
            conn,
            [(i, l) for i, l in enumerate(valid_lines, start=1) if str(l.id or "") not in produced_ids],
            bool(plan.get("pallet_gate")),
            plan_id=plan_id,
        )
        _frozen_line_pallets(conn, plan_id, valid_lines, produced_ids)
        aktywny = (plan.get("status") or "") == "active"
        units_sync: Dict[str, Any] = {"reprint": [], "invalidated": [], "added": 0}
        nowe_ids = {str(l.id or "") for l in editable_lines if l.id}
        if aktywny:
            # Pozycje usunięte z aktywnego planu: ich niewyprodukowane sztuki
            # znikają, a wydrukowane etykiety są nazwane do wyrzucenia.
            for r in old_lines:
                if r["id"] in produced_ids or r["id"] in nowe_ids:
                    continue
                for u in cx_query_all(
                    conn,
                    "DELETE FROM finished_units WHERE plan_line_id=%s AND status='planned' "
                    "RETURNING id, qr_seq, batch_no, label_printed_at",
                    (r["id"],),
                ):
                    if u.get("label_printed_at"):
                        units_sync["invalidated"].append({"id": u["id"], "qrSeq": u.get("qr_seq"),
                                                          "batchNo": u.get("batch_no") or "", "linePosition": r.get("position")})
        total_kg = round(
            sum(l.qty * l.kg_per_unit for l in editable_lines)
            + sum(float(r.get("total_kg") or 0) for r in frozen_rows),
            3,
        )
        total_units = (
            sum(l.qty for l in editable_lines)
            + sum(int(r.get("qty") or 0) for r in frozen_rows)
        )

        _restore_reservations(conn, plan_id, skip_line_ids=produced_ids)
        cx_execute(
            conn,
            "DELETE FROM plan_line_pallets WHERE plan_line_id IN ("
            "SELECT id FROM production_plan_lines WHERE plan_id=%s AND COALESCE(qty_done,0)=0)",
            (plan_id,),
        )
        cx_execute(
            conn,
            "DELETE FROM production_plan_lines WHERE plan_id=%s AND COALESCE(qty_done,0)=0",
            (plan_id,),
        )

        cx_execute(
            conn,
            """
            UPDATE production_plans
            SET plan_date=%s, total_kg=%s, total_units=%s, notes=%s
            WHERE id=%s
            """,
            (dto.plan_date, round(total_kg, 3), total_units, dto.notes or None, plan_id),
        )

        locked = _lock_seasoned_batches(conn, _plan_batch_ids(conn, editable_lines))

        # Walidacja braków tylko dla pozycji edytowalnych — zamrożone mają
        # rezerwacje utrzymane (nie zwalniamy ich), więc ich partie nie są tu liczone.
        shortfalls = _check_plan_shortfalls(conn, editable_lines, locked, szkic=not aktywny)
        if shortfalls:
            raise HTTPException(
                400,
                "Niewystarczająca ilość mięsa — plan nie został zaktualizowany:\n"
                + "\n".join("• " + s for s in shortfalls),
            )

        # Pozycja porządkowa z PEŁNEJ listy formularza — zamrożone pozycje
        # zostają w bazie, więc ich kolejność trzeba tylko odświeżyć.
        pos_by_line_id = {
            str(l.id or ""): i for i, l in enumerate(valid_lines, start=1)
        }
        for l in valid_lines:
            lid = str(l.id or "")
            if lid and lid in produced_ids:
                cx_execute(
                    conn,
                    "UPDATE production_plan_lines SET position=%s WHERE id=%s",
                    (pos_by_line_id[lid], lid),
                )

        oznaczenia = {str(r["id"]): r for r in old_lines if r.get("priorytet") or r.get("przeniesiono_z")}
        for pos, line in enumerate(editable_lines, start=1):
            pos = pos_by_line_id.get(str(line.id or ""), pos)
            line_kg = round(line.qty * line.kg_per_unit, 3)
            recipe_name, product_type_name, packaging_name = _resolve_line_names(
                conn, line
            )
            comps = _line_components(conn, line)
            if _is_remainders_pm(line):
                nos, allocation, primary_id, primary_no = _remainders_allocation(
                    line, pallets_by_line.get(id(line), []), locked)
            elif comps:
                nos, allocation, primary_id, primary_no = (
                    _compute_component_allocation(conn, line, comps, locked=locked)
                )
                for bid, kg in _allocation_kg_per_batch(allocation).items():
                    locked[bid]["kg_reserved"] = float(locked[bid].get("kg_reserved") or 0) + kg
            else:
                nos, allocation, primary_id, primary_no = _compute_allocation(
                    conn, line, line_kg, locked
                )
            nowa_id = _insert_line(
                conn,
                plan_id,
                line,
                line_kg,
                recipe_name,
                product_type_name,
                packaging_name,
                primary_id,
                primary_no,
                nos,
                allocation,
                pos,
            )
            # Pozycja powstaje od nowa — oznaczenia, których nie ma w formularzu, przenosimy ze starej.
            stara = oznaczenia.get(str(line.id or ""))
            if stara:
                cx_execute(conn, "UPDATE production_plan_lines SET priorytet=%s, przeniesiono_z=%s WHERE id=%s",
                           (bool(stara.get("priorytet")), stara.get("przeniesiono_z"), nowa_id))
            _apply_reservations(conn, allocation)
            if aktywny:
                # Plan już wysłany: sztuki idą za planem w TEJ transakcji —
                # nic nie zależy od drugiego wywołania klienta (przegląd B, I3a).
                from app.services.finished_units_service import sync_units_cx
                wynik = sync_units_cx(conn, nowa_id)
                units_sync["reprint"].extend(wynik.get("reprint") or [])
                units_sync["invalidated"].extend(wynik.get("invalidated") or [])
                units_sync["added"] += int(wynik.get("added") or 0)

        updated = cx_query_one(
            conn, "SELECT * FROM production_plans WHERE id=%s", (plan_id,)
        )
        assert updated is not None
        updated["lines"] = cx_query_all(
            conn,
            "SELECT * FROM production_plan_lines WHERE plan_id=%s "
            "ORDER BY position, id",
            (plan_id,),
        )
    updated["unitsSync"] = units_sync
    logger.info("plan.updated", extra={"plan_id": plan_id})
    return updated


def ensure_pm_assigned(conn, line_row: Dict) -> dict:
    """Zwróć batch_allocation linii z realnym numerem PM zamiast sentinela
    MIXED_KEY (jeśli trzeba — nadaje numer i zapisuje linię).

    Wołane przy aktywacji planu (wtedy etykiety i magazyn widzą już PM)
    oraz defensywnie z finished_units / finish_day, na wypadek linii
    aktywowanych starszym kodem.
    """
    ba = line_row.get("batch_allocation") or {}
    if isinstance(ba, str):
        try:
            ba = json.loads(ba)
        except Exception:
            ba = {}
    if not isinstance(ba, dict):
        return {}
    if MIXED_KEY not in ba:
        return ba
    pm_no = production_mixed_batch_no(next_seq("pm_seq"))
    ba[pm_no] = ba.pop(MIXED_KEY)
    cx_execute(
        conn,
        "UPDATE production_plan_lines SET batch_allocation=%s WHERE id=%s",
        (json.dumps(ba), line_row["id"]),
    )
    logger.info(
        "plan.pm_assigned",
        extra={"plan_line_id": line_row.get("id"), "pm_no": pm_no},
    )
    return ba


def _assign_pm_numbers(conn, plan_id: str) -> None:
    """Nadaj numery PM wszystkim liniom planu z kubełkiem sztuk mieszanych."""
    lines = cx_query_all(
        conn,
        "SELECT id, batch_allocation FROM production_plan_lines WHERE plan_id=%s",
        (plan_id,),
    )
    for ln in lines:
        ensure_pm_assigned(conn, ln)


def update_plan_status(plan_id: str, status: str) -> Dict[str, bool]:
    with transaction() as conn:
        if status == "active":
            lines = cx_query_all(
                conn,
                "SELECT * FROM production_plan_lines WHERE plan_id = %s "
            "ORDER BY position, id",
                (plan_id,),
            )
            errors = []
            for line in lines:
                total_kg = float(line.get("total_kg") or 0)
                if total_kg <= 0:
                    continue
                ba = line.get("batch_allocation") or {}
                if isinstance(ba, str):
                    try:
                        ba = json.loads(ba)
                    except Exception:
                        ba = {}
                allocated_kg = (
                    sum(float(v.get("kg", 0) or 0) for v in ba.values())
                    if isinstance(ba, dict)
                    else 0
                )
                if allocated_kg < total_kg - SEASONED_SHORTFALL_TOL_KG:
                    name = (
                        line.get("recipe_name")
                        or line.get("product_type_name")
                        or "pozycja"
                    )
                    shortfall = round(total_kg - allocated_kg, 3)
                    errors.append(f'"{name}" brakuje {shortfall} kg mięsa')
            if errors:
                raise HTTPException(
                    400,
                    "Niewystarczająca ilość mięsa — dostosuj plan przed aktywacją:\n"
                    + "; ".join(errors),
                )
            # Sztuki mieszane dostają realny numer PM dopiero teraz —
            # od aktywacji etykiety i magazyn widzą ten sam numer.
            _assign_pm_numbers(conn, plan_id)
        # Zamknięcie planu (done/cancelled/draft) musi zwolnić rezerwacje
        # na seasoned_meat. finish_day robi to samodzielnie; ale gdy biuro
        # ręcznie ustawi status na 'done' / 'cancelled' / cofnie do 'draft',
        # rezerwacje muszą wrócić do puli.
        if status in ("done", "cancelled", "draft"):
            _restore_reservations(conn, plan_id)
        cx_execute(
            conn,
            "UPDATE production_plans SET status=%s WHERE id=%s",
            (status, plan_id),
        )
    logger.info("plan.status_updated", extra={"plan_id": plan_id, "status": status})
    return {"ok": True}


def settle_balance(plan_id: str) -> list:
    """Bilans partii planu z blokadą palet — po potwierdzeniu biura, raz.

    Wołany z office_confirm, a ręcznie (POST /settle-balance), gdy bilans
    przy potwierdzeniu się nie udał (np. rezerwacje innych planów)."""
    from app.services import seasoned_pallets_service as palety
    with transaction() as conn:
        plan = cx_query_one(
            conn, "SELECT id, plan_no, pallet_gate, status FROM production_plans WHERE id=%s FOR UPDATE",
            (plan_id,))
        if not plan:
            raise HTTPException(404, "Plan nie znaleziony")
        if not plan.get("pallet_gate"):
            raise HTTPException(409, "Plan nie ma kontroli palet — nie ma bilansu palet")
        if plan.get("status") != "done":
            raise HTTPException(409, "Bilans robi się po potwierdzeniu planu przez biuro")
        if cx_query_one(conn, "SELECT 1 FROM plan_batch_balance WHERE plan_id=%s LIMIT 1", (plan_id,)):
            raise HTTPException(409, "Bilans tego planu już jest")
        return palety.settle_plan_balance(conn, plan_id, plan.get("plan_no") or "")


def set_pallet_gate(plan_id: str, enabled: bool) -> Dict[str, Any]:
    """Blokada palet w planie (plan produkcji, 26.11.2026) — tylko w szkicu:
    włączenie jej w trakcie produkcji zatrzymałoby skan sztuk z palet, których
    nikt nie zeskanował przy wywozie."""
    row = query_one("SELECT status FROM production_plans WHERE id=%s", (plan_id,))
    if not row:
        raise HTTPException(404, "Plan nie znaleziony")
    if (row.get("status") or "draft") != "draft":
        raise HTTPException(409, "Blokadę palet zmienia się tylko w szkicu planu")
    with transaction() as conn:
        cx_execute(conn, "UPDATE production_plans SET pallet_gate=%s WHERE id=%s", (bool(enabled), plan_id))
    return {"ok": True, "planId": plan_id, "palletGate": bool(enabled)}


def delete_plan(plan_id: str) -> Dict[str, bool]:
    """Usuń plan, którego nikt jeszcze nie zaczął robić.

    POWÓD ISTNIENIA: plan wpisany omyłkowo albo na zły dzień zostawał
    w systemie na zawsze — dało się go najwyżej anulować, więc lista puchła
    od pozycji, których nigdy nie było.

    Usuwamy TYLKO to, po czym nie ma śladu na hali: szkic albo plan aktywny,
    z którego nie wyprodukowano ani jednej sztuki. Plan wykonany zostaje —
    jest zapisem tego, co zakład faktycznie zrobił.

    Rezerwacje mięsa oddajemy do puli PRZED usunięciem: kilogramy wiszą na
    `seasoned_meat.kg_reserved` i zniknęłyby razem z planem, a nikt by ich
    potem nie odzyskał.

    Numer planu zostaje luką w serii — plan bez wyprodukowanej sztuki nie ma
    karty produkcji ani etykiet, więc nie ma czego z tym numerem wiązać.
    """
    with transaction() as conn:
        plan = cx_query_one(
            conn, "SELECT id, plan_no, status FROM production_plans WHERE id=%s FOR UPDATE",
            (plan_id,),
        )
        if not plan:
            raise HTTPException(404, "Nie ma takiego planu")

        if plan["status"] == "done":
            raise HTTPException(
                400,
                f"Plan {plan['plan_no']} jest wykonany — zostaje jako zapis produkcji. "
                "Usuwać można tylko plan, z którego nic nie zrobiono.",
            )

        zrobione = cx_query_one(
            conn,
            "SELECT COUNT(*) AS n, COALESCE(SUM(qty_done),0) AS szt "
            "FROM production_plan_lines WHERE plan_id=%s AND COALESCE(qty_done,0) > 0",
            (plan_id,),
        ) or {}
        if int(zrobione.get("n") or 0) > 0:
            raise HTTPException(
                400,
                f"Plan {plan['plan_no']} jest już w trakcie — hala wyprodukowała "
                f"{int(zrobione.get('szt') or 0)} szt. Usunąć można tylko plan nieruszony.",
            )

        # Kolejność ma znaczenie: najpierw oddaj kilogramy, potem kasuj wiersze,
        # z których wiadomo, ile oddać.
        _restore_reservations(conn, plan_id)
        cx_execute(conn, "DELETE FROM production_plan_lines WHERE plan_id=%s", (plan_id,))
        cx_execute(conn, "DELETE FROM production_plans WHERE id=%s", (plan_id,))

    logger.info("plan.deleted", extra={"plan_id": plan_id, "plan_no": plan.get("plan_no")})
    return {"ok": True}


def update_line_progress(
    plan_id: str,
    line_id: str,
    qty_done: int,
    line_status: str,
    worker_entries: list[dict],
) -> Dict:
    """Zapisz postęp linii produkcji — wywoływane z tabletu po każdym wpisie."""
    line = query_one(
        "SELECT id, plan_id, qty, qty_done, kg_per_unit, recipe_id, recipe_name, "
        "worker_entries, packaging_id, packaging_used "
        "FROM production_plan_lines WHERE id=%s AND plan_id=%s",
        (line_id, plan_id),
    )
    if not line:
        raise HTTPException(404, "Linia planu nie znaleziona")

    max_qty = int(line["qty"] or 0)
    qty_done = max(0, min(int(qty_done or 0), max_qty))
    status = (line_status or "PLANNED").upper()
    if status not in ("PLANNED", "IN_PROGRESS", "DONE"):
        status = "PLANNED"
    # Dopasuj status do qty_done (samo-korygujący)
    if qty_done >= max_qty and max_qty > 0:
        status = "DONE"
    elif qty_done > 0:
        status = "IN_PROGRESS"
    else:
        status = "PLANNED"

    with transaction() as conn:
        # PRÓG SKANU: sztuka zeskanowana leży już na magazynie wyrobu gotowego
        # (`book_scanned_unit`), więc `qty_done` nie może zejść poniżej liczby
        # zeskanowanych. Nadwyżkę wpisaną przez pomyłkę wolno skasować — skan
        # jednej sztuki NIE zamraża całej pozycji. Poniżej progu zostaje
        # przepisanie pracy komu innemu (`move_line_pieces`).
        zeskanowane = int((cx_query_one(
            conn,
            "SELECT count(*) AS n FROM finished_units "
            "WHERE plan_line_id=%s AND status <> 'planned'",
            (line_id,),
        ) or {}).get("n") or 0)
        if qty_done < zeskanowane:
            raise HTTPException(
                409,
                f"Na tej pozycji zeskanowano już {zeskanowane} szt. — niżej nie zejdziesz. "
                "Sztuki są na magazynie wyrobu gotowego; można je tylko przepisać "
                "na innego pracownika.",
            )

        # Tuleje schodzą RAZEM z zapisem sztuk (jedna sztuka = jedna tuleja).
        # W tej samej transakcji, żeby stan i postęp zmieniły się razem albo
        # wcale. Brak tulei na stanie nie blokuje zapisu — patrz komentarz
        # w line_packaging_service.
        from app.services.line_packaging_service import sync_line_packaging
        packaging_used = sync_line_packaging(conn, line, qty_done)

        rowcount = cx_execute_rowcount(
            conn,
            """
            UPDATE production_plan_lines
            SET qty_done = %s,
                line_status = %s,
                worker_entries = %s::jsonb,
                packaging_used = %s,
                progress_updated_at = now()
            WHERE id = %s
            """,
            (qty_done, status, json.dumps(worker_entries or []), packaging_used, line_id),
        )
        # Wąski wyścig: edycja planu mogła skasować/odtworzyć wiersz między
        # odczytem a UPDATE (READ COMMITTED). Nie chowaj zgubionego skanu —
        # zgłoś, żeby tablet ponowił, zamiast po cichu tracić qty_done.
        if rowcount == 0:
            raise HTTPException(
                409,
                "Linia planu zmieniła się w trakcie zapisu (plan był edytowany) "
                "— odśwież i zapisz postęp ponownie.",
            )

        # Log przebiegu dnia — w TEJ SAMEJ transakcji co postęp. Rollback
        # zapisu musi zabrać zdarzenie ze sobą, inaczej uczenie policzyłoby
        # pracę, której nie ma.
        from app.services.production_events_service import changed_worker, record_work_event
        delta = qty_done - int(line.get("qty_done") or 0)
        kto_id, kto_nazwa = changed_worker(
            list(line.get("worker_entries") or []), worker_entries or []
        )
        record_work_event(conn, plan_id, line, delta, kto_id, kto_nazwa)
    logger.info(
        "plan.line_progress",
        extra={"plan_id": plan_id, "line_id": line_id, "qty_done": qty_done, "status": status},
    )
    return {
        "ok": True,
        "line_id": line_id,
        "qty_done": qty_done,
        "line_status": status,
    }


def move_line_pieces(
    plan_id: str,
    line_id: str,
    from_worker_id: str,
    to_worker_id: str,
    pieces: int,
    by: str = "",
    to_worker_name: str = "",
) -> Dict[str, Any]:
    """Przepisz sztuki z jednego pracownika na drugiego (pomyłka operatora).

    Operator liczy w rękawicy, na jednym ekranie — „nie ta osoba" wychodzi
    zwykle dopiero pod koniec pozycji, czasem po jej zamknięciu. Kilogramy idą
    prosto do wypłaty, więc poprawka musi być możliwa na hali.

    Przenosimy WYŁĄCZNIE przypisanie: `qty_done` i `packaging_used` zostają bez
    zmian. Sztuki są zrobione, tuleje zeszły — zmienia się tylko to, komu je
    liczymy. Granica: potwierdzenie biura. Potem istnieje wyrób gotowy i dzień
    wchodzi do rozliczeń, więc korekta należy do biura, nie do hali.
    """
    ile = int(pieces or 0)
    if ile <= 0:
        raise HTTPException(400, "Podaj, ile sztuk przenieść")
    if from_worker_id == to_worker_id:
        return {"ok": True, "unchanged": True}

    with transaction() as conn:
        plan = cx_query_one(
            conn, "SELECT id, status, office_confirmed_at FROM production_plans WHERE id=%s",
            (plan_id,),
        )
        if not plan:
            raise HTTPException(404, "Plan nie znaleziony")
        if plan.get("office_confirmed_at") or plan.get("status") == "done":
            raise HTTPException(
                409,
                "Biuro potwierdziło już ten dzień — poprawkę przypisania robi biuro.",
            )

        line = cx_query_one(
            conn,
            "SELECT id, worker_entries FROM production_plan_lines "
            "WHERE id=%s AND plan_id=%s FOR UPDATE",
            (line_id, plan_id),
        )
        if not line:
            raise HTTPException(404, "Linia planu nie znaleziona")

        wpisy = list(line.get("worker_entries") or [])
        zrodlo = next((e for e in wpisy if e.get("workerId") == from_worker_id), None)
        if not zrodlo:
            raise HTTPException(400, "Ten pracownik nie ma sztuk na tej pozycji")
        ma = int(zrodlo.get("pieces") or 0)
        if ile > ma:
            raise HTTPException(400, f"Ten pracownik ma tylko {ma} szt. na tej pozycji")

        zrodlo["pieces"] = ma - ile
        cel = next((e for e in wpisy if e.get("workerId") == to_worker_id), None)
        if cel:
            cel["pieces"] = int(cel.get("pieces") or 0) + ile
        else:
            # Godzina wpisu to czas HALI, nie serwera (UTC różni się o 2 h
            # latem — wpis „08:00" wylądowałby przed startem zmiany).
            teraz = cx_query_one(
                conn, "SELECT to_char(now() AT TIME ZONE 'Europe/Warsaw', 'HH24:MI') AS t", ()
            )
            wpisy.append({
                "workerId": to_worker_id,
                "workerName": to_worker_name or to_worker_id,
                "pieces": ile,
                "addedAt": (teraz or {}).get("t") or "",
            })
        # Wpis na zero to nie wpis — zostawiony straszyłby w statystykach zmiany
        # i na liście „kto dziś robił" jako osoba z zerem sztuk.
        wpisy = [e for e in wpisy if int(e.get("pieces") or 0) > 0]

        cx_execute(
            conn,
            "UPDATE production_plan_lines SET worker_entries=%s::jsonb, "
            "progress_updated_at = now() WHERE id=%s",
            (json.dumps(wpisy), line_id),
        )
        cx_execute(
            conn,
            "INSERT INTO production_worker_moves "
            "(id, plan_id, plan_line_id, from_worker_id, to_worker_id, pieces, moved_by) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s)",
            (cuid(), plan_id, line_id, from_worker_id, to_worker_id, ile, by or ""),
        )

    logger.info(
        "plan.line_pieces_moved",
        extra={"plan_id": plan_id, "line_id": line_id, "z_pracownika": from_worker_id,
               "na_pracownika": to_worker_id, "sztuk": ile},
    )
    return {"ok": True, "moved": ile, "worker_entries": wpisy}


def tablet_finish(plan_id: str, entries: list[dict]) -> Dict[str, Any]:
    """Tablet zakończył produkcję — wpisuje pending entries i stempluje czas.

    Nie tworzy finished_goods, nie zwalnia rezerwacji, nie zmienia statusu
    planu. Biuro musi zatwierdzić: POST /office-confirm wywoła finish_day
    z entries z tablet_pending_entries.
    """
    with transaction() as conn:
        plan = cx_query_one(
            conn,
            "SELECT id, status, office_confirmed_at FROM production_plans "
            "WHERE id=%s FOR UPDATE",
            (plan_id,),
        )
        if not plan:
            raise HTTPException(404, "Plan nie znaleziony")
        if plan.get("status") == "done" or plan.get("office_confirmed_at"):
            raise HTTPException(400, "Plan już potwierdzony przez biuro")
        cx_execute(
            conn,
            """
            UPDATE production_plans
            SET tablet_finished_at = now(),
                tablet_pending_entries = %s::jsonb
            WHERE id = %s
            """,
            (json.dumps(entries or []), plan_id),
        )
    # Uczenie tempa — po zamknięciu dnia przez halę, nie przy potwierdzeniu
    # biura: biuro kwituje czasem po kilku dniach, a prognoza ma być lepsza
    # na jutro. Błąd tutaj NIE może zablokować zamknięcia dnia — hala
    # zostałaby z otwartym dniem przez statystykę.
    try:
        from app.services import production_rates_service as rates
        rates.learn_from_plan(plan_id)
    except Exception:
        logger.exception("plan.rates_learn_failed", extra={"plan_id": plan_id})

    logger.info(
        "plan.tablet_finished",
        extra={"plan_id": plan_id, "entries": len(entries or [])},
    )
    return {"ok": True, "plan_id": plan_id, "pending_entries": len(entries or [])}


def tablet_reopen(plan_id: str) -> Dict[str, Any]:
    """Cofa stan 'tablet zakończył' — operator chce dodać jeszcze wpisy.

    Dozwolone tylko gdy biuro jeszcze nie potwierdziło.
    """
    with transaction() as conn:
        plan = cx_query_one(
            conn,
            "SELECT id, office_confirmed_at FROM production_plans "
            "WHERE id=%s FOR UPDATE",
            (plan_id,),
        )
        if not plan:
            raise HTTPException(404, "Plan nie znaleziony")
        if plan.get("office_confirmed_at"):
            raise HTTPException(400, "Plan już potwierdzony przez biuro — nie można cofnąć")
        cx_execute(
            conn,
            """
            UPDATE production_plans
            SET tablet_finished_at = NULL,
                tablet_pending_entries = NULL
            WHERE id = %s
            """,
            (plan_id,),
        )
    logger.info("plan.tablet_reopened", extra={"plan_id": plan_id})
    return {"ok": True, "plan_id": plan_id}


def office_confirm(plan_id: str) -> Dict[str, Any]:
    """Biuro potwierdza zakończenie planu — uruchamia finish_day.

    Czyta tablet_pending_entries, składa FinishDayDto i wywołuje
    finish_day (która stworzy finished_goods, zwolni rezerwacje
    i ustawi status='done'). Następnie stempluje office_confirmed_at
    i czyści pending entries.
    """
    from app.models.production import FinishDayDto, FinishDayEntry
    from app.services.finished_goods_service import finish_day

    plan = query_one(
        "SELECT id, plan_no, status, pallet_gate, tablet_pending_entries, tablet_finished_at, "
        "office_confirmed_at FROM production_plans WHERE id=%s",
        (plan_id,),
    )
    if not plan:
        raise HTTPException(404, "Plan nie znaleziony")
    if plan.get("office_confirmed_at") or plan.get("status") == "done":
        raise HTTPException(400, "Plan już potwierdzony")
    if not plan.get("tablet_finished_at"):
        raise HTTPException(400, "Tablet jeszcze nie zakończył produkcji")

    raw = plan.get("tablet_pending_entries") or []
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            raw = []
    if not isinstance(raw, list) or not raw:
        raise HTTPException(400, "Brak wpisów do zatwierdzenia — operator nie wprowadził produkcji")

    entries: list[FinishDayEntry] = []
    for e in raw:
        try:
            entries.append(FinishDayEntry(**e))
        except Exception as exc:
            raise HTTPException(
                400, f"Niepoprawny wpis z tabletu: {exc}"
            ) from exc

    # Plan z blokadą palet: najpierw zwroty wszystkich wywiezionych palet
    # i kontrola rezerwacji — ZANIM finish_day zamknie plan.
    if plan.get("pallet_gate"):
        from app.services import seasoned_pallets_service as palety
        with transaction() as conn:
            palety.assert_plan_ready_to_confirm(conn, plan_id, entries)

    dto = FinishDayDto(plan_id=plan_id, entries=entries)
    result = finish_day(dto)

    # finish_day już ustawił status='done'. Dopisz znacznik biura
    # i wyczyść tablet_pending_entries.
    with transaction() as conn:
        cx_execute(
            conn,
            """
            UPDATE production_plans
            SET office_confirmed_at = now(),
                tablet_pending_entries = NULL
            WHERE id = %s
            """,
            (plan_id,),
        )
    if plan.get("pallet_gate"):
        # Plan jest już potwierdzony (finish_day zatwierdził wyroby). Błąd
        # bilansu nie może go „odpotwierdzić" — wraca do biura jako
        # `balanceError`, a bilans da się powtórzyć: POST /settle-balance.
        try:
            result["balance"] = settle_balance(plan_id)
        except HTTPException as exc:
            logger.warning("plan.balance_failed", extra={"plan_id": plan_id, "error": str(exc.detail)})
            result["balanceError"] = str(exc.detail)

    logger.info(
        "plan.office_confirmed",
        extra={"plan_id": plan_id, "items_created": result.get("created", 0)},
    )
    return {"ok": True, "plan_id": plan_id, **result}
