import {
  LayoutGrid, ShoppingCart, Building2, Truck, FileText, Wallet, CalendarRange, ClipboardList, BookOpen, Tags,
  Factory, Scissors, Layers, MonitorSmartphone, History, Warehouse, PackageOpen, Beef, Package, Boxes, Archive,
  ShieldCheck, ShieldAlert, GitBranch, ClipboardCheck, Thermometer, BarChart3, FileBarChart, Calculator, Settings, Users, type LucideIcon,
  Clock, Car, UserCog, SlidersHorizontal, Palette, Handshake, CalendarDays, ListChecks, MoonStar, Scale, ShoppingBasket, Banknote, ReceiptText,
} from 'lucide-react'

export interface ModuleDef { key: string; label: string; icon: LucideIcon; info?: string[]; /** Tylko konto administratora (stary MES: Użytkownicy, Audyt). */ admin?: boolean }
export interface AreaDef { key: string; label: string; icon: LucideIcon; modules: ModuleDef[] }

/**
 * Nawigacja ułożona wzdłuż przepływu zakładu (sprzedaż → plan → produkcja →
 * magazyn → jakość), a nie według typów danych. Obszary są stałe dla każdego
 * zakładu; nazwy etapów (rozbiór, masowanie) to konfiguracja branżowa.
 * Opisy „info" mówią, co dany moduł robi dziś w KEBABMES20.
 */
