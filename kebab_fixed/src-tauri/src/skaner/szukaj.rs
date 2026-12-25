//! Szukanie skanera w sieci zakładu (WS-Discovery) i odczyt jego opisu.

use super::{dziennik, http, soap, Blad, Wynik};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs, UdpSocket};
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

const GRUPA: (Ipv4Addr, u16) = (Ipv4Addr::new(239, 255, 255, 250), 3702);
const STALY_ADRES: &str = "/StableWSDiscoveryEndpoint/schemas-xmlsoap-org_ws_2005_04_discovery";
const CZAS_OPISU: Duration = Duration::from_secs(8);

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Skaner {
    pub nazwa: String,
    pub ip: String,
    /// Stały identyfikator urządzenia — po zmianie IP znajdujemy je od nowa.
    pub id: String,
    /// Adres usługi skanowania; pusty = urządzenie ma skanowanie z komputera wyłączone.
    pub adres: String,
}

/// Własne adresy IPv4 — zapytanie wysyłamy każdą kartą sieciową, bo przy Wi-Fi
/// i kablu naraz Windows wybrałby jedną, niekoniecznie tę z drukarką.
fn wlasne_adresy() -> Vec<Ipv4Addr> {
    let mut out: Vec<Ipv4Addr> = Vec::new();
    let mut dodaj = |ip: IpAddr| {
        if let IpAddr::V4(v) = ip {
            if !v.is_loopback() && !v.is_unspecified() && !out.contains(&v) {
                out.push(v);
            }
        }
    };
    if let Ok(s) = UdpSocket::bind("0.0.0.0:0") {
        if s.connect(GRUPA).is_ok() {
            if let Ok(a) = s.local_addr() {
                dodaj(a.ip());
            }
        }
    }
    if let Some(nazwa) = std::env::var_os("COMPUTERNAME").and_then(|n| n.into_string().ok()) {
        if let Ok(lista) = (nazwa.as_str(), 0u16).to_socket_addrs() {
            lista.for_each(|a| dodaj(a.ip()));
        }
    }
    out
}

/// (identyfikator, adresy opisu) z odpowiedzi ProbeMatches.
pub fn trafienia(xml: &[u8]) -> Vec<(String, Vec<String>)> {
    let Some(k) = soap::czytaj(xml) else { return Vec::new() };
    k.wszystkie("ProbeMatch").into_iter().map(|m| {
        let adresy = m.wartosc("XAddrs").split_whitespace().map(str::to_string).collect();
        (m.wartosc("EndpointReference/Address").to_string(), adresy)
    }).collect()
}

/// Opis urządzenia → nazwa i adres usługi skanowania.
pub fn z_opisu(xml: &[u8], id: &str, adres_opisu: &str) -> Option<Skaner> {
    let k = soap::czytaj(xml)?;
    let ip = http::rozbierz(adres_opisu).ok()?.host;
    let przyjazna = k.pierwszy("FriendlyName").map(|w| w.tekst.clone()).unwrap_or_default();
    let model = k.pierwszy("ModelName").map(|w| w.tekst.clone()).unwrap_or_default();
    let adres = k.wszystkie("Hosted").into_iter()
        .find(|h| h.wartosc("Types").contains("ScannerServiceType"))
        .and_then(|h| h.wszystkie("Address").into_iter().map(|a| a.tekst.clone())
            .find(|a| http::rozbierz(a).map(|r| !r.host.contains(':')).unwrap_or(false)))
        .unwrap_or_default();
    let nazwa = [przyjazna, model, ip.clone()].into_iter().find(|n| !n.trim().is_empty()).unwrap_or_default();
    Some(Skaner { nazwa, ip, id: id.to_string(), adres })
}

fn opis(id: &str, adres: &str, stop: &AtomicBool) -> Wynik<Option<Skaner>> {
    // Opis pobieramy spod podanego adresu, ale w kopercie „do kogo” wpisujemy identyfikator.
    let o = http::post(adres, &soap::opis_urzadzenia(if id.is_empty() { adres } else { id }), CZAS_OPISU, stop)?;
    dziennik::wpis(format!("opis {adres} → HTTP {}\n{}", o.status, String::from_utf8_lossy(&o.cialo)));
    Ok(z_opisu(&o.cialo, id, adres))
}

