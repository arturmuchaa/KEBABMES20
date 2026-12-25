//! Przebieg skanu: możliwości urządzenia → zlecenie → odbiór stron → PDF.

use super::soap::{self, Wezel, Zlecenie};
use super::szukaj::{self, Skaner};
use super::{dziennik, http, pdf, Blad, Wynik};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const CZAS_PYTANIA: Duration = Duration::from_secs(15);
/// Zimna kopiarka potrafi się rozgrzewać; strona A4 to potem kilka sekund.
const CZAS_STRONY: Duration = Duration::from_secs(60);
const MAX_STRON: usize = 40;
/// Szarość 300 dpi: na niej rozpoznawanie HDI czyta wszystkie pozycje i wagi.
const DPI: u32 = 300;
const A4: (u32, u32) = (8268, 11693);

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Zrodlo { Podajnik, Szyba }

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Postep {
    /// „lacze” | „szukam” | „skanuje” | „skladam”
    pub etap: &'static str,
    pub strona: usize,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Mozliwosci {
    pub formaty: Vec<String>,
    pub sam_rozmiar: bool,
    pub podajnik: Option<Wejscie>,
    pub szyba: Option<Wejscie>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Wejscie {
    pub dpi: Vec<u32>,
    pub kolory: Vec<String>,
    pub max: (u32, u32),
}

fn liczby(w: Option<&Wezel>, nazwa: &str) -> Vec<u32> {
    w.map(|w| w.wszystkie(nazwa).iter().filter_map(|x| x.tekst.parse().ok()).collect()).unwrap_or_default()
}

fn wejscie(w: &Wezel, p: &str) -> Wejscie {
    let r = w.sciezka(&format!("{p}Resolutions"));
    let (sz, wy) = (liczby(r.and_then(|r| r.sciezka("Widths")), "Width"), liczby(r.and_then(|r| r.sciezka("Heights")), "Height"));
    let m = format!("{p}MaximumSize");
    let liczba = |s: &str| w.wartosc(&format!("{m}/{s}")).parse().unwrap_or(0);
    Wejscie {
        dpi: sz.into_iter().filter(|d| wy.is_empty() || wy.contains(d)).collect(),
        kolory: w.sciezka(&format!("{p}Color")).map(|k| k.wszystkie("ColorEntry").iter().map(|x| x.tekst.clone()).collect()).unwrap_or_default(),
        max: (liczba("Width"), liczba("Height")),
    }
}

pub fn mozliwosci(k: &Wezel) -> Option<Mozliwosci> {
    let c = k.pierwszy("ScannerConfiguration")?;
    let prawda = |t: &str| t == "1" || t.eq_ignore_ascii_case("true");
    Some(Mozliwosci {
        formaty: c.sciezka("DeviceSettings/FormatsSupported")
            .map(|f| f.wszystkie("FormatValue").iter().map(|x| x.tekst.clone()).collect()).unwrap_or_default(),
        sam_rozmiar: prawda(c.wartosc("DeviceSettings/DocumentSizeAutoDetectSupported")),
        podajnik: c.sciezka("ADF/ADFFront").map(|w| wejscie(w, "ADF")),
        szyba: c.sciezka("Platen").map(|w| wejscie(w, "Platen")),
    })
}

pub fn zlecenie(m: &Mozliwosci, z: Zrodlo) -> Wynik<Zlecenie> {
    let (we, zrodlo) = match z {
        Zrodlo::Podajnik => (m.podajnik.as_ref(), "ADF"),
        Zrodlo::Szyba => (m.szyba.as_ref(), "Platen"),
    };
    let we = we.ok_or_else(|| Blad::nowy("brak_zrodla", match z {
        Zrodlo::Podajnik => "Ten skaner nie ma podajnika. Połóż kartkę na szybie.",
        Zrodlo::Szyba => "Ten skaner nie skanuje z szyby. Włóż kartkę do podajnika.",
    }))?;
    let format = ["jfif", "exif"].iter().find(|f| m.formaty.iter().any(|x| x == *f)).ok_or_else(||
        Blad::nowy("format", format!("Skaner nie wysyła obrazów JPEG (umie: {}).", m.formaty.join(", "))))?;
    // Dokładnie 300, a gdy nie ma — najbliższa wyższa, na końcu najwyższa z niższych.
    let dpi = if we.dpi.is_empty() || we.dpi.contains(&DPI) { DPI }
        else { we.dpi.iter().copied().filter(|d| *d > DPI).min().or(we.dpi.iter().copied().max()).unwrap_or(DPI) };
    let kolor = if we.kolory.is_empty() || we.kolory.iter().any(|k| k == "Grayscale8") { "Grayscale8" } else { "RGB24" };
    Ok(Zlecenie {
        zrodlo, format: format.to_string(), kolor, dpi,
        rozmiar: if m.sam_rozmiar { None } else { Some(a4(we.max)) },
    })
}

/// Na kopiarce A3 kartka A4 leży dłuższym bokiem wzdłuż krawędzi (tak wyglądają
/// dotychczasowe skany: 3507 × 2480), na zwykłym skanerze A4 — pionowo.
fn a4(max: (u32, u32)) -> (u32, u32) {
    let (w, h) = max;
    if w >= 11_600 { (A4.1.min(w), if h > 0 { A4.0.min(h) } else { A4.0 }) }
    else if w == 0 || h == 0 { A4 }
    else { (A4.0.min(w), A4.1.min(h)) }
}

/// Komunikat ze stanu urządzenia — zacięcie, otwarta klapa itd.
/// `odmowil` = skaner właśnie odrzucił zlecenie. Bez tego pomijamy ogólne „wymaga
/// uwagi”: kopiarka zgłasza tak też kończący się toner, który skanowi nie przeszkadza.
fn ze_stanu(k: &Wezel, odmowil: bool) -> Option<Blad> {
    let s = k.pierwszy("ScannerStatus")?;
    for p in s.wszystkie("ScannerStateReason") {
        let b = match p.tekst.rsplit(':').next().unwrap_or("") {
            "MediaJam" => Blad::nowy("zaciecie", "Papier zaciął się w skanerze. Wyjmij kartkę, ułóż dokument od nowa i skanuj jeszcze raz."),
            "MultipleFeedError" => Blad::nowy("zaciecie", "Skaner pociągnął dwie kartki naraz. Ułóż dokument od nowa i skanuj jeszcze raz."),
            "CoverOpen" | "InterlockOpen" => Blad::nowy("klapa", "Skaner ma otwartą klapę. Zamknij ją i skanuj jeszcze raz."),
            "InternalStorageFull" => Blad::nowy("pamiec", "Pamięć skanera jest pełna."),
            "LampError" => Blad::nowy("awaria", "Skaner zgłasza awarię lampy — potrzebny serwis."),
            "AttentionRequired" | "Paused" if odmowil => Blad::nowy("uwaga", "Skaner czeka na kogoś przy urządzeniu — sprawdź komunikat na jego ekranie."),
            _ => continue,
        };
        return Some(b);
    }
    None
}

fn rozgrzewa_sie(k: &Wezel) -> bool {
    k.pierwszy("ScannerStatus").is_some_and(|s| s.wszystkie("ScannerStateReason").iter()
        .any(|p| p.tekst.ends_with("Calibrating") || p.tekst.ends_with("LampWarming")))
}

fn nieznana(kod: &str) -> Blad {
    match kod {
        "ClientErrorNotAuthorized" | "NotAuthorized" => Blad::nowy("odmowa",
            "Skaner odmówił dostępu. W urządzeniu włączone jest logowanie użytkowników — administrator musi zezwolić na skanowanie z komputera."),
        "ServerErrorNotAcceptingJobs" | "ServerErrorDeviceUnavailable" | "ServerErrorServiceUnavailable" | "ServerErrorTemporaryError" =>
            Blad::nowy("zajety", "Skaner nie przyjął skanu. Sprawdź, czy kartka leży w podajniku i czy nikt nie korzysta teraz z ekranu urządzenia."),
        _ => Blad::nowy("odmowa", format!("Skaner odrzucił skan ({kod}).")),
    }
}

struct Rozmowa<'a> { adres: String, stop: &'a AtomicBool }

impl Rozmowa<'_> {
    /// Odpowiedź SOAP albo kod odmowy.
    fn pytaj(&self, co: &str, tresc: &str, limit: Duration) -> Wynik<Result<Wezel, String>> {
        let o = http::post(&self.adres, tresc, limit, self.stop)?;
        dziennik::wpis(format!("{co} → HTTP {}\n{}", o.status, String::from_utf8_lossy(&o.cialo)));
        let k = soap::czytaj(&o.cialo).ok_or_else(|| Blad::nowy("odpowiedz",
            format!("Skaner odpowiedział niezrozumiale (HTTP {}).", o.status)))?;
        Ok(match soap::odmowa(&k) { Some(kod) => Err(kod), None => Ok(k) })
    }

    fn stan(&self) -> Option<Wezel> {
        self.pytaj("stan", &soap::elementy(&self.adres, &["ScannerStatus"]), CZAS_PYTANIA).ok()?.ok()
    }

    fn strona(&self, id: &str, token: &str) -> Wynik<Result<Vec<u8>, String>> {
        let o = http::post(&self.adres, &soap::odbierz(&self.adres, id, token), CZAS_STRONY, self.stop)?;
        let mut czesci = http::czesci(&o);
        if let Some(i) = czesci.iter().position(|(_, t)| t.starts_with(&[0xFF, 0xD8])) {
            let obraz = czesci.swap_remove(i).1;
            dziennik::wpis(format!("strona → {} bajtów, {:?}", obraz.len(), pdf::wymiary(&obraz)));
            return Ok(Ok(obraz));
        }
        let xml = czesci.into_iter().next().map(|c| c.1).unwrap_or(o.cialo);
        dziennik::wpis(format!("strona → HTTP {} bez obrazu\n{}", o.status, String::from_utf8_lossy(&xml)));
        match soap::czytaj(&xml).as_ref().and_then(soap::odmowa) {
            Some(kod) => Ok(Err(kod)),
            None => Err(Blad::nowy("odpowiedz", "Skaner nie przysłał obrazu strony. Spróbuj jeszcze raz.")),
        }
    }
}

