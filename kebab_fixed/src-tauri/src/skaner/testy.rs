//! Cały przebieg skanu na udawanym skanerze (prawdziwe gniazda, ten sam protokół).

use super::skan::{mozliwosci, skanuj, zlecenie, Postep, Zrodlo};
use super::szukaj::{trafienia, z_opisu, Skaner};
use super::ustawienia::{czytaj, zapisz, Ustawienia};
use super::{http, pdf, soap, Blad};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const KOPERTA: &str = "<?xml version=\"1.0\"?><SOAP-ENV:Envelope xmlns:SOAP-ENV=\"http://www.w3.org/2003/05/soap-envelope\" xmlns:wscn=\"http://schemas.microsoft.com/windows/2006/08/wdp/scan\"><SOAP-ENV:Header/><SOAP-ENV:Body>@</SOAP-ENV:Body></SOAP-ENV:Envelope>";

/// Nagłówek JPEG wystarcza: most nie dekoduje obrazu, tylko czyta jego wymiary.
fn jpeg(w: u16, h: u16, skl: u8) -> Vec<u8> {
    let mut j = vec![0xFF, 0xD8, 0xFF, 0xE0, 0, 16];
    j.extend_from_slice(b"JFIF\0\x01\x01\x01\x01\x2c\x01\x2c\0\0");
    j.extend_from_slice(&[0xFF, 0xC0, 0, 8 + 3 * skl, 8]);
    j.extend_from_slice(&h.to_be_bytes());
    j.extend_from_slice(&w.to_be_bytes());
    j.push(skl);
    j.extend(std::iter::repeat(0).take(3 * skl as usize));
    // Treść z „\r\n--” w środku — podział multipart nie może się na niej pomylić.
    j.extend_from_slice(b"\xFF\xDA\0\x02dane\r\n--nie-granica\r\n\r\ndane\xFF\xD9");
    j
}

#[derive(Default, Clone)]
struct Zachowanie {
    stron: usize,
    /// Powód stanu urządzenia („MediaJam”…), pusty = wszystko dobrze.
    stan: &'static str,
    /// Stan pojawiający się dopiero po oddaniu tylu stron.
    stan_po: usize,
    odmowa_zlecenia: &'static str,
    odrzuca_auto_rozmiar: bool,
    /// Tyle pierwszych zleceń odrzuca z powodu rozgrzewania.
    grzeje: usize,
    kawalkami: bool,
    milczy_na_stronie: bool,
}

struct Atrapa { adres: String, zadania: Arc<Mutex<Vec<String>>> }

fn atrapa(z: Zachowanie) -> Atrapa {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let adres = format!("http://{}/wsd/scan", l.local_addr().unwrap());
    let zadania = Arc::new(Mutex::new(Vec::new()));
    let zapis = zadania.clone();
    std::thread::spawn(move || {
        let (mut oddane, mut zlecen) = (0usize, 0usize);
        for s in l.incoming().flatten() {
            obsluz(s, &z, &zapis, &mut oddane, &mut zlecen);
        }
    });
    Atrapa { adres, zadania }
}

