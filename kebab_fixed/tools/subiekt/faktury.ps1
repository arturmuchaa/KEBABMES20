# PROTRIMA - faktury w Subiekcie GT.
# Odbiera zlecenia z PROTRIMY, wystawia fakture sprzedazy przez Sfere i odsyla numer, kwote i PDF.
# NIGDY nie wysyla faktur do KSeF i nie rusza stanow magazynowych w Subiekcie.
# Uruchomienie:  faktury.ps1            - praca z PROTRIMA
#                faktury.ps1 -Proba     - jedna faktura probna, bez PROTRIMY (uzyj firmy TESTOWEJ)
param([switch]$Proba, [int]$MaksObiegow = 0)
$ErrorActionPreference = 'Stop'
$kultura = [Globalization.CultureInfo]::InvariantCulture
$folder = $PSScriptRoot
$plikUstawien = Join-Path $folder 'ustawienia.json'
$folderWynikow = Join-Path $folder 'wyslane'
$dziennik = Join-Path $folder 'dziennik.txt'

function Zapisz-Dziennik([string]$t) {
    $l = '{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $t
    Write-Host $l
    Add-Content -Path $dziennik -Value $l -Encoding UTF8
}

function Wczytaj-Ustawienia {
    $u = @{ adres = 'https://91.98.105.107:8443'; certyfikat = '4C0778463D6F6F7B72752B9EE20EAF51012E223AEF7CC3901455FAB0A521210A'; kod = ''; vat_wdt_id = 7; platnosc_id = 1 }
    if (Test-Path $plikUstawien) {
        $j = Get-Content $plikUstawien -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($k in @($u.Keys)) { if ($null -ne $j.$k) { $u[$k] = $j.$k } }
    }
    return $u
}

# Serwer ma wlasny certyfikat: ufamy dokladnie temu jednemu, zadnemu innemu obcemu.
function Zaufaj-Certyfikatowi([string]$odcisk) {
    if (-not $odcisk) { return }
    if (-not ('ProtrimaCert' -as [type])) {
        Add-Type -TypeDefinition @"
using System; using System.Net.Security; using System.Security.Cryptography; using System.Security.Cryptography.X509Certificates;
public static class ProtrimaCert {
    public static string Odcisk = "";
    public static bool Sprawdz(object s, X509Certificate c, X509Chain l, SslPolicyErrors e) {
        if (c == null) return false;
        using (SHA256 h = SHA256.Create()) { return BitConverter.ToString(h.ComputeHash(c.GetRawCertData())).Replace("-", "") == Odcisk; }
    }
    public static RemoteCertificateValidationCallback Funkcja() { return new RemoteCertificateValidationCallback(Sprawdz); }
}
"@
    }
    [ProtrimaCert]::Odcisk = $odcisk.ToUpperInvariant() -replace '[^0-9A-F]', ''
    [Net.ServicePointManager]::ServerCertificateValidationCallback = [ProtrimaCert]::Funkcja()
}

function Czysty-Nip([string]$n) { return ($n.ToUpperInvariant() -replace '[^A-Z0-9]', '') }

# Klient tylko po NIP i tylko przy pelnej zgodnosci - nigdy po podobnej nazwie.
function Znajdz-Klienta($sub, $klient) {
    $nip = Czysty-Nip $klient.nip
    if (-not $nip) { throw 'Klient nie ma NIP w kartotece PROTRIMY' }
    $bez = $nip -replace '^[A-Z]{2}', ''
    $z = if ($nip -match '^[A-Z]{2}') { $nip } else { "$($klient.kraj)$nip" }
    foreach ($proba in @($klient.nip, $nip, $z, $bez, ($z.Substring(0, 2) + ' ' + $z.Substring(2))) | Select-Object -Unique) {
        if ($sub.Kontrahenci.Istnieje($proba)) {
            $k = $sub.Kontrahenci.Wczytaj($proba)
            try {
                $n = Czysty-Nip ([string]$k.NIP)
                if ($n -eq $nip -or $n -eq $bez -or $n -eq $z) { return $k.Identyfikator }
            } finally { try { $k.Zamknij() } catch { } }
        }
    }
    throw "W Subiekcie nie ma klienta o NIP $($klient.nip) ($($klient.nazwa))"
}

# Porownanie nazw bez wzgledu na wielkosc liter i spacje.
function Sama-Tresc([object]$t) { return (([string]$t).ToUpperInvariant() -replace '\s', '') }