fn czekaj(ms: u64, stop: &AtomicBool) -> Wynik<()> {
    for _ in 0..ms.div_ceil(50) {
        if stop.load(Ordering::SeqCst) {
            return Err(Blad::nowy("przerwano", "Skanowanie przerwane."));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

/// Skanuje i zwraca PDF. Drugi element: skaner pod nowym adresem, gdy zmienił IP.
pub fn skanuj(s: &Skaner, z: Zrodlo, stop: &AtomicBool, postep: &dyn Fn(Postep)) -> Wynik<(Vec<u8>, Option<Skaner>)> {
    let pytanie = ["ScannerConfiguration", "ScannerDescription", "ScannerStatus"];
    postep(Postep { etap: "lacze", strona: 0 });
    let mut r = Rozmowa { adres: s.adres.clone(), stop };
    let mut nowy = None;
    let k = match r.pytaj("możliwości", &soap::elementy(&r.adres, &pytanie), CZAS_PYTANIA) {
        // Router mógł dać drukarce inny adres — szukamy jej po stałym identyfikatorze.
        Err(e) if e.kod == "brak_polaczenia" && !s.id.is_empty() => {
            postep(Postep { etap: "szukam", strona: 0 });
            let ten = szukaj::szukaj(None, Duration::from_secs(4), stop)?.into_iter()
                .find(|x| x.id == s.id && !x.adres.is_empty()).ok_or(e)?;
            r.adres = ten.adres.clone();
            nowy = Some(ten);
            r.pytaj("możliwości", &soap::elementy(&r.adres, &pytanie), CZAS_PYTANIA)?
        }
        inne => inne?,
    }.map_err(|kod| nieznana(&kod))?;
    if let Some(b) = ze_stanu(&k, false) {
        return Err(b);
    }
    let m = mozliwosci(&k).ok_or_else(|| Blad::nowy("odpowiedz", "Skaner nie podał, co potrafi."))?;
    dziennik::wpis(format!("{m:?}"));
    let mut zl = zlecenie(&m, z)?;

    postep(Postep { etap: "skanuje", strona: 1 });
    let mut proby = 0;
    let zadanie = loop {
        let kod = match r.pytaj("zlecenie", &soap::zlec(&r.adres, &zl), CZAS_STRONY)? {
            Ok(k) => break k,
            Err(kod) => kod,
        };
        proby += 1;
        if kod == "ClientErrorNoImagesAvailable" {
            return Err(pusty(z));
        }
        // Urządzenie obiecuje rozpoznanie rozmiaru, a zlecenie odrzuca — podajemy A4 wprost.
        if zl.rozmiar.is_none() && kod.starts_with("ClientError") && !kod.ends_with("NotAuthorized") {
            let max = match z { Zrodlo::Podajnik => &m.podajnik, Zrodlo::Szyba => &m.szyba }.as_ref().map(|w| w.max).unwrap_or((0, 0));
            zl.rozmiar = Some(a4(max));
            continue;
        }
        let stan = r.stan();
        if let Some(b) = stan.as_ref().and_then(|s| ze_stanu(s, true)) {
            return Err(b);
        }
        let grzeje = stan.as_ref().is_some_and(rozgrzewa_sie);
        if (grzeje && proby < 30) || (kod.starts_with("ServerError") && proby < 4) {
            czekaj(1000, stop)?;
            continue;
        }
        return Err(nieznana(&kod));
    };
    let odp = zadanie.sciezka("Body/CreateScanJobResponse");
    let (id, token) = odp.map(|o| (o.wartosc("JobId").to_string(), o.wartosc("JobToken").to_string())).unwrap_or_default();
    if id.is_empty() {
        return Err(Blad::nowy("odpowiedz", "Skaner nie potwierdził zlecenia skanu."));
    }

    let strony = match odbierz(&r, &id, &token, z, postep) {
        Ok(s) => s,
        Err(e) => {
            // Zostawione zlecenie blokowałoby skaner do końca limitu czasu urządzenia.
            let _ = http::post(&r.adres, &soap::anuluj(&r.adres, &id), Duration::from_secs(5), &AtomicBool::new(false));
            return Err(e);
        }
    };
    postep(Postep { etap: "skladam", strona: strony.len() });
    Ok((pdf::z_jpegow(&strony, zl.dpi)?, nowy))
}

fn pusty(z: Zrodlo) -> Blad {
    match z {
        Zrodlo::Podajnik => Blad::nowy("pusty_podajnik", "W podajniku nie ma kartki."),
        Zrodlo::Szyba => Blad::nowy("pusty_skan", "Skaner nie przysłał żadnej strony."),
    }
}

fn odbierz(r: &Rozmowa, id: &str, token: &str, z: Zrodlo, postep: &dyn Fn(Postep)) -> Wynik<Vec<Vec<u8>>> {
    let mut strony = Vec::new();
    loop {
        match r.strona(id, token)? {
            Ok(obraz) => {
                strony.push(obraz);
                if z == Zrodlo::Szyba {
                    return Ok(strony);
                }
                if strony.len() >= MAX_STRON {
                    return Err(Blad::nowy("za_duzo", format!("W podajniku jest ponad {MAX_STRON} stron. Włóż tylko HDI.")));
                }
                postep(Postep { etap: "skanuje", strona: strony.len() + 1 });
            }
            Err(kod) => {
                // Dokument urwany w połowie nie może wyglądać na cały — najpierw stan urządzenia.
                let koniec = kod == "ClientErrorNoImagesAvailable" || kod == "ClientErrorJobIdNotFound";
                if let Some(b) = r.stan().as_ref().and_then(|s| ze_stanu(s, !koniec)) {
                    return Err(b);
                }
                return match (koniec, strony.is_empty()) {
                    (true, false) => Ok(strony),
                    (true, true) => Err(pusty(z)),
                    (false, _) => Err(nieznana(&kod)),
                };
            }
        }
    }
}