fn obsluz(mut s: TcpStream, z: &Zachowanie, zapis: &Mutex<Vec<String>>, oddane: &mut usize, zlecen: &mut usize) {
    let mut b = Vec::new();
    let mut k = [0u8; 4096];
    let zadanie = loop {
        let n = s.read(&mut k).unwrap_or(0);
        b.extend_from_slice(&k[..n]);
        let t = String::from_utf8_lossy(&b).to_string();
        if let Some(g) = t.find("\r\n\r\n") {
            let dl: usize = t[..g].lines().find_map(|l| l.strip_prefix("Content-Length: ")).unwrap().trim().parse().unwrap();
            if b.len() >= g + 4 + dl { break t; }
        }
        if n == 0 { return; }
    };
    zapis.lock().unwrap().push(zadanie.clone());
    let odmowa = |k: &str| (400, "application/soap+xml".to_string(), KOPERTA.replace('@', &format!(
        "<SOAP-ENV:Fault><SOAP-ENV:Code><SOAP-ENV:Value>SOAP-ENV:Sender</SOAP-ENV:Value><SOAP-ENV:Subcode><SOAP-ENV:Value>wscn:{k}</SOAP-ENV:Value></SOAP-ENV:Subcode></SOAP-ENV:Code></SOAP-ENV:Fault>")).into_bytes());
    let dobrze = |t: String| (200, "application/soap+xml; charset=utf-8".to_string(), KOPERTA.replace('@', &t).into_bytes());
    let grzeje = *zlecen <= z.grzeje && z.grzeje > 0;
    let (status, typ, cialo) = if zadanie.contains("GetScannerElementsRequest") {
        let stan = if grzeje { "LampWarming" } else if *oddane >= z.stan_po && !z.stan.is_empty() { z.stan } else { "None" };
        dobrze(format!("<wscn:GetScannerElementsResponse><wscn:ScannerElements><wscn:ElementData>{MOZLIWOSCI}</wscn:ElementData>\
            <wscn:ElementData><wscn:ScannerStatus><wscn:ScannerState>Idle</wscn:ScannerState><wscn:ScannerStateReasons><wscn:ScannerStateReason>{stan}</wscn:ScannerStateReason></wscn:ScannerStateReasons></wscn:ScannerStatus></wscn:ElementData></wscn:ScannerElements></wscn:GetScannerElementsResponse>"))
    } else if zadanie.contains("CreateScanJobRequest") {
        *zlecen += 1;
        if *zlecen <= z.grzeje { odmowa("ServerErrorNotAcceptingJobs") }
        else if !z.odmowa_zlecenia.is_empty() { odmowa(z.odmowa_zlecenia) }
        else if z.odrzuca_auto_rozmiar && zadanie.contains("DocumentSizeAutoDetect") { odmowa("ClientErrorInvalidScanTicket") }
        else { dobrze("<wscn:CreateScanJobResponse><wscn:JobId>7</wscn:JobId><wscn:JobToken>tok&amp;en</wscn:JobToken></wscn:CreateScanJobResponse>".into()) }
    } else if zadanie.contains("RetrieveImageRequest") {
        if z.milczy_na_stronie { std::thread::sleep(Duration::from_secs(20)); return; }
        if *oddane >= z.stron { odmowa("ClientErrorNoImagesAvailable") } else {
            *oddane += 1;
            let mut c = b"\r\n--gr 1\r\nContent-Type: application/xop+xml\r\n\r\n<x/>\r\n--gr 1\r\nContent-Type: image/jpeg\r\nContent-ID: <1>\r\n\r\n".to_vec();
            c.extend(jpeg(3507, 2480, 1));
            c.extend_from_slice(b"\r\n--gr 1--\r\n");
            (200, "multipart/related; type=\"application/xop+xml\"; boundary=\"gr 1\"".to_string(), c)
        }
    } else { dobrze("<wscn:CancelJobResponse/>".into()) };
    let _ = write!(s, "HTTP/1.1 {status} X\r\nContent-Type: {typ}\r\n");
    if z.kawalkami {
        let _ = s.write_all(b"Transfer-Encoding: chunked\r\n\r\n");
        for k in cialo.chunks(37) {
            let _ = write!(s, "{:x}\r\n", k.len());
            let _ = s.write_all(k);
            let _ = s.write_all(b"\r\n");
        }
        let _ = s.write_all(b"0\r\n\r\n");
    } else {
        let _ = write!(s, "Content-Length: {}\r\n\r\n", cialo.len());
        let _ = s.write_all(&cialo);
    }
}

const MOZLIWOSCI: &str = "<wscn:ScannerConfiguration><wscn:DeviceSettings><wscn:FormatsSupported><wscn:FormatValue>dib</wscn:FormatValue><wscn:FormatValue>jfif</wscn:FormatValue></wscn:FormatsSupported><wscn:DocumentSizeAutoDetectSupported>1</wscn:DocumentSizeAutoDetectSupported></wscn:DeviceSettings>\
<wscn:Platen><wscn:PlatenResolutions><wscn:Widths><wscn:Width>200</wscn:Width><wscn:Width>300</wscn:Width></wscn:Widths><wscn:Heights><wscn:Height>200</wscn:Height><wscn:Height>300</wscn:Height></wscn:Heights></wscn:PlatenResolutions><wscn:PlatenColor><wscn:ColorEntry>RGB24</wscn:ColorEntry><wscn:ColorEntry>Grayscale8</wscn:ColorEntry></wscn:PlatenColor><wscn:PlatenMaximumSize><wscn:Width>11693</wscn:Width><wscn:Height>17008</wscn:Height></wscn:PlatenMaximumSize></wscn:Platen>\
<wscn:ADF><wscn:ADFSupportsDuplex>1</wscn:ADFSupportsDuplex><wscn:ADFFront><wscn:ADFResolutions><wscn:Widths><wscn:Width>300</wscn:Width><wscn:Width>600</wscn:Width></wscn:Widths><wscn:Heights><wscn:Height>300</wscn:Height></wscn:Heights></wscn:ADFResolutions><wscn:ADFColor><wscn:ColorEntry>Grayscale8</wscn:ColorEntry></wscn:ADFColor><wscn:ADFMaximumSize><wscn:Width>11693</wscn:Width><wscn:Height>17008</wscn:Height></wscn:ADFMaximumSize></wscn:ADFFront></wscn:ADF></wscn:ScannerConfiguration>";