/// Pyta sieć (i ewentualnie wskazany adres), kto umie skanować.
/// Drukarki z wyłączonym skanowaniem też zwraca — wtedy wiadomo, co włączyć.
pub fn szukaj(ip: Option<&str>, czas: Duration, stop: &AtomicBool) -> Wynik<Vec<Skaner>> {
    let wskazany: Option<Ipv4Addr> = match ip.map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) => Some(t.parse().map_err(|_| Blad::nowy("adres", "Wpisz adres IP drukarki, np. 192.168.1.50."))?),
        None => None,
    };
    let mut znalezione: BTreeMap<String, (String, Vec<String>)> = BTreeMap::new();
    let mut dodaj = |xml: &[u8]| for (id, adresy) in trafienia(xml) {
        dziennik::wpis(format!("odpowiedź: {id} {}", adresy.join(" ")));
        let klucz = if id.is_empty() { adresy.join(" ") } else { id.clone() };
        let w = znalezione.entry(klucz).or_insert((id, Vec::new()));
        for a in adresy {
            if !w.1.contains(&a) { w.1.push(a); }
        }
    };

    let adresy = wlasne_adresy();
    dziennik::wpis(format!("szukam skanera; karty sieciowe: {adresy:?}; wskazany: {wskazany:?}"));
    let gniazda: Vec<UdpSocket> = adresy.iter()
        .filter_map(|a| UdpSocket::bind((*a, 0)).ok())
        .chain(if adresy.is_empty() { UdpSocket::bind("0.0.0.0:0").ok() } else { None })
        .collect();
    let id = soap::uuid();
    let pytanie = soap::szukaj(&id);
    let wyslij = || for g in &gniazda {
        let _ = g.set_read_timeout(Some(Duration::from_millis(80)));
        if let Some(ip) = wskazany {
            let _ = g.send_to(pytanie.as_bytes(), SocketAddr::from((ip, GRUPA.1)));
        }
        let _ = g.send_to(pytanie.as_bytes(), GRUPA);
    };
    let start = Instant::now();
    let mut powtorka = false;
    wyslij();
    let mut buf = vec![0u8; 65_535];
    while start.elapsed() < czas && !gniazda.is_empty() {
        if stop.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(Blad::nowy("przerwano", "Szukanie przerwane."));
        }
        // UDP ginie po cichu — pytamy drugi raz.
        if !powtorka && start.elapsed() > czas / 3 {
            powtorka = true;
            wyslij();
        }
        for g in &gniazda {
            // Błąd odbioru (np. „port zamknięty” z innego urządzenia) nie kończy szukania.
            if let Ok((n, _)) = g.recv_from(&mut buf) {
                dodaj(&buf[..n]);
            }
        }
    }
    if let Some(ip) = wskazany {
        // Gdy sieć nie przepuszcza rozgłaszania, pytamy urządzenie wprost.
        if let Ok(o) = http::post(&format!("http://{ip}{STALY_ADRES}"), &pytanie, Duration::from_secs(5), stop) {
            dodaj(&o.cialo);
        }
    }

    let mut out: Vec<Skaner> = Vec::new();
    for (_, (id, adresy)) in znalezione {
        for a in adresy {
            if wskazany.is_some_and(|w| http::rozbierz(&a).map(|r| r.host != w.to_string()).unwrap_or(true)) {
                continue;
            }
            match opis(&id, &a, stop) {
                Ok(Some(s)) => { out.push(s); break; }
                Ok(None) => {}
                Err(e) => dziennik::wpis(format!("opis {a}: {}", e.message)),
            }
        }
    }
    // Skanery przed drukarkami, które nie mają włączonego skanowania.
    out.sort_by(|a, b| a.adres.is_empty().cmp(&b.adres.is_empty()).then(a.nazwa.cmp(&b.nazwa)));
    dziennik::wpis(format!("znalezione: {out:?}"));
    Ok(out)
}