export const AREAS: AreaDef[] = [
  { key: 'sprzedaz', label: 'Sprzedaż', icon: Handshake, modules: [
    { key: 'zamowienia', label: 'Zamówienia', icon: ShoppingCart },
    { key: 'kontrahenci', label: 'Kontrahenci', icon: Building2 },
    { key: 'wysylki', label: 'Wysyłki i załadunki', icon: Truck, info: ['Kursy i załadunki skanowane kodem QR', 'Pojazdy, kierowcy, przewoźnicy', 'Wydruk dokumentów dla kierowcy'] },
    { key: 'dokumenty', label: 'Dokumenty', icon: FileText, info: ['WZ, CMR i HDI w jednym miejscu', 'Filtry, podgląd PDF, druk zbiorczy', 'Ceny, dopisywanie pozycji, anulowanie'] },
    { key: 'faktury', label: 'Faktury', icon: ReceiptText },
    { key: 'rozrachunki', label: 'Rozrachunki', icon: Wallet, info: ['Salda odbiorców z WZ i faktur', 'Wpłaty rozliczane od najstarszych', 'Wydruk salda dla klienta'] },
    { key: 'saldo-palet', label: 'Saldo palet', icon: Boxes, info: ['Ile naszych palet zwrotnych ma każdy klient', 'Historia wydań i zwrotów, wpis zwrotu', 'Zestawienie PDF dla klienta'] },
  ] },
  { key: 'planowanie', label: 'Planowanie', icon: CalendarRange, modules: [
    { key: 'plan-produkcji', label: 'Plan produkcji', icon: ClipboardList, info: ['Plan dnia z palet w chłodni — końcówki i najdłużej leżące najpierw', 'Kebab mix z palet każdego składnika, pozycje z końcówek (PM)', 'Etykiety sztuk i końcówek, karta dla kierownika, bilans strat'] },
    { key: 'karty-pk', label: 'Karty produkcji (HACCP)', icon: ClipboardCheck },
    { key: 'etykiety', label: 'Etykiety', icon: Tags, info: ['Szablony etykiet kebabów: A4 z PDF i Zebra z ZebraDesigner', 'Pola przeciągane myszą: waga, partia, daty, QR', 'Przypisanie do klienta, rodzaju i receptury'] },
    { key: 'planowanie', label: 'Planer', icon: CalendarDays, info: ['Masowanie i produkcja na kilka dni z zamówień i dat wyjazdu', 'Kalendarz pracy działów, szkice planów, zagrożenia', 'Wykonanie planu za 7 i 30 dni'] },
    { key: 'zamkniecie-dnia', label: 'Zamknięcie dnia', icon: MoonStar, info: ['Wieczorem: reszta przyprawionego per partia i ubytek', 'Plany, masowanie, rozbiór i załadunki w toku'] },
    { key: 'bilans-dnia', label: 'Bilans dnia', icon: Scale, info: ['Ile kg przeszło przez rozbiór, masowanie i produkcję', 'Ubytek na każdym etapie i strata receptur z 30 dni'] },
    { key: 'plan-masowania', label: 'Plan masowania', icon: Layers, info: ['Kolejka dnia dla masowni z partiami mięsa (FEFO)', 'Potrzeby z zamówień i braki przypraw', 'Potwierdzanie wykonania, wydruk dla operatora'] },
    { key: 'receptury', label: 'Receptury', icon: BookOpen, info: ['Skład na 100 kg mięsa, udziały i stan przypraw', 'Kalkulator na dowolną ilość mięsa', 'Gdzie użyta, kopia, wycofanie'] },
    { key: 'katalog', label: 'Katalog wyrobów', icon: Tags, info: ['Rodzaj × receptura × gramatura × opakowanie', 'Szablony etykiet i drukarki Zebra'] },
  ] },
  { key: 'produkcja', label: 'Produkcja', icon: Factory, modules: [
    { key: 'rozbior', label: 'Rozbiór', icon: Scissors, info: ['Korekty biura: zmiana pracownika, usunięcie, przywrócenie', 'Statystyki wydajności, kartoteka pracownika (stary MES)', 'Raport HACCP z rozbioru (stary MES)'] },
    { key: 'masowanie', label: 'Masowanie', icon: Layers, info: ['Realizacja zleceń z tabletu', 'Partie M powiązane z surowcem R'] },
    { key: 'realizacja', label: 'Realizacja produkcji', icon: MonitorSmartphone, info: ['Tablet produkcyjny z rozliczeniem na pracownika', 'Potwierdzanie sesji przez biuro', 'Partie P i etykiety'] },
    { key: 'historia-prod', label: 'Historia produkcji', icon: History, info: ['Przebieg sesji, partii i zgłoszeń'] },
  ] },
  { key: 'magazyn', label: 'Magazyn', icon: Warehouse, modules: [
    { key: 'przyjecia', label: 'Przyjęcia surowca', icon: PackageOpen, info: ['Przyjęcie z kontrolą temperatury i HACCP', 'Rejestr przyjęć, przyjęcie DDFiP'] },
    { key: 'surowce', label: 'Stan surowca', icon: Beef },
    { key: 'polprodukty', label: 'Półprodukty', icon: Layers, info: ['Mięso przyprawione po masowaniu', 'Rezerwacje pod plan produkcji'] },
    { key: 'magazyn-wg', label: 'Wyrób gotowy', icon: Package, info: ['Stany z automatycznym łączeniem partii', 'Kartony magazynowe i przydział do zamówień'] },
    { key: 'palety', label: 'Palety i kartony', icon: Boxes, info: ['Stałe numery palet i kartonów', 'Skanowanie pakowania, mroźnia, załadunek'] },
    { key: 'inwentaryzacja', label: 'Inwentaryzacja', icon: ListChecks },
    { key: 'inne-towary', label: 'Kartoteka towarów', icon: ShoppingBasket },
    { key: 'opakowania', label: 'Opakowania i przyprawy', icon: Archive },
  ] },
  { key: 'jakosc', label: 'Jakość', icon: ShieldCheck, modules: [
    { key: 'sledzenie', label: 'Śledzenie partii', icon: GitBranch },
    { key: 'wycofanie', label: 'Wycofanie z rynku', icon: ShieldAlert },
    { key: 'haccp', label: 'Kontrole HACCP', icon: ClipboardCheck, info: ['Arkusz kontroli sanitarnej', 'Kontrole przyjęć i podpisy'] },
    { key: 'temperatury', label: 'Rejestr temperatur', icon: Thermometer, info: ['Kontrola temperatury i historia pomiarów'] },
  ] },
  { key: 'analiza', label: 'Analiza', icon: BarChart3, modules: [
    { key: 'wyrob-ruch', label: 'Produkcja i sprzedaż', icon: BarChart3 },
    { key: 'raporty', label: 'Raporty', icon: FileBarChart, info: ['Raporty produkcji, rozbioru i partii'] },
    { key: 'analityka', label: 'Analityka', icon: BarChart3, info: ['Wydajności, trendy, porównania okresów'] },
    { key: 'koszty', label: 'Kalkulacja kosztów', icon: Calculator, info: ['Kalkulacja cen wyrobów'] },
  ] },
  { key: 'admin', label: 'Administracja', icon: Settings, modules: [
    { key: 'godziny', label: 'Godziny pracy', icon: Clock },
    { key: 'wyplaty', label: 'Wypłaty', icon: Banknote },
    { key: 'pracownicy', label: 'Kartoteka pracowników', icon: Users },
    { key: 'pojazdy', label: 'Pojazdy i przewoźnicy', icon: Car, info: ['Samochody, przewoźnicy, kierowcy'] },
    { key: 'uzytkownicy', label: 'Użytkownicy i uprawnienia', icon: UserCog, info: ['Konta, role, dziennik audytu'], admin: true },
    { key: 'ustawienia', label: 'Ustawienia zakładu', icon: SlidersHorizontal, info: ['Dane firmy, numeracje, drukarki'] },
  ] },
]

export const PINNED = ['zamowienia', 'plan-produkcji', 'magazyn-wg', 'wysylki']

