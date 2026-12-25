use tauri_plugin_updater::UpdaterExt;

// Faktury przez Subiekta GT: program w tle i ikona przy zegarze — tylko PROTRIMA.
mod subiekt;

// Moduł wagi tylko dla kiosku (i testów) — build biurowy nie kompiluje
// ścieżek dotykających portów szeregowych.
#[cfg(any(feature = "kiosk", test))]
mod scale;

// Okno druku (drukarki, opcje sterownika, druk PDF) — wszystkie aplikacje.
mod druk;

// Most dozownika wody DW-1C (masownia) — jak waga, tylko kiosk. Do czasu
// dokupienia modułu RS-485 jest wyłączony w `doser.json` i nic nie emituje.
#[cfg(any(feature = "kiosk", test))]
mod doser;

// Most do skanera — dla BIURA (odwrotnie niż waga, która jest kioskowa).
// Kompilowany zawsze: to tylko uruchomienie programu, bez ciężkich zależności
// sprzętowych, więc gating dawałby szum w kodzie bez zysku.
mod scanner;
mod skaner;
mod skaner_okno;

// Kod serwisowy kiosku (0099 na numpadzie wagi, wpisany szybko) wywołuje to
// z JS — wylogowuje operatora z Windows (wraca do ekranu logowania Windows),
// żeby technik mógł zalogować się na konto Administrator ze zwykłym
// explorer.exe. Konto operatora ma powłokę = ten kiosk (per-user Shell w
// rejestrze), więc bez tego jedyną drogą powrotu do pulpitu byłby fizyczny
// dostęp do klawiatury/BIOS-u.
#[tauri::command]
fn windows_logoff() {
    let _ = std::process::Command::new("shutdown").args(["/l"]).spawn();
}

// Tarowanie/zerowanie wagi z HMI — wysyła komendę do wagi przez RS232 (fizycznie).
// Poza kioskiem waga nie istnieje.
#[tauri::command]
fn scale_tare() {
    #[cfg(feature = "kiosk")]
    {
        scale::request_tare();
    }
}

// Zadanie dawki wody dozownikowi DW-1C z panelu masowni. Bez modułu RS-485
// urządzenie jest nieosiągalne i komenda kończy się błędem — panel przyjmuje
// wtedy litry z klawiatury.
#[tauri::command]
fn doser_dose(_liters: f64) -> Result<(), String> {
    #[cfg(feature = "kiosk")]
    {
        return doser::request_dose(_liters);
    }
    #[cfg(not(feature = "kiosk"))]
    {
        Err("Dozownik dostępny tylko w kiosku.".into())
    }
}

// Diagnostyka wagi dla menu serwisowego (0099) — pokazuje jaki port HMI
// otwiera i czy plik scale.json jest czytany. Poza kioskiem waga nie istnieje.
#[tauri::command]
fn scale_diagnose(_app: tauri::AppHandle) -> String {
    #[cfg(feature = "kiosk")]
    {
        scale::diagnose(&_app)
    }
    #[cfg(not(feature = "kiosk"))]
    {
        "Waga dostępna tylko w kiosku.".into()
    }
}

// Skan HDI wprost z MES. Serwer stoi w serwerowni i do skanera w sieci
// zakładu nie ma jak sięgnąć, a przeglądarka nie ma dostępu do skanera
// z zasady — więc skanuje aplikacja desktopowa, jedyne miejsce we właściwej
// sieci. Zwraca PDF w base64; frontend robi z tego plik i wysyła do odczytu
// tą samą drogą, co plik wskazany ręcznie.
//
// `(async)`: zwykłe polecenie biegnie w wątku okna i na czas skanu zamrażało cały program.
#[tauri::command(async)]
fn scan_document(app: tauri::AppHandle) -> Result<String, String> {
    scanner::scan(&app)
}

// Otwiera ostatni skan w domyślnej przeglądarce PDF. W oknie aplikacji
// pobranie pliku linkiem nie działa (to nie przeglądarka), więc plik
// pokazujemy systemowo — inaczej nie da się zobaczyć, co MES odczytywał.
#[tauri::command]
fn open_last_scan(app: tauri::AppHandle) -> Result<String, String> {
    scanner::open_last_scan(&app)
}

// Zapisuje dokument z MES na dysk i otwiera systemowo. Powód jak wyżej:
// w oknie aplikacji pobranie pliku linkiem nie działa.
#[tauri::command]
fn open_document(app: tauri::AppHandle, name: String, data: String) -> Result<String, String> {
    scanner::open_document(&app, &name, &data)
}

