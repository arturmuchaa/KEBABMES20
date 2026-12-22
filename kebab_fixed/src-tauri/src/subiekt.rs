//! Faktury przez Subiekta GT, wbudowane w PROTRIMĘ.
//!
//! Na komputerze z Subiektem PROTRIMA sama uruchamia w tle program
//! `tools/subiekt/faktury.ps1` (bez okna), pilnuje, żeby działał, i pokazuje ikonę
//! przy zegarze. Program sprawdza numer procesu PROTRIMY (`-Rodzic`): po jej
//! zamknięciu kończy zaczętą fakturę i sam się wyłącza. Nigdy go nie ubijamy —
//! przerwana faktura to pytanie „powstała czy nie”.
//!
//! Komputer jest połączony, gdy w `<dane lokalne>/subiekt/ustawienia.json` jest kod.

use serde::Serialize;

#[derive(Serialize, Clone, Default, Debug, PartialEq)]
pub struct SubiektTu {
    /// Ten komputer jest połączony z PROTRIMĄ jako „komputer z Subiektem”.
    pub tu: bool,
    /// Program do faktur działa.
    pub dziala: bool,
    /// Na tym komputerze jest zainstalowany Subiekt (Sfera).
    pub jest: bool,
    /// Ostatni wpis z dziennika programu.
    pub opis: String,
}

#[tauri::command]
pub async fn subiekt_stan(_app: tauri::AppHandle) -> Result<Option<SubiektTu>, String> {
    #[cfg(feature = "protrima")]
    return pilnowanie::stan(&_app).map(Some);
    #[cfg(not(feature = "protrima"))]
    Ok(None)
}

#[tauri::command]
pub async fn subiekt_polacz(_app: tauri::AppHandle, kod: String) -> Result<(), String> {
    #[cfg(feature = "protrima")]
    return pilnowanie::polacz(&_app, &kod);
    #[cfg(not(feature = "protrima"))]
    let _ = kod;
    #[cfg(not(feature = "protrima"))]
    Err("Dostępne tylko w PROTRIMIE.".into())
}