fn uruchom(a: &Atrapa, z: Zrodlo) -> (Result<Vec<u8>, Blad>, Vec<Postep>) {
    let s = Skaner { nazwa: "Atrapa".into(), adres: a.adres.clone(), ..Default::default() };
    let kroki = Mutex::new(Vec::new());
    let w = skanuj(&s, z, &AtomicBool::new(false), &|p| kroki.lock().unwrap().push(p)).map(|w| w.0);
    (w, kroki.into_inner().unwrap())
}

fn zlecenia(a: &Atrapa) -> Vec<String> {
    a.zadania.lock().unwrap().iter().filter(|z| z.contains("CreateScanJobRequest")).cloned().collect()
}

fn stron_w(pdf: &[u8]) -> usize {
    String::from_utf8_lossy(pdf).matches("/Type /Page ").count()
}

#[test]
fn podajnik_wszystkie_strony_w_jednym_pdf() {
    let a = atrapa(Zachowanie { stron: 3, ..Default::default() });
    let (w, kroki) = uruchom(&a, Zrodlo::Podajnik);
    let pdf = w.unwrap();
    assert!(pdf.starts_with(b"%PDF-1.4") && pdf.ends_with(b"%%EOF\n"));
    assert_eq!(stron_w(&pdf), 3);
    let t = String::from_utf8_lossy(&pdf);
    assert!(t.contains("/DeviceGray") && t.contains("/MediaBox [0 0 841.68 595.20]"));
    assert_eq!(kroki.iter().filter(|k| k.etap == "skanuje").map(|k| k.strona).collect::<Vec<_>>(), [1, 2, 3, 4]);
    let z = &zlecenia(&a)[0];
    assert!(z.contains(">ADF<") && z.contains(">Grayscale8<") && z.contains(">jfif<") && z.contains("<sca:Width>300</sca:Width>"));
    assert!(z.contains("DocumentSizeAutoDetect") && z.contains("<sca:ImagesToTransfer>0<"));
    // Token wraca do skanera dokładnie taki, jaki dostaliśmy (też ze znakiem &).
    assert!(a.zadania.lock().unwrap().iter().any(|z| z.contains("<sca:JobToken>tok&amp;en</sca:JobToken>")));
}

#[test]
fn odpowiedz_w_kawalkach_daje_to_samo() {
    let a = atrapa(Zachowanie { stron: 1, kawalkami: true, ..Default::default() });
    let pdf = uruchom(&a, Zrodlo::Podajnik).0.unwrap();
    let obraz = jpeg(3507, 2480, 1);
    assert!(pdf.windows(obraz.len()).any(|w| w == obraz), "obraz wchodzi do PDF bajt w bajt");
}

#[test]
fn szyba_jedna_strona() {
    let a = atrapa(Zachowanie { stron: 5, ..Default::default() });
    assert_eq!(stron_w(&uruchom(&a, Zrodlo::Szyba).0.unwrap()), 1);
    let z = &zlecenia(&a)[0];
    assert!(z.contains(">Platen<") && z.contains("<sca:ImagesToTransfer>1<"));
}

#[test]
fn pusty_podajnik_ma_wlasny_kod() {
    let a = atrapa(Zachowanie::default());
    assert_eq!(uruchom(&a, Zrodlo::Podajnik).0.unwrap_err().kod, "pusty_podajnik");
    let b = atrapa(Zachowanie { odmowa_zlecenia: "ClientErrorNoImagesAvailable", ..Default::default() });
    assert_eq!(uruchom(&b, Zrodlo::Podajnik).0.unwrap_err().kod, "pusty_podajnik");
}