// Diagnostyka skanera: skąd wczytano config i czy widać NAPS2. Pierwsze
// uruchomienie u klienta bez tego to zgadywanka — tak samo jak było z wagą.
#[tauri::command]
fn scanner_diagnose(app: tauri::AppHandle) -> String {
    scanner::diagnose(&app)
}

// Natychmiastowe zastosowanie tego, co wskazuje manifest na serwerze —
// menu serwisowe po przywróceniu wersji (rollback) nie czeka na godzinny cykl.
#[tauri::command]
async fn apply_update_now(_app: tauri::AppHandle) -> Result<String, String> {
    #[cfg(feature = "kiosk")]
    {
        match silent_auto_update(_app).await {
            Ok(()) => Ok("Brak zmiany wersji na serwerze.".into()),
            Err(e) => Err(format!("Aktualizacja nie powiodła się: {e}")),
        }
    }
    #[cfg(not(feature = "kiosk"))]
    {
        Ok("Dostępne tylko w kiosku.".into())
    }
}


// PROTRIMA (program biura) — aktualizacja z własnego kanału
// (/api/desktop-updates/protrima/latest.json, endpoint w tauri.protrima.conf.json).
// Decyzję „kiedy" podejmuje front (src/protrima/shell/aktualizacja.ts): na ekranie
// logowania instaluje od razu, w trakcie pracy tylko sygnalizuje — kiosk restartuje się
// sam, biuro mogłoby stracić niezapisane zamówienie. Komparator „INNA wersja" (nie tylko
// nowsza), jak w kiosku: przywrócenie starszej wersji na serwerze dociera do biura.
// Poza buildem `protrima` polecenia nic nie robią (stary MES ma własny updater z dialogiem).
#[tauri::command]
async fn protrima_aktualizacja(_app: tauri::AppHandle) -> Result<Option<String>, String> {
    #[cfg(feature = "protrima")]
    {
        let updater = _app
            .updater_builder()
            .version_comparator(|current, update| update.version.to_string() != current.to_string())
            .build()
            .map_err(|e| e.to_string())?;
        let update = updater.check().await.map_err(|e| e.to_string())?;
        Ok(update.map(|u| u.version.clone()))
    }
    #[cfg(not(feature = "protrima"))]
    {
        Ok(None)
    }
}

#[tauri::command]
async fn protrima_zainstaluj(_app: tauri::AppHandle) -> Result<String, String> {
    #[cfg(feature = "protrima")]
    {
        let updater = _app
            .updater_builder()
            .version_comparator(|current, update| update.version.to_string() != current.to_string())
            .build()
            .map_err(|e| e.to_string())?;
        match updater.check().await.map_err(|e| e.to_string())? {
            Some(update) => {
                update
                    .download_and_install(|_, _| {}, || {})
                    .await
                    .map_err(|e| format!("Aktualizacja nie powiodła się: {e}"))?;
                _app.restart();
            }
            None => Ok("Brak nowej wersji.".into()),
        }
    }
    #[cfg(not(feature = "protrima"))]
    {
        Ok("Dostępne tylko w PROTRIMA.".into())
    }
}