#[cfg(any(feature = "protrima", test))]
mod program {
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Stdio};

    const SKRYPT: &[u8] = include_bytes!("../../tools/subiekt/faktury.ps1");

    /// PowerShell 5.1 zapisuje UTF-8 z BOM-em — serde go nie przyjmuje.
    fn czytaj(p: &Path) -> Option<String> {
        let b = std::fs::read(p).ok()?;
        Some(String::from_utf8_lossy(&b).trim_start_matches('\u{feff}').to_string())
    }

    fn ustawienia(dir: &Path) -> serde_json::Map<String, serde_json::Value> {
        czytaj(&dir.join("ustawienia.json")).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    }

    pub fn kod(dir: &Path) -> Option<String> {
        ustawienia(dir).get("kod").and_then(|k| k.as_str()).filter(|k| !k.is_empty()).map(String::from)
    }

    /// Zmienia tylko kod; pozostałe ustawienia (np. wzorce wydruku) zostają.
    pub fn zapisz_kod(dir: &Path, kod: &str) -> std::io::Result<()> {
        std::fs::create_dir_all(dir)?;
        let mut u = ustawienia(dir);
        u.insert("kod".into(), kod.trim().into());
        let tmp = dir.join("ustawienia.nowe");
        std::fs::write(&tmp, serde_json::to_vec_pretty(&u)?)?;
        std::fs::rename(tmp, dir.join("ustawienia.json"))
    }

    /// Ostatni wpis dziennika bez daty i godziny.
    pub fn ostatni_wpis(dir: &Path) -> String {
        let t = czytaj(&dir.join("dziennik.txt")).unwrap_or_default();
        let l = t.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
        l.splitn(2, "  ").nth(1).unwrap_or(l).to_string()
    }

    /// Sfera to biblioteka 32-bitowa, więc PowerShell też musi być 32-bitowy.
    fn powershell() -> PathBuf {
        let win = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        let p = Path::new(&win).join("SysWOW64").join("WindowsPowerShell").join("v1.0").join("powershell.exe");
        if p.exists() { p } else { "powershell.exe".into() }
    }

    pub fn bez_okna(c: &mut Command) -> &mut Command {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        c.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
    }

    /// Program jest wgrywany przy każdym starcie, więc aktualizuje się razem z PROTRIMĄ.
    pub fn uruchom(dir: &Path, rodzic: u32) -> std::io::Result<Child> {
        std::fs::create_dir_all(dir)?;
        let plik = dir.join("faktury.ps1");
        if std::fs::read(&plik).ok().as_deref() != Some(SKRYPT) {
            std::fs::write(&plik, SKRYPT)?;
        }
        let mut c = Command::new(powershell());
        c.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(&plik).arg("-Rodzic").arg(rodzic.to_string()).current_dir(dir);
        bez_okna(&mut c).spawn()
    }

    #[cfg(test)]
    mod testy {
        use super::*;

        fn katalog(n: &str) -> PathBuf {
            let d = std::env::temp_dir().join(format!("protrima-subiekt-{n}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            d
        }

        #[test]
        fn kod_czyta_plik_z_bom_a_pusty_to_brak() {
            let d = katalog("kod");
            assert_eq!(kod(&d), None);
            std::fs::write(d.join("ustawienia.json"), "\u{feff}{\"kod\":\"abc\"}").unwrap();
            assert_eq!(kod(&d).as_deref(), Some("abc"));
            std::fs::write(d.join("ustawienia.json"), "{\"kod\":\"\"}").unwrap();
            assert_eq!(kod(&d), None);
        }

        #[test]
        fn nowy_kod_zostawia_reszte_ustawien() {
            let d = katalog("zapis");
            std::fs::write(d.join("ustawienia.json"), "\u{feff}{\"kod\":\"stary\",\"wzorzec_pln\":\"Mój\"}").unwrap();
            zapisz_kod(&d, " nowy \n").unwrap();
            assert_eq!(kod(&d).as_deref(), Some("nowy"));
            assert_eq!(ustawienia(&d)["wzorzec_pln"], "Mój");
        }

        #[test]
        fn ostatni_wpis_bez_daty() {
            let d = katalog("dziennik");
            assert_eq!(ostatni_wpis(&d), "");
            std::fs::write(d.join("dziennik.txt"), "\u{feff}2026-12-22 08:00:00  Pierwszy\r\n2026-12-22 08:00:02  Wystawiono FS 1/12/2026  x\r\n\r\n").unwrap();
            assert_eq!(ostatni_wpis(&d), "Wystawiono FS 1/12/2026  x");
        }

        /// Prawdziwy Windows PowerShell: start bez okna, praca bez Subiekta, koniec razem z PROTRIMĄ.
        #[cfg(windows)]
        #[test]
        fn program_dziala_w_tle_i_konczy_sie_z_protrima() {
            use std::time::{Duration, Instant};
            let d = katalog("tło ż");
            std::fs::write(d.join("ustawienia.json"), "{\"kod\":\"x\",\"adres\":\"https://127.0.0.1:1\"}").unwrap();
            let mut protrima = bez_okna(Command::new("powershell.exe").args(["-NoProfile", "-Command", "Start-Sleep 120"])).spawn().unwrap();
            let mut p = uruchom(&d, protrima.id()).unwrap();
            let czekaj = |warunek: &mut dyn FnMut() -> bool| {
                let od = Instant::now();
                while od.elapsed() < Duration::from_secs(60) {
                    if warunek() { return true; }
                    std::thread::sleep(Duration::from_millis(300));
                }
                false
            };
            let wpisy = || czytaj(&d.join("dziennik.txt")).unwrap_or_default();
            let ruszyl = czekaj(&mut || wpisy().contains("Brak polaczenia z PROTRIMA"));
            let zyje = p.try_wait().unwrap().is_none();
            protrima.kill().unwrap();
            protrima.wait().unwrap();
            let koniec = czekaj(&mut || p.try_wait().unwrap().is_some());
            if !koniec { let _ = p.kill(); }
            println!("{}", wpisy());
            assert!(ruszyl && zyje, "nie działa w tle: {}", wpisy());
            assert!(koniec && wpisy().contains("PROTRIMA zamknieta"), "nie skończył: {}", wpisy());
        }
    }
}

#[cfg(feature = "protrima")]
pub use pilnowanie::start;

#[cfg(feature = "protrima")]
mod pilnowanie {
    use super::{program, SubiektTu};
    use std::path::PathBuf;
    use std::process::{Child, Command};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
    use tauri::{AppHandle, Manager};

    /// Program, który padł (np. brak Sfery), uruchamiamy ponownie, ale nie w kółko.
    const PRZERWA: Duration = Duration::from_secs(30);
    const IKONA: &str = "subiekt";

    #[derive(Default)]
    struct Proces(Mutex<(Option<Child>, Option<Instant>)>);

    fn katalog(app: &AppHandle) -> Result<PathBuf, String> {
        app.path().app_local_data_dir().map(|d| d.join("subiekt")).map_err(|e| e.to_string())
    }

    fn dziala(p: &mut Option<Child>) -> bool {
        p.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None)))
    }

    /// Sfera rejestruje w Windows obiekt „InsERT.GT”.
    fn jest_subiekt() -> bool {
        [None, Some("/reg:32")].iter().any(|widok| {
            let mut c = Command::new("reg.exe");
            c.args(["query", "HKCR\\InsERT.GT", "/ve"]).args(widok.iter());
            program::bez_okna(&mut c).status().is_ok_and(|s| s.success())
        })
    }

    pub fn stan(app: &AppHandle) -> Result<SubiektTu, String> {
        let dir = katalog(app)?;
        let tu = program::kod(&dir).is_some();
        let dziala = dziala(&mut app.state::<Proces>().0.lock().map_err(|e| e.to_string())?.0);
        Ok(SubiektTu { tu, dziala: tu && dziala, jest: tu || jest_subiekt(), opis: program::ostatni_wpis(&dir) })
    }

    pub fn polacz(app: &AppHandle, kod: &str) -> Result<(), String> {
        if kod.trim().is_empty() {
            return Err("Brak kodu połączenia".into());
        }
        program::zapisz_kod(&katalog(app)?, kod).map_err(|e| format!("Nie zapisano połączenia: {e}"))?;
        app.state::<Proces>().0.lock().map_err(|e| e.to_string())?.1 = None;
        dopilnuj(app)
    }

    fn dopilnuj(app: &AppHandle) -> Result<(), String> {
        let dir = katalog(app)?;
        let tu = program::kod(&dir).is_some();
        let mut blad = None;
        let zyje = {
            let proces = app.state::<Proces>();
            let mut p = proces.0.lock().map_err(|e| e.to_string())?;
            if tu && !dziala(&mut p.0) && p.1.map_or(true, |t| t.elapsed() >= PRZERWA) {
                p.1 = Some(Instant::now());
                match program::uruchom(&dir, std::process::id()) {
                    Ok(c) => p.0 = Some(c),
                    Err(e) => blad = Some(format!("Nie uruchomiono programu do faktur: {e}")),
                }
            }
            dziala(&mut p.0)
        };
        if let Some(ikona) = app.tray_by_id(IKONA) {
            let opis = if zyje { "faktury Subiekta działają".into() } else { blad.clone().unwrap_or_else(|| format!("faktury Subiekta nie działają. {}", program::ostatni_wpis(&dir))) };
            let _ = ikona.set_visible(tu);
            // Windows mieści w dymku 127 znaków.
            let _ = ikona.set_tooltip(Some(format!("PROTRIMA: {opis}").chars().take(120).collect::<String>()));
        }
        blad.map_or(Ok(()), Err)
    }

    fn pokaz_okno(app: &AppHandle) {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.show();
            let _ = w.unminimize();
            let _ = w.set_focus();
        }
    }

    pub fn start(app: &AppHandle) -> tauri::Result<()> {
        app.manage(Proces::default());
        let menu = Menu::with_items(app, &[&MenuItem::with_id(app, "otworz", "Otwórz PROTRIMĘ", true, None::<&str>)?])?;
        let mut ikona = TrayIconBuilder::with_id(IKONA)
            .menu(&menu)
            .show_menu_on_left_click(false)
            .on_menu_event(|app, _| pokaz_okno(app))
            .on_tray_icon_event(|t, e| {
                if matches!(e, TrayIconEvent::Click { button: MouseButton::Left, .. }) {
                    pokaz_okno(t.app_handle());
                }
            });
        if let Some(i) = app.default_window_icon() {
            ikona = ikona.icon(i.clone());
        }
        ikona.build(app)?.set_visible(false)?;
        let app = app.clone();
        std::thread::spawn(move || loop {
            if let Err(e) = dopilnuj(&app) {
                eprintln!("{e}");
            }
            std::thread::sleep(Duration::from_secs(3));
        });
        Ok(())
    }
}
