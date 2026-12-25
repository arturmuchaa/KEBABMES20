//! Najmniejszy klient HTTP/1.1 potrzebny do rozmowy ze skanerem.
//!
//! Osobna biblioteka HTTP nie jest potrzebna: jedno POST na połączenie, bez
//! TLS. Za to MUSI dać się przerwać w trakcie — skaner odpowiada dopiero, gdy
//! skończy ciągnąć kartkę, a operator może się rozmyślić.

use super::{Blad, Wynik};
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const MAX_ODPOWIEDZ: usize = 80 * 1024 * 1024;
const CZAS_POLACZENIA: Duration = Duration::from_secs(4);
/// Co tyle sprawdzamy, czy operator nie nacisnął „Przerwij”.
const KROK: Duration = Duration::from_millis(250);

#[derive(Debug)]
pub struct Odpowiedz {
    pub status: u16,
    pub typ: String,
    pub cialo: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Adres {
    pub host: String,
    pub port: u16,
    pub sciezka: String,
}

pub fn rozbierz(url: &str) -> Wynik<Adres> {
    let zly = || Blad::nowy("adres", format!("Nieprawidłowy adres skanera: {url}"));
    if url.len() >= 8 && url[..8].eq_ignore_ascii_case("https://") {
        return Err(Blad::nowy("szyfrowanie",
            "Skaner wymaga połączenia szyfrowanego (SSL). Wyłącz SSL dla DPWS w ustawieniach urządzenia."));
    }
    let bez = url.get(..7).filter(|p| p.eq_ignore_ascii_case("http://")).map(|_| &url[7..]).ok_or_else(zly)?;
    let (host_port, sciezka) = match bez.find('/') {
        Some(i) => (&bez[..i], &bez[i..]),
        None => (bez, "/"),
    };
    // Adres idzie do nagłówków żądania — żadnych znaków sterujących ani spacji.
    if host_port.is_empty() || url.chars().any(|c| c.is_control() || c == ' ') {
        return Err(zly());
    }
    let (host, port) = if let Some(reszta) = host_port.strip_prefix('[') {
        let k = reszta.find(']').ok_or_else(zly)?;
        let port = match reszta[k + 1..].strip_prefix(':') {
            Some(p) => p.parse().map_err(|_| zly())?,
            None => 80,
        };
        (reszta[..k].to_string(), port)
    } else {
        match host_port.rsplit_once(':') {
            Some((h, p)) => (h.to_string(), p.parse().map_err(|_| zly())?),
            None => (host_port.to_string(), 80),
        }
    };
    if host.is_empty() {
        return Err(zly());
    }
    Ok(Adres { host, port, sciezka: sciezka.to_string() })
}

fn przerwano(stop: &AtomicBool) -> Wynik<()> {
    if stop.load(Ordering::SeqCst) {
        Err(Blad::nowy("przerwano", "Skanowanie przerwane."))
    } else {
        Ok(())
    }
}

fn polacz(a: &Adres) -> Wynik<TcpStream> {
    let brak = |e: String| Blad::nowy("brak_polaczenia",
        format!("Nie mogę połączyć się ze skanerem ({}). Sprawdź, czy urządzenie jest włączone i w tej samej sieci. [{e}]", a.host));
    let cele: Vec<SocketAddr> = (a.host.as_str(), a.port).to_socket_addrs().map_err(|e| brak(e.to_string()))?.collect();
    let mut ostatni = "brak adresu".to_string();
    for cel in cele {
        match TcpStream::connect_timeout(&cel, CZAS_POLACZENIA) {
            Ok(s) => return Ok(s),
            Err(e) => ostatni = e.to_string(),
        }
    }
    Err(brak(ostatni))
}

/// POST z odpowiedzią SOAP. `limit` = ile czekamy bez ŻADNYCH nowych danych.
pub fn post(url: &str, cialo: &str, limit: Duration, stop: &AtomicBool) -> Wynik<Odpowiedz> {
    let a = rozbierz(url)?;
    przerwano(stop)?;
    let mut s = polacz(&a)?;
    let zerwane = |e: std::io::Error| Blad::nowy("zerwane", format!("Połączenie ze skanerem zostało zerwane ({e})."));
    s.set_read_timeout(Some(KROK)).map_err(zerwane)?;
    s.set_write_timeout(Some(Duration::from_secs(10))).map_err(zerwane)?;
    let _ = s.set_nodelay(true);
    let host = if a.host.contains(':') { format!("[{}]", a.host) } else { a.host.clone() };
    // Nagłówki jak w WSDAPI Windows — część urządzeń innych klientów nie obsługuje.
    let glowa = format!(
        "POST {} HTTP/1.1\r\nHost: {}:{}\r\nContent-Type: application/soap+xml\r\nUser-Agent: WSDAPI\r\n\
         Cache-Control: no-cache\r\nPragma: no-cache\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
        a.sciezka, host, a.port, cialo.len());
    s.write_all(glowa.as_bytes()).map_err(zerwane)?;
    s.write_all(cialo.as_bytes()).map_err(zerwane)?;
    s.flush().map_err(zerwane)?;

    let mut buf: Vec<u8> = Vec::with_capacity(64 * 1024);
    let mut kawalek = vec![0u8; 64 * 1024];
    let mut ostatnie = Instant::now();
    loop {
        przerwano(stop)?;
        if let Some(o) = rozbierz_odpowiedz(&buf, false)? {
            return Ok(o);
        }
        match s.read(&mut kawalek) {
            Ok(0) => {
                return rozbierz_odpowiedz(&buf, true)?
                    .ok_or_else(|| Blad::nowy("zerwane", "Skaner zakończył połączenie w połowie. Spróbuj jeszcze raz."));
            }
            Ok(n) => {
                buf.extend_from_slice(&kawalek[..n]);
                ostatnie = Instant::now();
                if buf.len() > MAX_ODPOWIEDZ {
                    return Err(Blad::nowy("za_duzo", "Skan jest za duży."));
                }
            }
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::Interrupted) => {
                if ostatnie.elapsed() > limit {
                    return Err(Blad::nowy("czas",
                        "Skaner nie odpowiada. Sprawdź na jego ekranie, czy nie czeka na potwierdzenie albo nie zaciął się papier."));
                }
            }
            Err(e) => return Err(zerwane(e)),
        }
    }
}

