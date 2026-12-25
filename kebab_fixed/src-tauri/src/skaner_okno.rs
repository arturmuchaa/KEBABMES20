//! Polecenia okna (Tauri) dla własnego mostu skanera.
//!
//! Wszystkie są `async` albo `(async)`: skan trwa kilkanaście sekund, a zwykłe
//! polecenie Tauri biegnie w wątku okna i zamraża cały program.

use crate::skaner::skan::{self, Postep, Zrodlo};
use crate::skaner::szukaj::{self, Skaner};
use crate::skaner::ustawienia::{self, Ustawienia};
use crate::skaner::{dziennik, Blad, Wynik};
use base64::Engine;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::ipc::Channel;

static STOP: AtomicBool = AtomicBool::new(false);
/// Jedno skanowanie naraz — drugie kliknięcie nie wyśle drugiego zlecenia.
static ZAJETY: Mutex<()> = Mutex::new(());

fn katalog() -> std::path::PathBuf {
    crate::druk::ustawienia::katalog_domyslny()
}

#[tauri::command(async)]
pub fn skaner_ustawienia() -> Ustawienia {
    ustawienia::czytaj(&katalog())
}

#[tauri::command(async)]
pub fn skaner_zapisz(ustawienia: Ustawienia) -> Result<(), String> {
    ustawienia::zapisz(&katalog(), &ustawienia)
}

#[tauri::command(async)]
pub fn skaner_szukaj(ip: Option<String>) -> Wynik<Vec<Skaner>> {
    let _g = ZAJETY.try_lock().map_err(|_| Blad::nowy("trwa", "Skaner jest właśnie używany w tym programie."))?;
    STOP.store(false, Ordering::SeqCst);
    dziennik::czysc();
    szukaj::szukaj(ip.as_deref(), Duration::from_secs(4), &STOP)
}

#[tauri::command(async)]
pub fn skaner_skanuj(zrodlo: Zrodlo, postep: Channel<Postep>) -> Wynik<String> {
    let _g = ZAJETY.try_lock().map_err(|_| Blad::nowy("trwa", "Skanowanie już trwa."))?;
    STOP.store(false, Ordering::SeqCst);
    let mut u = ustawienia::czytaj(&katalog());
    let s = u.skaner.clone().filter(|s| !s.adres.is_empty())
        .ok_or_else(|| Blad::nowy("brak_skanera", "Najpierw wskaż skaner."))?;
    dziennik::czysc();
    dziennik::wpis(format!("{s:?} · {zrodlo:?}"));
    let wynik = skan::skanuj(&s, zrodlo, &STOP, &|p| { let _ = postep.send(p); });
    let (pdf, nowy) = wynik.inspect_err(|e| dziennik::wpis(format!("BŁĄD {}: {}", e.kod, e.message)))?;
    if let Some(n) = nowy {
        u.skaner = Some(n);
        let _ = ustawienia::zapisz(&katalog(), &u);
    }
    // To samo miejsce co dotąd — „ostatni skan” da się obejrzeć także z menu MES.
    let p = crate::scanner::last_scan_path();
    if let Some(d) = p.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    let _ = std::fs::write(&p, &pdf);
    Ok(base64::engine::general_purpose::STANDARD.encode(pdf))
}

#[tauri::command]
pub fn skaner_przerwij() {
    STOP.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub fn skaner_dziennik() -> String {
    dziennik::tekst()
}
