//! Wybrany skaner na tym komputerze: `skaner.json` obok ustawień druku.

use super::szukaj::Skaner;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Ustawienia {
    /// „siec” — własny most, „naps” — dotychczasowy NAPS2, puste — jeszcze nie wybrano.
    pub sposob: String,
    pub skaner: Option<Skaner>,
}

pub fn czytaj(katalog: &Path) -> Ustawienia {
    fs::read_to_string(katalog.join("skaner.json")).ok()
        .and_then(|t| serde_json::from_str(t.trim_start_matches('\u{feff}')).ok())
        .unwrap_or_default()
}

pub fn zapisz(katalog: &Path, u: &Ustawienia) -> Result<(), String> {
    let t = serde_json::to_string_pretty(u).map_err(|e| e.to_string())?;
    fs::create_dir_all(katalog).map_err(|e| e.to_string())?;
    let tmp = katalog.join("skaner.json.tmp");
    fs::write(&tmp, t).map_err(|e| e.to_string())?;
    fs::rename(&tmp, katalog.join("skaner.json")).map_err(|e| e.to_string())
}