function Kwota([object]$v) { return [Math]::Round([decimal]$v, 2, [MidpointRounding]::AwayFromZero) }

# Zwraca wynik. $stan.zapis = $true od chwili, gdy faktura MOGLA juz powstac.
function Wystaw-Fakture($sub, $u, $z, $stan) {
    $idKlienta = Znajdz-Klienta $sub $z.klient
    foreach ($p in $z.pozycje) {
        if (-not $sub.Towary.Istnieje($p.symbol)) { throw "W Subiekcie nie ma towaru o symbolu '$($p.symbol)' (nazwa: $($p.nazwa)). Zaloz go kopia obecnego towaru i sprobuj ponownie" }
    }
    $d = $sub.SuDokumentyManager.DodajFS()
    try {
        $d.KontrahentId = $idKlienta
        $d.LiczonyOdCenNetto = $true
        if ($z.wdt) { $d.TransakcjaRodzajOperacjiVat = 2 }
        if ($z.waluta -ne 'PLN') {
            $d.WalutaSymbol = $z.waluta
            $d.WalutaTabelaBanku = 1
            $d.WalutaTypKursu = 1
            $d.PobierzKursWaluty()
            if ([decimal]$d.WalutaKurs -le 1) { throw 'Subiekt nie ma kursu waluty na ten dzien - pobierz kursy NBP i sprobuj ponownie' }
        }
        # Ta sama nazwa na fakturze i ta sama cena = jedna pozycja z suma kilogramow.
        $grupy = [ordered]@{}
        foreach ($p in $z.pozycje) {
            $c = "$($p.symbol)|" + ([decimal]$p.cena).ToString('0.0000', $kultura)
            if (-not $grupy.Contains($c)) { $grupy[$c] = [decimal]0 }
            $grupy[$c] += [decimal]$p.kg
        }
        foreach ($c in $grupy.Keys) {
            $symbol, $cena = $c -split '\|'
            $poz = $d.Pozycje.Dodaj($symbol)
            $nazwa = [string](@($z.pozycje | Where-Object { $_.symbol -eq $symbol })[0].nazwa)
            if ($nazwa -and (Sama-Tresc $poz.TowarNazwa) -ne (Sama-Tresc $nazwa)) { throw "Towar '$symbol' nazywa sie w Subiekcie '$($poz.TowarNazwa)', a na fakturze ma byc '$nazwa' - popraw nazwe towaru w Subiekcie" }
            if ([string]$poz.Jm -notmatch '^kg\.?$') { throw "Towar '$symbol' ma w Subiekcie jednostke '$($poz.Jm)' zamiast kg - popraw towar w Subiekcie" }
            $poz.IloscJm = [double]$grupy[$c]
            $poz.CenaNettoPrzedRabatem = [double][decimal]::Parse($cena, $kultura)
            if ($z.wdt) { $poz.VatId = [int]$u.vat_wdt_id }
        }
        $d.SkutekMagazynowy = $false
        $d.Przelicz()
        $netto = Kwota $d.WartoscNetto; $brutto = Kwota $d.WartoscBrutto
        # Kontrola przed zapisem: inna kwota, waluta albo VAT = faktura nie powstaje.
        if ([Math]::Abs($netto - (Kwota $z.netto)) -gt 0.05) { throw "Subiekt policzyl $netto netto, a w PROTRIMIE jest $($z.netto) - faktura nie zostala wystawiona" }
        if ([string]$d.WalutaSymbol -ne $z.waluta) { throw "Subiekt ustawil inna walute: $($d.WalutaSymbol)" }
        if ($z.wdt -and $netto -ne $brutto) { throw 'Faktura WDT ma VAT inny niz 0 % - faktura nie zostala wystawiona' }
        if (-not $z.wdt -and $brutto -le $netto) { throw 'Faktura z VAT nie ma naliczonego VAT - faktura nie zostala wystawiona' }
        if ([bool]$d.SkutekMagazynowy) { throw 'Subiekt chce ruszyc stan magazynu - faktura nie zostala wystawiona' }
        $termin = (Get-Date).Date.AddDays([int]$z.termin_dni)
        $d.PlatnoscGotowkaKwota = 0
        $d.PlatnoscKredytId = [int]$u.platnosc_id
        $d.PlatnoscKredytTermin = $termin
        $d.PlatnoscKredytKwota = [double]$brutto
        $stan.zapis = $true
        $d.Zapisz()
        $wynik = @{ numer = [string]$d.NumerPelny; netto = $netto.ToString($kultura); brutto = $brutto.ToString($kultura)
                    termin = $termin.ToString('yyyy-MM-dd'); pdf = $null; uwaga = '' }
        if (-not $wynik.numer) { throw 'Subiekt zapisal fakture, ale nie podal numeru' }
        # Magazyn w Subiekcie nietkniety: gdyby zapis jednak wywolal skutek, wycofujemy go.
        try {
            if ([bool]$d.SkutekMagazynowy) {
                $sub.SuDokumentyManager.SkutekMagazynowyCofnij($d.Identyfikator)
                Zapisz-Dziennik "Wycofano skutek magazynowy: $($wynik.numer)"
            }
        } catch { $wynik.uwaga = 'Wycofaj w Subiekcie skutek magazynowy tej faktury - programowi sie nie udalo. ' }
        $plik = Join-Path ([IO.Path]::GetTempPath()) ("protrima-{0}.pdf" -f [Guid]::NewGuid().ToString('N'))
        try {
            $d.DrukujDoPliku($plik, 0)
            $wynik.pdf = [Convert]::ToBase64String([IO.File]::ReadAllBytes($plik))
        } catch { $wynik.uwaga += 'Faktura jest w Subiekcie, ale nie udalo sie zrobic PDF: ' + $_.Exception.Message }
        finally { if (Test-Path $plik) { Remove-Item $plik -Force } }
        return $wynik
    } finally { try { $d.Zamknij() } catch { } }
}

