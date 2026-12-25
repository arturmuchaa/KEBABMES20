//! Przebieg ostatniego skanu — do skopiowania z okna, gdy coś nie działa.
//! Na miejscu nie ma programisty, więc bez tego zostaje zgadywanie.

use std::sync::Mutex;

static WPISY: Mutex<Vec<String>> = Mutex::new(Vec::new());
const MAX_WPISOW: usize = 200;
const MAX_WPIS: usize = 6000;

pub fn czysc() {
    if let Ok(mut w) = WPISY.lock() {
        w.clear();
    }
}

pub fn wpis(t: impl AsRef<str>) {
    let t: String = t.as_ref().chars().take(MAX_WPIS).collect();
    if let Ok(mut w) = WPISY.lock() {
        if w.len() >= MAX_WPISOW {
            w.remove(0);
        }
        w.push(t);
    }
}

pub fn tekst() -> String {
    WPISY.lock().map(|w| w.join("\n")).unwrap_or_default()
}
