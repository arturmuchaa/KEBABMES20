//! Koperty SOAP protokołu WS-Scan i prosty odczyt odpowiedzi.
//! Nazwy elementów bierzemy bez przedrostków — każde urządzenie nadaje je po swojemu.

use quick_xml::events::Event;
use quick_xml::Reader;
use std::time::{SystemTime, UNIX_EPOCH};

const SKAN: &str = "http://schemas.microsoft.com/windows/2006/08/wdp/scan";
const ANONIM: &str = "http://schemas.xmlsoap.org/ws/2004/08/addressing/role/anonymous";

#[derive(Debug, Default, Clone)]
pub struct Wezel {
    pub nazwa: String,
    pub tekst: String,
    pub dzieci: Vec<Wezel>,
}

impl Wezel {
    /// Pierwszy węzeł na ścieżce „A/B/C” licząc od dzieci tego węzła.
    pub fn sciezka(&self, s: &str) -> Option<&Wezel> {
        s.split('/').try_fold(self, |w, n| w.dzieci.iter().find(|d| d.nazwa == n))
    }

    pub fn wartosc(&self, s: &str) -> &str {
        self.sciezka(s).map(|w| w.tekst.as_str()).unwrap_or("")
    }

    /// Wszystkie węzły o tej nazwie, na dowolnej głębokości.
    pub fn wszystkie<'a>(&'a self, nazwa: &str) -> Vec<&'a Wezel> {
        let mut out = Vec::new();
        for d in &self.dzieci {
            if d.nazwa == nazwa {
                out.push(d);
            }
            out.extend(d.wszystkie(nazwa));
        }
        out
    }

    pub fn pierwszy(&self, nazwa: &str) -> Option<&Wezel> {
        self.wszystkie(nazwa).into_iter().next()
    }
}

pub fn czytaj(xml: &[u8]) -> Option<Wezel> {
    let tekst = String::from_utf8_lossy(xml);
    let mut r = Reader::from_str(tekst.trim_start_matches('\u{feff}').trim());
    let mut stos = vec![Wezel::default()];
    let nazwa = |b: &[u8]| String::from_utf8_lossy(b).to_string();
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) => {
                if stos.len() > 64 {
                    return None;
                }
                stos.push(Wezel { nazwa: nazwa(e.local_name().as_ref()), ..Default::default() });
            }
            Ok(Event::Empty(e)) => {
                let w = Wezel { nazwa: nazwa(e.local_name().as_ref()), ..Default::default() };
                stos.last_mut()?.dzieci.push(w);
            }
            Ok(Event::Text(t)) => {
                if let Ok(t) = t.unescape() {
                    stos.last_mut()?.tekst.push_str(t.trim());
                }
            }
            Ok(Event::End(_)) => {
                let w = stos.pop()?;
                stos.last_mut()?.dzieci.push(w);
            }
            Ok(Event::Eof) => break,
            Err(_) => return None,
            _ => {}
        }
    }
    let korzen = stos.into_iter().next()?;
    korzen.dzieci.into_iter().find(|d| d.nazwa == "Envelope")
}

/// Powód odmowy, np. „ClientErrorNoImagesAvailable”.
pub fn odmowa(k: &Wezel) -> Option<String> {
    let f = k.sciezka("Body/Fault")?;
    let szczegol = f.wartosc("Code/Subcode/Value");
    let kod = if szczegol.is_empty() { f.wartosc("Code/Value") } else { szczegol };
    let kod = kod.rsplit(':').next().unwrap_or("").trim();
    Some(if kod.is_empty() { "Fault".into() } else { kod.to_string() })
}

fn czysc(t: &str) -> String {
    t.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// Identyfikator wiadomości. Musi być niepowtarzalny, nie tajny — stąd zegar i licznik.
pub fn uuid() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    let los = |n: u8| {
        let mut h = RandomState::new().build_hasher();
        h.write_u8(n);
        h.write_u128(SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        h.finish()
    };
    let (a, b) = (los(1), los(2));
    format!("urn:uuid:{:08x}-{:04x}-4{:03x}-a{:03x}-{:012x}",
        a >> 32, (a >> 16) & 0xffff, a & 0xfff, (b >> 48) & 0xfff, b & 0xffff_ffff_ffff)
}

fn koperta(cel: &str, akcja: &str, cialo: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
         <soap:Envelope xmlns:soap=\"http://www.w3.org/2003/05/soap-envelope\" \
         xmlns:wsa=\"http://schemas.xmlsoap.org/ws/2004/08/addressing\" xmlns:sca=\"{SKAN}\">\
         <soap:Header><wsa:MessageID>{}</wsa:MessageID><wsa:To>{}</wsa:To>\
         <wsa:ReplyTo><wsa:Address>{ANONIM}</wsa:Address></wsa:ReplyTo>\
         <wsa:Action>{akcja}</wsa:Action></soap:Header><soap:Body>{cialo}</soap:Body></soap:Envelope>",
        uuid(), czysc(cel))
}