function Wyslij($u, [string]$sciezka, $dane) {
    $b = [Text.Encoding]::UTF8.GetBytes(($dane | ConvertTo-Json -Depth 5 -Compress))
    return Invoke-RestMethod -Method Post -Uri ($u.adres.TrimEnd('/') + '/api/subiekt-agent/' + $sciezka) -Body $b `
        -ContentType 'application/json; charset=utf-8' -Headers @{ 'X-Subiekt-Token' = $u.kod } -TimeoutSec 30
}

# Wynik najpierw na dysk, potem do PROTRIMY: zerwany internet nie gubi numeru faktury.
function Wyslij-Zalegle($u) {
    foreach ($f in @(Get-ChildItem $folderWynikow -Filter '*.json' -ErrorAction SilentlyContinue)) {
        $j = Get-Content $f.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
        try { [void](Wyslij $u $j.sciezka $j.dane); Remove-Item $f.FullName -Force }
        catch {
            $kod = 0; try { $kod = [int]$_.Exception.Response.StatusCode } catch { }
            if ($kod -eq 409 -or $kod -eq 404 -or $kod -eq 400) {
                Zapisz-Dziennik "PROTRIMA nie przyjela odpowiedzi ($kod): $($j.opis). Sprawdz te fakture recznie."
                Move-Item $f.FullName ($f.FullName + '.odrzucone') -Force
            } else { throw }
        }
    }
}
function Odloz-Wynik([string]$id, [string]$rodzaj, $dane, [string]$opis) {
    New-Item -ItemType Directory -Force -Path $folderWynikow | Out-Null
    @{ sciezka = "$id/$rodzaj"; dane = $dane; opis = $opis } | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $folderWynikow "$id.json") -Encoding UTF8
}

function Uruchom-Subiekta {
    Write-Host 'Uruchamiam Subiekta. Jesli pokaze sie okno logowania, zaloguj sie jak zwykle.'
    $gt = New-Object -ComObject 'InsERT.GT'
    $gt.Produkt = 1
    $sub = $gt.Uruchom(0, 0)
    $baza = ''; try { $baza = [string]$gt.Baza } catch { }
    return @{ sub = $sub; podmiot = $baza }
}

function Praca {
    $u = Wczytaj-Ustawienia
    if ($Proba) {
        Write-Host '--- FAKTURA PROBNA --- Uzyj firmy TESTOWEJ w Subiekcie, nie prawdziwej.' -ForegroundColor Yellow
        $s = Uruchom-Subiekta
        if ($s.podmiot) { Write-Host "Baza Subiekta: $($s.podmiot)" -ForegroundColor Yellow }
        else { Write-Host 'Nie umiem odczytac nazwy firmy. Sprawdz ja w oknie Subiekta, zanim potwierdzisz.' -ForegroundColor Yellow }
        if ((Read-Host 'Czy to na pewno firma TESTOWA? Wpisz TAK') -cne 'TAK') { Write-Host 'Przerwane, nic nie wystawiono.'; return }
        $nip = Read-Host 'NIP klienta z tej firmy testowej (zagraniczny z literami kraju)'
        $t = (Read-Host 'Symbol towaru z firmy testowej (sam Enter = KEBAB KURCZAK)').Trim()
        if (-not $t) { $t = 'KEBAB KURCZAK' }
        $wdt = (Read-Host 'WDT w euro? (T/N)') -match '^[tT]'
        $z = @{ klient = @{ nazwa = 'proba'; nip = $nip; kraj = 'PL' }; wdt = $wdt; waluta = $(if ($wdt) { 'EUR' } else { 'PLN' }); termin_dni = 7; netto = 660
                pozycje = @(@{ symbol = $t; nazwa = ''; kg = 100; cena = 3.2 }, @{ symbol = $t; nazwa = ''; kg = 100; cena = 3.4 }) }
        $stan = @{ zapis = $false }
        $w = Wystaw-Fakture $s.sub $u $z $stan
        Zapisz-Dziennik "PROBA: wystawiono $($w.numer), netto $($w.netto), brutto $($w.brutto) $($z.waluta) $($w.uwaga)"
        if ($w.pdf) {
            $p = Join-Path ([Environment]::GetFolderPath('Desktop')) 'faktura-probna.pdf'
            [IO.File]::WriteAllBytes($p, [Convert]::FromBase64String($w.pdf)); Write-Host "PDF na pulpicie: $p"
        }
        return
    }
    if ($u.adres -notmatch '^https://') { throw 'Adres PROTRIMY musi zaczynac sie od https://' }
    if (-not $u.kod) {
        $u.kod = (Read-Host 'Kod polaczenia (PROTRIMA: Papiery kursu, przycisk Polacz Subiekta)').Trim()
        if (-not $u.kod) { throw 'Nie podano kodu polaczenia' }
        $u | ConvertTo-Json | Set-Content $plikUstawien -Encoding UTF8
    }
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Zaufaj-Certyfikatowi $u.certyfikat
    $s = Uruchom-Subiekta
    Zapisz-Dziennik "Polaczono z Subiektem ($($s.podmiot)). Zostaw to okno otwarte."
    $cisza = $false; $obieg = 0
    while ($true) {
        try {
            Wyslij-Zalegle $u
            $z = (Wyslij $u 'pobierz' @{ podmiot = $s.podmiot }).zlecenie
            if ($cisza) { Zapisz-Dziennik 'Polaczenie z PROTRIMA wrocilo.'; $cisza = $false }
            if ($z) {
                Zapisz-Dziennik "Zlecenie: $($z.klient.nazwa), $($z.netto) $($z.waluta)"
                $stan = @{ zapis = $false }
                try {
                    $w = Wystaw-Fakture $s.sub $u $z $stan
                    Odloz-Wynik $z.id 'wynik' $w "$($w.numer) $($z.klient.nazwa)"
                    Zapisz-Dziennik "Wystawiono $($w.numer) $($w.uwaga)"
                } catch {
                    Odloz-Wynik $z.id 'blad' @{ komunikat = $_.Exception.Message; mogla_powstac = [bool]$stan.zapis } $z.klient.nazwa
                    Zapisz-Dziennik "BLAD: $($_.Exception.Message)"
                }
                Wyslij-Zalegle $u
            }
        } catch {
            $kod = 0; try { $kod = [int]$_.Exception.Response.StatusCode } catch { }
            if ($kod -eq 401) { $u.kod = ''; $u | ConvertTo-Json | Set-Content $plikUstawien -Encoding UTF8; throw 'PROTRIMA nie przyjela kodu polaczenia. Uruchom program jeszcze raz i wpisz nowy kod.' }
            if (-not $cisza) { Zapisz-Dziennik "Brak polaczenia z PROTRIMA: $($_.Exception.Message)"; $cisza = $true }
        }
        $obieg++
        if ($MaksObiegow -gt 0 -and $obieg -ge $MaksObiegow) { return }
        Start-Sleep -Seconds 4
    }
}

try { Praca } catch { Zapisz-Dziennik "BLAD: $($_.Exception.Message)" }