/** Moduły z własnym ekranem w PROTRIMA. Pozostałe działają na razie w starym MES (zaślepka z drogowskazem). */
export const W_PROTRIMA = new Set(['pulpit', 'planowanie', 'zamowienia', 'kontrahenci', 'przyjecia', 'surowce', 'magazyn-wg', 'rozbior', 'rozrachunki', 'receptury', 'plan-masowania', 'plan-produkcji', 'etykiety', 'dokumenty', 'faktury', 'saldo-palet', 'karty-pk', 'sledzenie', 'wycofanie', 'inwentaryzacja', 'zamkniecie-dnia', 'bilans-dnia', 'wyrob-ruch', 'inne-towary', 'opakowania', 'godziny', 'wyplaty', 'pracownicy'])
export const wProtrima = (key: string) => W_PROTRIMA.has(key)

/** Czy konto o tej roli widzi i otwiera moduł. Serwer i tak pilnuje uprawnień — tu chodzi o to,
 *  żeby biuro nie dostawało ekranów, które odmówią mu dostępu. */
export const dostepnyDla = (key: string, rola: 'admin' | 'office' | 'podglad' | null | undefined) =>
  !ALL_MODULES.find(m => m.key === key)?.admin || rola === 'admin'

/** Gdzie część pracy danego modułu da się już zrobić w PROTRIMA — drogowskaz na zaślepce. */
export const JUZ_W_PROTRIMA: Record<string, Array<{ co: string; gdzie: string; idz: { modul: string; widok?: string } }>> = {
  haccp: [{ co: 'Kontrola HACCP przyjęcia z podpisami', gdzie: 'Przyjęcia surowca → zakładka Kontrola HACCP', idz: { modul: 'przyjecia' } },
    { co: 'Karty 1.1.1 i 1.1.1/2 (PDF)', gdzie: 'Przyjęcia surowca → Karty HACCP', idz: { modul: 'przyjecia' } }],
  wysylki: [{ co: 'Papiery kursu po załadunku', gdzie: 'Pulpit → Kursy po załadunku', idz: { modul: 'pulpit' } }],
  palety: [{ co: 'Palety zamówienia, rozpis i kartki', gdzie: 'Zamówienia → panel zamówienia → Palety', idz: { modul: 'zamowienia' } },
    { co: 'Kartony magazynowe', gdzie: 'Wyrób gotowy → Kartony magazynowe', idz: { modul: 'magazyn-wg' } }],
}

export const ALL_MODULES: ModuleDef[] = [
  { key: 'pulpit', label: 'Pulpit', icon: LayoutGrid },
  ...AREAS.flatMap(a => a.modules),
  { key: 'system', label: 'System projektowy', icon: Palette },
]
export const moduleDef = (key: string) => ALL_MODULES.find(m => m.key === key)
export const areaOf = (key: string) => AREAS.find(a => a.modules.some(m => m.key === key))

/**
 * Nawigacja boczna: same działy (właściciel 24.12.2026: „tam taki bałagan, a jeszcze masa działów dojdzie”).
 * Dział z jednym modułem otwiera go od razu, pozostałe się rozwijają — naraz jeden.
 * Nowy moduł dopisujemy do działu; nowa pozycja na wierzchu tylko, gdy to naprawdę nowy dział.
 */
export interface NavDzial { label: string; icon: LucideIcon; keys: string[] }
export const NAV_DZIALY: NavDzial[] = [
  { label: 'Zamówienia', icon: ShoppingCart, keys: ['zamowienia'] },
  { label: 'Klienci', icon: Building2, keys: ['kontrahenci', 'rozrachunki', 'saldo-palet'] },
  { label: 'Wysyłka', icon: Truck, keys: ['wysylki', 'dokumenty'] },
  { label: 'Faktury', icon: ReceiptText, keys: ['faktury'] },
  { label: 'Planowanie', icon: CalendarRange, keys: ['planowanie', 'plan-masowania', 'plan-produkcji'] },
  { label: 'Produkcja', icon: Factory, keys: ['rozbior', 'masowanie', 'realizacja', 'bilans-dnia', 'zamkniecie-dnia'] },
  { label: 'Magazyn', icon: Warehouse, keys: ['przyjecia', 'opakowania', 'surowce', 'magazyn-wg', 'palety', 'inne-towary', 'inwentaryzacja'] },
  { label: 'Receptury i etykiety', icon: BookOpen, keys: ['receptury', 'etykiety'] },
  { label: 'Jakość', icon: ShieldCheck, keys: ['karty-pk', 'sledzenie', 'wycofanie', 'haccp'] },
  { label: 'Pracownicy', icon: Users, keys: ['godziny', 'wyplaty', 'pracownicy'] },
  { label: 'Raporty', icon: FileBarChart, keys: ['wyrob-ruch', 'raporty'] },
]
export const dzialModulu = (key: string) => NAV_DZIALY.find(d => d.keys.includes(key))