fn znajdz(gdzie: &[u8], co: &[u8]) -> Option<usize> {
    if co.is_empty() || gdzie.len() < co.len() {
        return None;
    }
    gdzie.windows(co.len()).position(|w| w == co)
}

/// `None` = jeszcze nie wszystko przyszło.
fn rozbierz_odpowiedz(buf: &[u8], koniec: bool) -> Wynik<Option<Odpowiedz>> {
    let mut poczatek = 0;
    loop {
        let Some(k) = znajdz(&buf[poczatek..], b"\r\n\r\n") else { return Ok(None) };
        let glowa = String::from_utf8_lossy(&buf[poczatek..poczatek + k]).to_string();
        let od = poczatek + k + 4;
        let mut linie = glowa.split("\r\n");
        let status: u16 = linie.next().and_then(|l| l.split_whitespace().nth(1)).and_then(|x| x.parse().ok())
            .ok_or_else(|| Blad::nowy("odpowiedz", "Skaner odpowiedział niezrozumiale."))?;
        if status / 100 == 1 {
            poczatek = od; // „100 Continue” poprzedza właściwą odpowiedź
            continue;
        }
        let (mut typ, mut dlugosc, mut kawalkami) = (String::new(), None::<usize>, false);
        for l in linie {
            let Some((n, w)) = l.split_once(':') else { continue };
            let w = w.trim();
            match n.trim().to_ascii_lowercase().as_str() {
                "content-type" => typ = w.to_string(),
                "content-length" => dlugosc = w.parse().ok(),
                "transfer-encoding" => kawalkami = w.to_ascii_lowercase().contains("chunked"),
                _ => {}
            }
        }
        let reszta = &buf[od..];
        let cialo = if kawalkami {
            zloz_kawalki(reszta)?
        } else if let Some(d) = dlugosc {
            (reszta.len() >= d).then(|| reszta[..d].to_vec())
        } else if koniec {
            Some(reszta.to_vec())
        } else {
            None
        };
        return Ok(cialo.map(|cialo| Odpowiedz { status, typ, cialo }));
    }
}

fn zloz_kawalki(mut b: &[u8]) -> Wynik<Option<Vec<u8>>> {
    let mut out = Vec::new();
    loop {
        let Some(k) = znajdz(b, b"\r\n") else { return Ok(None) };
        let opis = String::from_utf8_lossy(&b[..k]).to_string();
        let ile = usize::from_str_radix(opis.split(';').next().unwrap_or("").trim(), 16)
            .map_err(|_| Blad::nowy("odpowiedz", "Skaner odpowiedział niezrozumiale."))?;
        b = &b[k + 2..];
        if ile == 0 {
            return Ok(Some(out));
        }
        if ile > MAX_ODPOWIEDZ {
            return Err(Blad::nowy("za_duzo", "Skan jest za duży."));
        }
        if b.len() < ile + 2 {
            return Ok(None);
        }
        out.extend_from_slice(&b[..ile]);
        b = &b[ile + 2..];
    }
}

/// Części odpowiedzi multipart: (nagłówki, treść). Pusta lista = to nie multipart.
pub fn czesci(o: &Odpowiedz) -> Vec<(String, Vec<u8>)> {
    if !o.typ.to_ascii_lowercase().starts_with("multipart/") {
        return Vec::new();
    }
    let Some(granica) = o.typ.split(';').find_map(|p| {
        let (n, w) = p.split_once('=')?;
        n.trim().eq_ignore_ascii_case("boundary").then(|| w.trim().trim_matches('"').to_string())
    }) else { return Vec::new() };
    if granica.is_empty() {
        return Vec::new();
    }
    let znak = format!("--{granica}").into_bytes();
    let mut b: &[u8] = &o.cialo;
    let mut out = Vec::new();
    let Some(p) = znajdz(b, &znak) else { return out };
    b = &b[p + znak.len()..];
    let kolejny = [b"\r\n".as_slice(), &znak].concat();
    while !b.starts_with(b"--") {
        let Some(k) = znajdz(b, &kolejny) else { break };
        let czesc = &b[..k];
        if let Some(g) = znajdz(czesc, b"\r\n\r\n") {
            out.push((String::from_utf8_lossy(&czesc[..g]).to_string(), czesc[g + 4..].to_vec()));
        }
        b = &b[k + kolejny.len()..];
    }
    out
}
