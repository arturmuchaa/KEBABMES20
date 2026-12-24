from typing import Dict, List, Optional

from pydantic import BaseModel


class WorkerCreate(BaseModel):
    name: str
    #: Pełne imię i nazwisko — drukuje się pod podpisem elektronicznym.
    #: Osobne od `name`, bo kartoteka i HMI używają krótkich nazw roboczych.
    full_name: str = ""
    role: str = "WORKER_PRODUCTION"
    pin: str = ""
    rate_per_kg: float = 0.0
    #: Podstawa pracowników ogólnych — rozliczają się z godzin, nie z kg.
    rate_per_hour: float = 0.0
    #: Dodatek do stawki za godziny przepracowane w NIEDZIELĘ / SOBOTĘ.
    sunday_bonus_enabled: bool = False
    sunday_bonus_per_hour: float = 0.0
    saturday_bonus_enabled: bool = False
    saturday_bonus_per_hour: float = 0.0
    #: 'hourly' = płatne za godziny, 'daily' = za dzień obecności (myjący).
    pay_mode: str = "hourly"
    #: Jak często dostaje wypłatę: 'weekly' (co tydzień) albo 'monthly'.
    pay_period: str = "weekly"
    rate_per_day: float = 0.0
    contract_type: str = "zlecenie"
    employer_cost_amount: float = 0.0
    departments: List[str] = []
    #: Foliowczyk — kiosk proponuje mu wpis zafoliowanych kilogramów.
    is_wrapper: bool = False
    #: Ile osób pracuje na tym stanowisku (2 = para rozbierająca na jedno
    #: nazwisko). Wpływa WYŁĄCZNIE na tempo kg/h w raporcie — nie na akord.
    crew_size: int = 1
    #: Uprawnienia podpisu elektronicznego — kolumny l/m karty 1.1.1.
    #: Rozdzielone, bo „sprawdził" to węższa grupa (kierownik, technolog)
    #: niż „wykonał" (magazynier, ktokolwiek przyjmuje dostawę).
    can_sign_performed: bool = False
    can_sign_checked: bool = False


class WorkerUpdate(BaseModel):
    name: Optional[str] = None
    full_name: Optional[str] = None
    role: Optional[str] = None
    pin: Optional[str] = None
    rate_per_kg: Optional[float] = None
    rate_per_hour: Optional[float] = None
    sunday_bonus_enabled: Optional[bool] = None
    sunday_bonus_per_hour: Optional[float] = None
    saturday_bonus_enabled: Optional[bool] = None
    saturday_bonus_per_hour: Optional[float] = None
    pay_mode: Optional[str] = None
    pay_period: Optional[str] = None
    rate_per_day: Optional[float] = None
    contract_type: Optional[str] = None
    employer_cost_amount: Optional[float] = None
    active: Optional[bool] = None
    departments: Optional[List[str]] = None
    crew_size: Optional[int] = None
    is_wrapper: Optional[bool] = None
    can_sign_performed: Optional[bool] = None
    can_sign_checked: Optional[bool] = None


class SettlementDeductionDto(BaseModel):
    description: str
    amount: float


class KgAdjustmentDto(BaseModel):
    """Korekta kg liczona wyłącznie do płacy — bez wpływu na magazyn."""

    worker_id: str
    work_date: str
    kg_delta: float
    reason: str
    created_by: str = ""


class BulkSettleDto(BaseModel):
    """Rozliczenie całej grupy. Pola w snake_case, bo payrollApi przepuszcza
    DTO przez toSnake() — trasa czytająca camelCase dostawała puste daty
    i dry_run=True, więc zatwierdzenie nie zapisywało NICZEGO."""

    role: str
    date_from: str
    date_to: str
    dry_run: bool = True
    #: Pracownicy odznaczeni w oknie — plan ich pokazuje, ale zapis pomija.
    skip_worker_ids: List[str] = []


class WorkerDeductionDto(BaseModel):
    """Potrącenie zapisane z wyprzedzeniem — czeka na rozliczenie."""

    worker_id: str
    deduction_date: str
    description: str
    #: Zawsze DODATNIA — kierunek niesie `kind`.
    amount: float
    #: 'deduction' zabiera z wypłaty, 'credit' dokłada (dodatek, zwrot).
    kind: str = "deduction"
    #: 'manual' (biuro) albo 'wz' (zakup pracownika udokumentowany WZ)
    source_type: str = "manual"
    source_id: Optional[str] = None
    created_by: str = ""


class CreateSettlementDto(BaseModel):
    worker_id: str
    date_from: str
    date_to: str
    work_dates: List[str]
    #: Podstawa kilogramowa (rozbiór, produkcja).
    kg_per_date: Dict[str, float] = {}
    rate_per_kg: float
    #: Podstawa godzinowa (pracownicy ogólni) — wypełniona zamiast kg.
    hours_per_date: Dict[str, float] = {}
    rate_per_hour: float = 0.0
    #: Podstawa dniówkowa — dzień obecności liczy się jako 1.
    days_per_date: Dict[str, float] = {}
    rate_per_day: float = 0.0
    deductions: List[SettlementDeductionDto] = []
    #: Potrącenia oczekujące z rejestru, wskazane do konsumpcji.
    deduction_ids: List[str] = []
    #: Wypłaty tygodnia: biuro świadomie dołącza potrącenia sprzed okresu.
    zalegle_potracenia: bool = False
    notes: str = ""