#[test]
fn zaciecie_w_polowie_nie_oddaje_urwanego_dokumentu() {
    let a = atrapa(Zachowanie { stron: 1, stan: "MediaJam", stan_po: 1, ..Default::default() });
    assert_eq!(uruchom(&a, Zrodlo::Podajnik).0.unwrap_err().kod, "zaciecie");
    assert!(a.zadania.lock().unwrap().last().unwrap().contains("CancelJobRequest"), "zlecenie zwolnione");
}

#[test]
fn ogolna_uwaga_urzadzenia_nie_blokuje_skanu() {
    let a = atrapa(Zachowanie { stron: 1, stan: "AttentionRequired", ..Default::default() });
    assert_eq!(stron_w(&uruchom(&a, Zrodlo::Podajnik).0.unwrap()), 1);
    let b = atrapa(Zachowanie { stron: 1, stan: "CoverOpen", ..Default::default() });
    assert_eq!(uruchom(&b, Zrodlo::Podajnik).0.unwrap_err().kod, "klapa");
}

#[test]
fn odrzucony_auto_rozmiar_to_druga_proba_z_a4() {
    let a = atrapa(Zachowanie { stron: 1, odrzuca_auto_rozmiar: true, ..Default::default() });
    assert!(uruchom(&a, Zrodlo::Podajnik).0.is_ok());
    let z = zlecenia(&a);
    assert_eq!(z.len(), 2);
    assert!(z[1].contains("<sca:ScanRegionWidth>11693<") && z[1].contains("<sca:ScanRegionHeight>8268<"));
}

#[test]
fn rozgrzewanie_czeka_i_skanuje() {
    let a = atrapa(Zachowanie { stron: 1, grzeje: 2, ..Default::default() });
    assert!(uruchom(&a, Zrodlo::Podajnik).0.is_ok());
    assert_eq!(zlecenia(&a).len(), 3);
}

#[test]
fn brak_uprawnien_mowi_co_zrobic() {
    let a = atrapa(Zachowanie { odmowa_zlecenia: "ClientErrorNotAuthorized", ..Default::default() });
    let b = uruchom(&a, Zrodlo::Podajnik).0.unwrap_err();
    assert_eq!(b.kod, "odmowa");
    assert!(b.message.contains("administrator"));
    assert_eq!(zlecenia(&a).len(), 1, "bez ponawiania");
}

#[test]
fn przerwanie_dziala_od_razu_i_zwalnia_skaner() {
    let a = atrapa(Zachowanie { stron: 1, milczy_na_stronie: true, ..Default::default() });
    let stop = Arc::new(AtomicBool::new(false));
    let s2 = stop.clone();
    std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(400)); s2.store(true, Ordering::SeqCst); });
    let start = Instant::now();
    let s = Skaner { adres: a.adres.clone(), ..Default::default() };
    // Atrapa jest jednowątkowa i milczy, więc anulowanie samo czeka do 5 s — liczy się kod.
    let e = skanuj(&s, Zrodlo::Podajnik, &stop, &|_| {}).unwrap_err();
    assert_eq!(e.kod, "przerwano");
    assert!(start.elapsed() < Duration::from_secs(8));
}

#[test]
fn wylaczony_skaner_to_czytelny_blad() {
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let s = Skaner { adres: format!("http://127.0.0.1:{port}/x"), ..Default::default() };
    assert_eq!(skanuj(&s, Zrodlo::Podajnik, &AtomicBool::new(false), &|_| {}).unwrap_err().kod, "brak_polaczenia");
}

#[test]
fn rozdzielczosc_i_kolor_dobrane_do_urzadzenia() {
    let k = soap::czytaj(KOPERTA.replace('@', MOZLIWOSCI).as_bytes()).unwrap();
    let mut m = mozliwosci(&k).unwrap();
    assert_eq!(m.podajnik.as_ref().unwrap().dpi, [300]); // 600 tylko w poziomie — odpada
    m.podajnik.as_mut().unwrap().dpi = vec![200, 400, 600];
    assert_eq!(zlecenie(&m, Zrodlo::Podajnik).unwrap().dpi, 400);
    m.podajnik.as_mut().unwrap().dpi = vec![100, 200];
    m.podajnik.as_mut().unwrap().kolory = vec!["RGB24".into()];
    let z = zlecenie(&m, Zrodlo::Podajnik).unwrap();
    assert_eq!((z.dpi, z.kolor), (200, "RGB24"));
    m.sam_rozmiar = false;
    assert_eq!(zlecenie(&m, Zrodlo::Podajnik).unwrap().rozmiar, Some((11693, 8268)));
    m.podajnik.as_mut().unwrap().max = (8500, 14000);
    assert_eq!(zlecenie(&m, Zrodlo::Podajnik).unwrap().rozmiar, Some((8268, 11693)));
    m.formaty = vec!["dib".into()];
    assert_eq!(zlecenie(&m, Zrodlo::Podajnik).unwrap_err().kod, "format");
    m.podajnik = None;
    assert_eq!(zlecenie(&m, Zrodlo::Podajnik).unwrap_err().kod, "brak_zrodla");
}

