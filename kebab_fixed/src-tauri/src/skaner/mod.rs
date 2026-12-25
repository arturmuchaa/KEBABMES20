//! Własny most do skanera w biurze (bizhub C458) — bez NAPS2 i bez sterownika.
//!
//! PROTRIMA rozmawia z urządzeniem wprost po sieci zakładu protokołem WS-Scan
//! (ten sam, którym Windows obsługuje skanery sieciowe): znajduje skaner,
//! zleca skan i odbiera kolejne strony jako JPEG, z których składa PDF.
//! Połączenia są tylko WYCHODZĄCE — zapora Windows o nic nie pyta.
//!
//! W urządzeniu musi być raz włączone skanowanie z komputera: Web Connection,
//! tryb administratora → Network → DPWS Settings → Scanner Settings →
//! Scan Function = ON (fabrycznie OFF).
//!
//! Moduł nie zna Tauri — polecenia okna są w `skaner_okno.rs`. Dzięki temu testy uruchamiają cały przebieg na
//! udawanym skanerze, bez budowania programu.

pub mod dziennik;
pub mod http;
pub mod pdf;
pub mod skan;
pub mod soap;
pub mod szukaj;
pub mod ustawienia;

#[cfg(test)]
mod testy;

use serde::Serialize;

/// Powód niepowodzenia. `kod` wybiera w oknie przyciski (np. „Skanuj z szyby”),
/// `message` czyta człowiek — nazwa pola zgodna z `errorText()` na froncie.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Blad {
    pub kod: &'static str,
    pub message: String,
}

impl Blad {
    pub fn nowy(kod: &'static str, message: impl Into<String>) -> Self {
        Self { kod, message: message.into() }
    }
}

pub type Wynik<T> = Result<T, Blad>;