// Druk strony w oknie desktopowym.
//
// `window.print()` z JavaScriptu w WebView2 nie robi NIC — operator musial
// wciskac Ctrl+P recznie, a strony wydruku (plan operatora, wyplaty, karty)
// otwieraly sie i nie dalo sie ich wydrukowac. Natywne okno druku otwiera
// dopiero webview po stronie Rusta.
#[tauri::command]
fn print_page(window: tauri::WebviewWindow) -> Result<String, String> {
    window.print().map_err(|e| e.to_string())?;
    Ok("ok".into())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![windows_logoff, scale_diagnose, scale_tare,
                                doser_dose,
                                apply_update_now, protrima_aktualizacja, protrima_zainstaluj,
                                scan_document, scanner_diagnose,
                                skaner_okno::skaner_ustawienia, skaner_okno::skaner_zapisz, skaner_okno::skaner_szukaj,
                                skaner_okno::skaner_skanuj, skaner_okno::skaner_przerwij, skaner_okno::skaner_dziennik,
                                open_last_scan, open_document, print_page,
                                druk::druk_drukarki, druk::druk_mozliwosci, druk::druk_ustaw_opcje,
                                druk::druk_ustawienia_czytaj, druk::druk_ustawienia_zapisz,
                                druk::druk_ustawienia_sterownika, druk::druk_strona_pdf, druk::druk_pdf, druk::druk_komputer,
                                druk::druk_zapisz_pdf, druk::druk_pokaz_plik,
                                subiekt::subiekt_stan, subiekt::subiekt_polacz])
        .on_window_event(|_window, _event| {
            // Kiosk: operator nie może zamknąć okna (Alt+F4 / żądania zamknięcia ignorowane).
            #[cfg(feature = "kiosk")]
            if let tauri::WindowEvent::CloseRequested { api, .. } = _event {
                api.prevent_close();
            }
        })
        .setup(|_app| {
            // Kłopot z ikoną przy zegarze nie może zablokować startu programu biura.
            #[cfg(feature = "protrima")]
            if let Err(e) = subiekt::start(_app.handle()) {
                eprintln!("Subiekt: {e}");
            }
            #[cfg(feature = "kiosk")]
            {
                // Most wagowy RS232 (HMI rozbiór v10): wątek czyta wagę
                // najazdową i emituje `scale://weight`. Tylko kiosk — appka
                // biurowa nie ma prawa dotykać portów szeregowych.
                scale::spawn_reader(_app.handle().clone());

                // Most dozownika wody (masownia). Wątek kończy się od razu,
                // dopóki `doser.json` nie zostanie włączony — czyli do czasu
                // dokupienia modułu RS-485 do DW-1C.
                doser::spawn_reader(_app.handle().clone());

                // Kiosk: cichy auto-update w tle, BEZ dialogu — nikt nie ma dostępu
                // do Windowsa żeby kliknąć "zainstaluj". Sprawdzenie od razu przy
                // starcie, potem co godzinę; jeśli jest nowsza wersja, pobiera,
                // instaluje i restartuje aplikację samodzielnie. Endpoint jest
                // per-build (config kiosku wskazuje własny manifest, np.
                // .../rozbior-v10/latest.json) — nigdy nie ściągnie pełnej appki.
                let handle = _app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    loop {
                        if let Err(e) = silent_auto_update(handle.clone()).await {
                            eprintln!("Kiosk silent update check failed: {e}");
                        }
                        tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
                    }
                });
            }
            #[cfg(not(any(feature = "kiosk", feature = "proba", feature = "protrima")))]
            {
                let handle = _app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = check_for_updates(handle.clone()).await {
                        eprintln!("Update check failed: {e}");
                        let _ = tauri_plugin_dialog::DialogExt::dialog(&handle)
                            .message(format!(
                                "Aktualizacja nie powiodła się:\n\n{e}\n\nMożesz pobrać najnowszą wersję ręcznie:\nhttp://91.98.105.107:8080/api/desktop-updates/latest-installer"
                            ))
                            .title("Błąd aktualizacji")
                            .blocking_show();
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(feature = "kiosk")]
async fn silent_auto_update(app: tauri::AppHandle) -> tauri_plugin_updater::Result<()> {
    // Komparator „INNA wersja = instaluj" (nie tylko nowsza): serwerowy
    // rollback (menu serwisowe → przywróć poprzednią wersję) podmienia
    // manifest na starszą wersję i flota kiosków ma ją zainstalować.
    let updater = app
        .updater_builder()
        .version_comparator(|current, update| update.version.to_string() != current.to_string())
        .build()?;
    if let Some(update) = updater.check().await? {
        update.download_and_install(|_, _| {}, || {}).await?;
        app.restart();
    }
    Ok(())
}

#[cfg(not(any(feature = "kiosk", feature = "proba", feature = "protrima")))]
async fn check_for_updates(app: tauri::AppHandle) -> tauri_plugin_updater::Result<()> {
    if let Some(update) = app.updater()?.check().await? {
        let version = update.version.clone();
        let body = update.body.clone().unwrap_or_default();

        let yes = tauri_plugin_dialog::DialogExt::dialog(&app)
            .message(format!(
                "Dostępna nowa wersja: {version}\n\n{body}\n\nCzy zainstalować teraz?"
            ))
            .title("Aktualizacja Kebab MES")
            .blocking_show();

        if yes {
            update.download_and_install(|_, _| {}, || {}).await?;
            app.restart();
        }
    }
    Ok(())
}