#[test]
fn opis_urzadzenia_ze_skanowaniem_i_bez() {
    let sonda = KOPERTA.replace('@', "<d:ProbeMatches xmlns:d=\"x\"><d:ProbeMatch><a:EndpointReference xmlns:a=\"y\"><a:Address>urn:uuid:11</a:Address></a:EndpointReference><d:XAddrs>http://192.168.1.50:5358/wsd http://[fe80::1]:5358/wsd</d:XAddrs></d:ProbeMatch></d:ProbeMatches>");
    assert_eq!(trafienia(sonda.as_bytes()), [("urn:uuid:11".to_string(), vec!["http://192.168.1.50:5358/wsd".to_string(), "http://[fe80::1]:5358/wsd".to_string()])]);
    let usluga = |typ: &str, sc: &str| format!("<p:Hosted><a:EndpointReference xmlns:a=\"y\"><a:Address>http://192.168.1.50:5358/{sc}</a:Address></a:EndpointReference><p:Types>w:{typ}</p:Types></p:Hosted>");
    let opis = |u: String| KOPERTA.replace('@', &format!("<m:Metadata xmlns:m=\"m\" xmlns:p=\"p\"><p:ThisDevice><p:FriendlyName>Biuro</p:FriendlyName></p:ThisDevice><p:Relationship>{u}</p:Relationship></m:Metadata>"));
    let s = z_opisu(opis(usluga("PrinterServiceType", "druk") + &usluga("ScannerServiceType", "skan")).as_bytes(), "urn:uuid:11", "http://192.168.1.50:5358/wsd").unwrap();
    assert_eq!((s.nazwa.as_str(), s.ip.as_str(), s.adres.as_str()), ("Biuro", "192.168.1.50", "http://192.168.1.50:5358/skan"));
    let bez = z_opisu(opis(usluga("PrinterServiceType", "druk")).as_bytes(), "urn:uuid:11", "http://192.168.1.50:5358/wsd").unwrap();
    assert_eq!(bez.adres, "");
}

#[test]
fn adresy() {
    assert_eq!(http::rozbierz("http://10.0.0.5/a").unwrap().port, 80);
    assert_eq!(http::rozbierz("http://[fe80::1]:5358/a").unwrap().host, "fe80::1");
    assert_eq!(http::rozbierz("https://10.0.0.5/a").unwrap_err().kod, "szyfrowanie");
    for zly in ["ftp://x", "http://", "http://a:b/", "http://a/\r\nX: 1", "ąęćżźół"] {
        assert_eq!(http::rozbierz(zly).unwrap_err().kod, "adres", "{zly}");
    }
}

#[test]
fn uszkodzony_obraz_nie_udaje_skanu() {
    assert!(pdf::wymiary(b"\xFF\xD8\xFF\xD9").is_none());
    assert!(pdf::wymiary(b"\xFF\xD8\xFF\xC0\x00\x11\x08").is_none());
    assert_eq!(pdf::wymiary(&jpeg(100, 50, 3)), Some((100, 50, 3)));
    assert_eq!(pdf::z_jpegow(&[b"\xFF\xD8xx".to_vec()], 300).unwrap_err().kod, "zly_obraz");
}

#[test]
fn ustawienia_zapis_i_odczyt() {
    let d = std::env::temp_dir().join(format!("skaner-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    assert_eq!(czytaj(&d), Ustawienia::default());
    let u = Ustawienia { sposob: "siec".into(), skaner: Some(Skaner { nazwa: "Biuro".into(), ip: "10.0.0.5".into(), id: "u".into(), adres: "http://10.0.0.5/s".into() }) };
    zapisz(&d, &u).unwrap();
    assert_eq!(czytaj(&d), u);
    std::fs::write(d.join("skaner.json"), "{zepsute").unwrap();
    assert_eq!(czytaj(&d), Ustawienia::default());
    let _ = std::fs::remove_dir_all(&d);
}