pub fn opis_urzadzenia(cel: &str) -> String {
    koperta(cel, "http://schemas.xmlsoap.org/ws/2004/09/transfer/Get", "")
}

pub fn elementy(cel: &str, nazwy: &[&str]) -> String {
    let n: String = nazwy.iter().map(|n| format!("<sca:Name>sca:{n}</sca:Name>")).collect();
    koperta(cel, &format!("{SKAN}/GetScannerElements"),
        &format!("<sca:GetScannerElementsRequest><sca:RequestedElements>{n}</sca:RequestedElements></sca:GetScannerElementsRequest>"))
}

/// Czego żądamy od skanera. Wymiary w tysięcznych cala.
#[derive(Debug, Clone, PartialEq)]
pub struct Zlecenie {
    pub zrodlo: &'static str,
    pub format: String,
    pub kolor: &'static str,
    pub dpi: u32,
    /// `None` = urządzenie samo rozpoznaje rozmiar kartki.
    pub rozmiar: Option<(u32, u32)>,
}

pub fn zlec(cel: &str, z: &Zlecenie) -> String {
    let (rozmiar, obszar) = match z.rozmiar {
        None => ("<sca:DocumentSizeAutoDetect>true</sca:DocumentSizeAutoDetect>".to_string(), String::new()),
        Some((w, h)) => (
            format!("<sca:InputMediaSize><sca:Width>{w}</sca:Width><sca:Height>{h}</sca:Height></sca:InputMediaSize>"),
            format!("<sca:ScanRegion><sca:ScanRegionXOffset>0</sca:ScanRegionXOffset><sca:ScanRegionYOffset>0</sca:ScanRegionYOffset>\
                     <sca:ScanRegionWidth>{w}</sca:ScanRegionWidth><sca:ScanRegionHeight>{h}</sca:ScanRegionHeight></sca:ScanRegion>"),
        ),
    };
    // Z podajnika 0 = „wszystkie kartki, jakie są”; z szyby zawsze jedna.
    let ile = if z.zrodlo == "Platen" { 1 } else { 0 };
    koperta(cel, &format!("{SKAN}/CreateScanJob"), &format!(
        "<sca:CreateScanJobRequest><sca:ScanTicket>\
         <sca:JobDescription><sca:JobName>HDI</sca:JobName>\
         <sca:JobOriginatingUserName>PROTRIMA</sca:JobOriginatingUserName>\
         <sca:JobInformation>PROTRIMA</sca:JobInformation></sca:JobDescription>\
         <sca:DocumentParameters><sca:Format>{}</sca:Format><sca:ImagesToTransfer>{ile}</sca:ImagesToTransfer>\
         <sca:InputSize>{rozmiar}</sca:InputSize><sca:InputSource>{}</sca:InputSource>\
         <sca:MediaSides><sca:MediaFront><sca:ColorProcessing>{}</sca:ColorProcessing>\
         <sca:Resolution><sca:Width>{dpi}</sca:Width><sca:Height>{dpi}</sca:Height></sca:Resolution>{obszar}\
         </sca:MediaFront></sca:MediaSides></sca:DocumentParameters></sca:ScanTicket></sca:CreateScanJobRequest>",
        czysc(&z.format), z.zrodlo, z.kolor, dpi = z.dpi))
}

pub fn odbierz(cel: &str, id: &str, token: &str) -> String {
    koperta(cel, &format!("{SKAN}/RetrieveImage"), &format!(
        "<sca:RetrieveImageRequest><sca:DocumentDescription><sca:DocumentName>HDI.JPG</sca:DocumentName></sca:DocumentDescription>\
         <sca:JobId>{}</sca:JobId><sca:JobToken>{}</sca:JobToken></sca:RetrieveImageRequest>", czysc(id), czysc(token)))
}

pub fn anuluj(cel: &str, id: &str) -> String {
    koperta(cel, &format!("{SKAN}/CancelJob"),
        &format!("<sca:CancelJobRequest><sca:JobId>{}</sca:JobId></sca:CancelJobRequest>", czysc(id)))
}

pub fn szukaj(id: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
         <soap:Envelope xmlns:soap=\"http://www.w3.org/2003/05/soap-envelope\" \
         xmlns:wsa=\"http://schemas.xmlsoap.org/ws/2004/08/addressing\" \
         xmlns:wsd=\"http://schemas.xmlsoap.org/ws/2005/04/discovery\" \
         xmlns:wsdp=\"http://schemas.xmlsoap.org/ws/2006/02/devprof\"><soap:Header>\
         <wsa:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</wsa:Action>\
         <wsa:MessageID>{id}</wsa:MessageID>\
         <wsa:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</wsa:To></soap:Header>\
         <soap:Body><wsd:Probe><wsd:Types>wsdp:Device</wsd:Types></wsd:Probe></soap:Body></soap:Envelope>")
}
