# PROTRIMA - faktury w Subiekcie GT.
# Odbiera zlecenia z PROTRIMY, wystawia fakture sprzedazy przez Sfere i odsyla numer, kwote i PDF.
# NIGDY nie wysyla faktur do KSeF i nie rusza stanow magazynowych w Subiekcie.
# Uruchomienie:  faktury.ps1            - praca z PROTRIMA
#                faktury.ps1 -Rodzic - w tle, uruchamia PROTRIMA (numer jej procesu); konczy sie razem z nia
#                faktury.ps1 -Pdf       - PDF faktury, ktora juz jest w Subiekcie (niczego nie zmienia)
#                faktury.ps1 -Reczna    - jedna faktura wpisana recznie, bez PROTRIMY; zapis dopiero po wpisaniu TAK
param([switch]$Reczna, [switch]$Pdf, [int]$MaksObiegow = 0, [int]$Rodzic = 0)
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
    $u = @{ adres = 'https://91.98.105.107:8443'; certyfikat = '4C0778463D6F6F7B72752B9EE20EAF51012E223AEF7CC3901455FAB0A521210A'; kod = ''; vat_wdt_id = 7; platnosc_id = 1; wzorzec_eur = 'FS standard EURO (1)'; wzorzec_pln = 'FS standard PL' }
    if (Test-Path $plikUstawien) {
        $j = Get-Content $plikUstawien -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($k in @($u.Keys)) { if ($null -ne $j.$k) { $u[$k] = $j.$k } }
    }
    return $u
}

# Serwer ma wlasny certyfikat: ufamy dokladnie temu jednemu, zadnemu innemu obcemu.
function Zaufaj-Certyfikatowi([string]$odcisk, [string]$adres) {
    if (-not $odcisk) { return }
    if (-not ('ProtrimaCert' -as [type])) {
        Add-Type -TypeDefinition @"
using System; using System.Net; using System.Net.Security; using System.Security.Cryptography; using System.Security.Cryptography.X509Certificates;
public static class ProtrimaCert {
    public static string Odcisk = "", Serwer = "";
    public static bool Sprawdz(object s, X509Certificate c, X509Chain l, SslPolicyErrors e) {
        if (c == null) return false;
        HttpWebRequest r = s as HttpWebRequest;
        if (r != null && r.RequestUri.Host != Serwer) return e == SslPolicyErrors.None;
        using (SHA256 h = SHA256.Create()) { return BitConverter.ToString(h.ComputeHash(c.GetRawCertData())).Replace("-", "") == Odcisk; }
    }
    public static RemoteCertificateValidationCallback Funkcja() { return new RemoteCertificateValidationCallback(Sprawdz); }
}
"@
    }
    [ProtrimaCert]::Serwer = ([uri]$adres).Host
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
                if ($n -eq $nip -or $n -eq $bez -or $n -eq $z) { $script:nazwaKlienta = [string]$k.Nazwa; return $k.Identyfikator }
            } finally { try { $k.Zamknij() } catch { } }
        }
    }
    throw "W Subiekcie nie ma klienta o NIP $($klient.nip) ($($klient.nazwa))"
}

# Porownanie nazw bez wzgledu na wielkosc liter i spacje.
function Sama-Tresc([object]$t) { return (([string]$t).ToUpperInvariant() -replace '\s', '') }

# Sredni kurs NBP (tabela A) z ostatniego dnia roboczego PRZED dzisiejszym - swieta i weekendy NBP pomija sam.
function Kurs-Nbp([string]$waluta) {
    $od = (Get-Date).AddDays(-14).ToString('yyyy-MM-dd'); $do = (Get-Date).AddDays(-1).ToString('yyyy-MM-dd')
    try {
        $o = Invoke-RestMethod -Method Get -Uri "https://api.nbp.pl/api/exchangerates/rates/a/$waluta/$od/$do/?format=json" -TimeoutSec 20
        $r = @($o.rates)[-1]
        $w = @{ kurs = [decimal]$r.mid; data = [datetime]::ParseExact([string]$r.effectiveDate, 'yyyy-MM-dd', $kultura) }
    } catch { throw "Nie udalo sie pobrac kursu NBP (sprawdz internet): $($_.Exception.Message)" }
    if ($w.kurs -le 1) { throw 'NBP podal dziwny kurs - faktura nie zostala wystawiona' }
    return $w
}

# PowerShell rozwija PUSTA kolekcje COM do niczego ($null), a nowa faktura ma pusta liste pozycji.
# Dlatego kolekcje bierzemy z pominieciem PowerShella; przecinek chroni ja przy zwracaniu z funkcji.
function Com-Pobierz($o, [string]$nazwa) {
    $w = $o.GetType().InvokeMember($nazwa, [Reflection.BindingFlags]::GetProperty, $null, $o, $null)
    return , $w
}
function Com-Wywolaj($o, [string]$nazwa, [object[]]$argumenty) {
    try { $w = $o.GetType().InvokeMember($nazwa, [Reflection.BindingFlags]::InvokeMethod, $null, $o, $argumenty) }
    catch { if ($_.Exception.InnerException) { throw $_.Exception.InnerException.Message } else { throw } }
    return , $w
}

# Opis bledu z miejscem w programie - bez tego nie wiadomo, co poprawic.
function Opis-Bledu($e, $stan) {
    $m = [string]$e.Exception.Message
    if ($stan.krok) { $m += " [krok: $($stan.krok), linia $($e.InvocationInfo.ScriptLineNumber)]" }
    return $m
}

function Kwota([object]$v) { return [Math]::Round([decimal]$v, 2, [MidpointRounding]::AwayFromZero) }

# SELECT na bazie Subiekta przez jego wlasne polaczenie. Tylko odczyt.
# Trzy sposoby, bo na roznych komputerach rozny z nich dziala; bledy wszystkich ida do komunikatu.
function Zapytaj($sub, [string]$sql) {
    if ($sql -notmatch '^SELECT ') { throw 'dozwolony jest tylko odczyt' }
    $bledy = @()
    foreach ($sposob in 1, 2, 3) {
        try {
            $pol = Com-Pobierz (Com-Pobierz $sub 'Baza') 'Polaczenie'
            if ($sposob -eq 1) { $rs = $pol.Execute($sql) }
            elseif ($sposob -eq 2) { $rs = Com-Wywolaj $pol 'Execute' @($sql) }
            else { $rs = New-Object -ComObject 'ADODB.Recordset'; $rs.Open($sql, $pol, 0, 1, 1) }
            $wiersze = @()
            while (-not $rs.EOF) {
                $w = @(); $n = @(); foreach ($f in $rs.Fields) { $w += [string]$f.Value; $n += [string]$f.Name }
                $wiersze += , $w; $script:kolumny = $n; $rs.MoveNext()
            }
            try { $rs.Close() } catch { }
            return , $wiersze
        } catch { $bledy += "sposob ${sposob}: $($_.Exception.Message)" }
    }
    throw "odczyt bazy: $($bledy -join '; ')"
}

# Wzorce wydruku (numer, nazwa), ktorych nazwa pasuje do maski LIKE. Tabele znajdujemy w samej bazie.
function Wzorce($sub, [string]$maska) {
    $m = $maska -replace "'", "''"
    $kolumny = Zapytaj $sub "SELECT n.TABLE_NAME, n.COLUMN_NAME, (SELECT TOP 1 i.COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS i WHERE i.TABLE_NAME = n.TABLE_NAME AND i.COLUMN_NAME LIKE '%[_]Id' ORDER BY i.ORDINAL_POSITION) FROM INFORMATION_SCHEMA.COLUMNS n WHERE n.TABLE_NAME LIKE 'wy[_]Wzor%' AND n.COLUMN_NAME LIKE '%Nazwa%' AND n.DATA_TYPE IN ('varchar','nvarchar','char','nchar')"
    $w = @()
    foreach ($k in $kolumny) {
        if (-not $k[2]) { continue }
        foreach ($r in (Zapytaj $sub "SELECT [$($k[2])], [$($k[1])] FROM [$($k[0])] WHERE LTRIM(RTRIM([$($k[1])])) LIKE '$m'")) { $w += , @([int]$r[0], $r[1].Trim(), $k[0]) }
    }
    return , $w
}

# Rozmiar pierwszej strony PDF w punktach (krotszy bok, dluzszy bok); $null = nie da sie odczytac.
function Rozmiar-Strony([byte[]]$bajty) {
    $t = [Text.Encoding]::GetEncoding(28591).GetString($bajty)
    $pole = '\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]'
    $m = [regex]::Match($t, "/MediaBox\s*$pole")
    if (-not $m.Success) {
        $r = [regex]::Match($t, '/MediaBox\s+(\d+)\s+(\d+)\s+R')
        if (-not $r.Success) { return $null }
        $m = [regex]::Match($t, "(?<!\d)$($r.Groups[1].Value)\s+$($r.Groups[2].Value)\s+obj\s*$pole")
        if (-not $m.Success) { return $null }
    }
    $l = @(1..4 | ForEach-Object { [double]::Parse($m.Groups[$_].Value, $kultura) })
    return @([Math]::Abs($l[2] - $l[0]), [Math]::Abs($l[3] - $l[1])) | Sort-Object
}
function Strona-Dokumentu([byte[]]$bajty) {
    $r = Rozmiar-Strony $bajty
    return ($null -eq $r) -or ($r[0] -ge 560 -and $r[1] -ge 780)
}

function Ustaw-Drukarke([string]$nazwa) { (New-Object -ComObject 'WScript.Network').SetDefaultPrinter($nazwa) }

# Drukarki do sprobowania, gdy domyslna jest drukarka etykiet: ta z ustawien, potem te, na ktorych biuro
# drukuje dokumenty w PROTRIMIE, na koncu "Microsoft Print to PDF" (jest w kazdym Windows).
function Drukarki-Dokumentow($u, $drukarki) {
    $n = @($u.drukarka)
    try {
        $j = Get-Content (Join-Path $env:APPDATA 'KebabMES/druk.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($r in 'faktura', 'wz', 'cmr', 'hdi', 'wm') { $n += $j.dokumenty.$r.drukarka }
    } catch { }
    $n += 'Microsoft Print to PDF'
    $sa = @($drukarki | ForEach-Object { $_.Name })
    return @($n | Where-Object { $_ -and $sa -contains $_ } | Select-Object -Unique)
}

# Subiekt uklada strone wedlug drukarki domyslnej Windows. Gdy jest nia drukarka etykiet, faktura wychodzi
# pocieta na etykiety: robimy ja wtedy jeszcze raz na drukarce A4 i od razu przywracamy domyslna.
function Pdf-Faktury($sub, $u, $d, [string]$waluta) {
    $b = Pdf-Raz $sub $u $d $waluta
    if (Strona-Dokumentu $b) { return , $b }
    $drukarki = @(Get-CimInstance -ClassName Win32_Printer)
    $domyslna = [string]@($drukarki | Where-Object { $_.Default } | ForEach-Object { $_.Name })[0]
    Zapisz-Dziennik "PDF wyszedl w rozmiarze etykiety (drukarka domyslna: $domyslna). Robie go jeszcze raz."
    foreach ($nazwa in (Drukarki-Dokumentow $u $drukarki)) {
        if ($nazwa -eq $domyslna) { continue }
        try {
            Ustaw-Drukarke $nazwa
            $b = Pdf-Raz $sub $u $d $waluta
            if (Strona-Dokumentu $b) { Zapisz-Dziennik "PDF zrobiony na drukarce: $nazwa"; return , $b }
            Zapisz-Dziennik "Drukarka $nazwa tez dala zly rozmiar strony"
        } catch { Zapisz-Dziennik "Drukarka ${nazwa}: $($_.Exception.Message)" }
        finally { if ($domyslna) { try { Ustaw-Drukarke $domyslna } catch { Zapisz-Dziennik "Nie przywrocono drukarki domyslnej $domyslna" } } }
    }
    throw "Subiekt uklada strone na drukarce etykiet ($domyslna). Ustaw w Windows drukarke A4 jako domyslna"
}

function Pdf-Raz($sub, $u, $d, [string]$waluta) {
    $nazwa = [string]$(if ($waluta -eq 'EUR') { $u.wzorzec_eur } else { $u.wzorzec_pln })
    $plik = Join-Path ([IO.Path]::GetTempPath()) ("protrima-{0}.pdf" -f [Guid]::NewGuid().ToString('N'))
    try {
        if ($nazwa) {
            $w = Wzorce $sub ($nazwa -replace '([\[%_])', '[$1]')
            if ($w.Count -ne 1) { throw "wzorzec wydruku '$nazwa' znaleziony $($w.Count) razy" }
            try { $d.DrukujDoPlikuWgWzorca($w[0][0], $plik, 0) } catch { throw "wydruk wedlug wzorca nr $($w[0][0]) z $($w[0][2]): $($_.Exception.Message)" }
            if ($Reczna -or $Pdf) { Write-Host "Wzorzec: $($w[0][1])  (nr $($w[0][0]))" }
        } else { $d.DrukujDoPliku($plik, 0) }
        return , [IO.File]::ReadAllBytes($plik)
    } finally { if (Test-Path $plik) { Remove-Item $plik -Force } }
}

function Zapisz-Pdf([string]$numer, [byte[]]$bajty) {
    $p = Join-Path $folder ('Faktura ' + ($numer -replace '[\\/:*?"<>|\s]+', '-') + '.pdf')
    [IO.File]::WriteAllBytes($p, $bajty); Write-Host "PDF: $p"
}

# Gdy PDF wyszedl na zlym wzorcu: opis wzorca z bazy do pliku i po jednym probnym PDF na kazdy mozliwy numer.
function Proby-Wzorca($sub, $u, $d) {
    $nazwa = [string]$(if ([string]$d.WalutaSymbol -eq 'EUR') { $u.wzorzec_eur } else { $u.wzorzec_pln })
    $m = ($nazwa -replace '([\[%_])', '[$1]') -replace "'", "''"
    $opis = @("Szukany wzorzec: $nazwa"); $numery = [ordered]@{}
    try { $tabele = Zapytaj $sub "SELECT n.TABLE_NAME, n.COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS n WHERE n.TABLE_NAME LIKE 'wy[_]%' AND n.DATA_TYPE IN ('varchar','nvarchar','char','nchar')" }
    catch { $tabele = @(); $opis += "($($_.Exception.Message))"
        try { foreach ($c in (Get-Member -InputObject (Com-Pobierz $sub 'Baza'))) { $opis += "Baza: $($c.Definition)" } } catch { $opis += "(Baza: $($_.Exception.Message))" } }
    $opis += "Kolumny z tekstem: $(($tabele | ForEach-Object { "$($_[0]).$($_[1])" }) -join ', ')"
    foreach ($k in $tabele) {
        try {
            foreach ($r in (Zapytaj $sub "SELECT TOP 5 * FROM [$($k[0])] WHERE LTRIM(RTRIM([$($k[1])])) LIKE '$m'")) {
                $opis += "--- $($k[0]).$($k[1])"
                for ($i = 0; $i -lt $r.Count; $i++) {
                    $v = $r[$i]; $opis += "$($script:kolumny[$i]) = $(if ($v.Length -gt 80) { $v.Substring(0, 80) } else { $v })"
                    if ($v -match '^[1-9]\d{0,8}$' -and -not $numery.Contains($v)) { $numery[$v] = [string]$script:kolumny[$i] }
                }
            }
        } catch { $opis += "($($k[0]).$($k[1]): $($_.Exception.Message))" }
    }
    foreach ($a in [DBNull]::Value, 'szukany') {
        try {
            if ($a -eq 'szukany') { $a = [int]@($numery.Keys)[0] }
            $ust = $d.PodajUstawieniaDrukowania($a)
            $opis += "--- ustawienia wydruku ($a)"
            foreach ($c in (Get-Member -InputObject $ust -MemberType Property)) { $opis += "$($c.Name) = $($ust.($c.Name))   [$($c.Definition)]" }
        } catch { $opis += "(ustawienia: $($_.Exception.Message))" }
    }
    $n = 0
    foreach ($id in @($numery.Keys)[0..11]) {
        if (-not $id) { continue }
        $n++; $p = Join-Path $folder "proba-$n-nr-$id.pdf"
        try { $d.DrukujDoPlikuWgWzorca([int]$id, $p, 0); $w = if (Test-Path $p) { "$((Get-Item $p).Length) bajtow" } else { 'nie powstal' } } catch { $w = $_.Exception.Message }
        $opis += "proba-$n  nr $id  ($($numery[$id])): $w"; Write-Host "proba-$n  nr ${id}: $w"
    }
    $p = Join-Path $folder 'wzorzec-opis.txt'
    [IO.File]::WriteAllText($p, ($opis -join "`r`n"), [Text.Encoding]::UTF8)
    Write-Host "Gotowe. Zobacz, ktora proba-... jest na dobrym wzorcu. Opis: $p" -ForegroundColor Yellow
}

function Pdf-Gotowej($u) {
    Write-Host '--- PDF GOTOWEJ FAKTURY --- Program niczego w Subiekcie nie zmienia.' -ForegroundColor Yellow
    $s = Uruchom-Subiekta
    $numer = (Read-Host 'Numer faktury (np. FS 74/12/2026)').Trim()
    if (-not $s.sub.SuDokumentyManager.Istnieje($numer)) { throw "W Subiekcie nie ma faktury $numer" }
    $d = $s.sub.SuDokumentyManager.Wczytaj($numer)
    try {
        Zapisz-Pdf $numer (Pdf-Faktury $s.sub $u $d ([string]$d.WalutaSymbol))
        if ((Read-Host 'Otworz ten PDF. Czy jest na dobrym wzorcu? (T/N)').Trim() -match '^[nN]') { Proby-Wzorca $s.sub $u $d }
    }
    catch {
        Write-Host "Nie udalo sie: $($_.Exception.Message)" -ForegroundColor Red
        Proby-Wzorca $s.sub $u $d
    } finally { try { $d.Zamknij() } catch { } }
}

# Kwota, waluta, termin i NIP faktury, ktora jest juz w Subiekcie. Tylko odczyt.
function Odczytaj-Kwote($sub, $p) {
    foreach ($numer in @($p.numery)) {
        if (-not $sub.SuDokumentyManager.Istnieje($numer)) { continue }
        $d = $sub.SuDokumentyManager.Wczytaj($numer)
        try {
            # Podobny numer to nie ten numer: faktura musi nazywac sie dokladnie tak samo.
            if (([string]$d.NumerPelny -replace '\s', '') -ne ($numer -replace '\s', '')) { continue }
            $kh = $sub.Kontrahenci.Wczytaj($d.KontrahentId)
            try { $nip = [string]$kh.NIP } finally { try { $kh.Zamknij() } catch { } }
            $termin = $null
            if ((Kwota $d.PlatnoscKredytKwota) -gt 0 -and $d.PlatnoscKredytTermin) { $termin = ([datetime]$d.PlatnoscKredytTermin).ToString('yyyy-MM-dd') }
            return @{ jest = $true; nip = $nip; waluta = [string]$d.WalutaSymbol; brutto = (Kwota $d.WartoscBrutto).ToString($kultura); termin = $termin }
        } finally { try { $d.Zamknij() } catch { } }
    }
    return @{ jest = $false }
}

# PDF faktury, ktora juz jest w Subiekcie, zrobiony na prosbe biura jeszcze raz. Niczego nie zapisuje.
function Pdf-Ponownie($sub, $u, $p) {
    $w = @{ numer = [string]$p.numer; pdf = $null; uwaga = '' }
    if (-not $sub.SuDokumentyManager.Istnieje($p.numer)) { $w.uwaga = 'w Subiekcie nie ma faktury o tym numerze'; return $w }
    $d = $sub.SuDokumentyManager.Wczytaj($p.numer)
    try {
        $w.numer = [string]$d.NumerPelny
        $w.pdf = [Convert]::ToBase64String((Pdf-Faktury $sub $u $d $p.waluta))
    } catch { if (Zerwane-Polaczenie $_) { throw }; $w.uwaga = $_.Exception.Message }
    finally { try { $d.Zamknij() } catch { } }
    return $w
}

# Pole jednostki podstawowej: w roznych wersjach Subiekta lezy w innym miejscu, wiec probujemy po kolei
# i sprawdzamy, czy wartosc sie przyjela. Bez pewnej jednostki towaru nie zakladamy.
function Ustaw-Jednostke($t, [string]$jm) {
    $miejsca = @(, $t)
    foreach ($n in 'Miary', 'JednostkiMiary') { try { $m = Com-Pobierz $t $n; if ($null -ne $m) { $miejsca += , $m } } catch { } }
    $pasuje = { param($w) ([string]$w).Trim().TrimEnd('.') -eq $jm.TrimEnd('.') }
    foreach ($o in $miejsca) {
        foreach ($n in 'JednostkaMiary', 'JmPodstawowa', 'Podstawowa', 'JednMiary', 'Jm') {
            try { if (& $pasuje $o.$n) { return $true } } catch { }
            foreach ($w in @("$($jm.TrimEnd('.')).", $jm.TrimEnd('.'))) {
                try { $o.$n = $w; if (& $pasuje $o.$n) { return $true } } catch { }
            }
        }
    }
    return $false
}

# Nowy towar w kartotece Subiekta - tylko gdy biuro potwierdzilo go w PROTRIMIE.
function Zaloz-Towar($sub, $p) {
    $vat = Zapytaj $sub "SELECT vat_Id, vat_Symbol FROM sl_StawkaVAT WHERE vat_Symbol = '$([int]$p.zaloz_vat)'"
    if (@($vat).Count -ne 1) { throw "Nie znalazlem w Subiekcie stawki VAT $($p.zaloz_vat) % - zaloz towar '$($p.symbol)' recznie" }
    $t = $sub.TowaryManager.DodajTowar()
    try {
        $t.Symbol = [string]$p.symbol
        $t.Nazwa = [string]$p.nazwa
        $t.Aktywny = $true
        $t.SprzedazVatId = [int]$vat[0][0]
        try { $t.ZakupVatId = [int]$vat[0][0] } catch { }
        if (-not (Ustaw-Jednostke $t $p.jm)) {
            $pola = @(Get-Member -InputObject $t | ForEach-Object { $_.Name })
            try { $pola += @(Get-Member -InputObject (Com-Pobierz $t 'Miary') | ForEach-Object { "Miary.$($_.Name)" }) } catch { }
            throw "Nie umiem ustawic jednostki '$($p.jm)' - zaloz towar '$($p.symbol)' recznie. Dla serwisu: $(@($pola | Where-Object { $_ -match 'Jm|Jedn|Miar|Podst' }) -join ', ')"
        }
        $t.Zapisz()
    } finally { try { $t.Zamknij() } catch { } }
    if (-not $sub.Towary.Istnieje($p.symbol)) { throw "Subiekt nie zapisal towaru '$($p.symbol)'" }
    Zapisz-Dziennik "Zalozono towar: $($p.symbol), $($p.nazwa), $($p.jm), VAT $($p.zaloz_vat) %"
}

# Zwraca wynik. $stan.zapis = $true od chwili, gdy faktura MOGLA juz powstac.
function Wystaw-Fakture($sub, $u, $z, $stan) {
    $stan.krok = 'klient i towar'
    $idKlienta = Znajdz-Klienta $sub $z.klient
    $stan.klient = "$script:nazwaKlienta, NIP $($z.klient.nip)"
    # Inne towary (jogurt), ktorych nie ma: PROTRIMA zapyta biuro, czy je zalozyc. Kebabu nigdy nie zakladamy.
    $nowe = @($z.pozycje | Where-Object { $_.inny -and -not $sub.Towary.Istnieje($_.symbol) })
    $brak = @($nowe | Where-Object { -not $_.zaloz_vat })
    if ($brak.Count) {
        $stan.brak = @($brak | ForEach-Object { [string]$_.symbol })
        throw "W Subiekcie nie ma jeszcze: $(@($brak | ForEach-Object { $_.nazwa }) -join ', ')"
    }
    foreach ($p in $z.pozycje) {
        if (-not $p.inny -and -not $sub.Towary.Istnieje($p.symbol)) { throw "W Subiekcie nie ma towaru o symbolu '$($p.symbol)' (nazwa: $($p.nazwa)). Zaloz go kopia obecnego towaru i sprobuj ponownie" }
    }
    foreach ($p in $nowe) { $stan.krok = "zakladanie towaru $($p.symbol)"; Zaloz-Towar $sub $p }
    $stan.krok = 'nowa faktura'
    $d = $sub.SuDokumentyManager.DodajFS()
    try {
        $d.KontrahentId = $idKlienta
        $d.LiczonyOdCenNetto = $true
        if ($z.wdt) { $d.TransakcjaRodzajOperacjiVat = 2 }
        if ($z.waluta -ne 'PLN') {
            $d.WalutaSymbol = $z.waluta
            $d.WalutaTabelaBanku = 1
            $d.WalutaTypKursu = 1
            $stan.krok = 'kurs waluty'
            $k = Kurs-Nbp $z.waluta
            $d.WalutaDataKursu = $k.data
            $d.WalutaKurs = [double]$k.kurs
        }
        # Ta sama nazwa na fakturze i ta sama cena = jedna pozycja z suma kilogramow.
        $grupy = [ordered]@{}
        foreach ($p in $z.pozycje) {
            $c = "$($p.symbol)|" + ([decimal]$p.cena).ToString('0.0000', $kultura)
            if (-not $grupy.Contains($c)) { $grupy[$c] = [decimal]0 }
            $grupy[$c] += [decimal]$p.kg
        }
        $stan.krok = 'lista pozycji'
        $lista = Com-Pobierz $d 'Pozycje'
        if ($null -eq $lista) { throw 'Subiekt nie oddal listy pozycji nowej faktury' }
        foreach ($c in @($grupy.Keys)) {
            $symbol, $cena = $c -split '\|'
            $stan.krok = "dodanie pozycji $symbol"
            $poz = Com-Wywolaj $lista 'Dodaj' @($symbol)
            if ($null -eq $poz) { throw "Subiekt nie dodal pozycji '$symbol'" }
            $nazwa = [string](@($z.pozycje | Where-Object { $_.symbol -eq $symbol })[0].nazwa)
            if ($nazwa -and (Sama-Tresc $poz.TowarNazwa) -ne (Sama-Tresc $nazwa)) { throw "Towar '$symbol' nazywa sie w Subiekcie '$($poz.TowarNazwa)', a na fakturze ma byc '$nazwa' - popraw nazwe towaru w Subiekcie" }
            $jm = [string](@($z.pozycje | Where-Object { $_.symbol -eq $symbol })[0].jm); if (-not $jm) { $jm = 'kg' }
            if (([string]$poz.Jm).Trim().TrimEnd('.') -ne $jm.TrimEnd('.')) { throw "Towar '$symbol' ma w Subiekcie jednostke '$($poz.Jm)' zamiast $jm - popraw towar w Subiekcie" }
            $vat = (@($z.pozycje | Where-Object { $_.symbol -eq $symbol })[0]).zaloz_vat
            if ($vat -and [decimal]$poz.VatProcent -ne [decimal]$vat) { throw "Towar '$symbol' ma w Subiekcie VAT $($poz.VatProcent) % zamiast $vat % - popraw towar w Subiekcie" }
            $poz.IloscJm = [double]$grupy[$c]
            $poz.CenaNettoPrzedRabatem = [double][decimal]::Parse($cena, $kultura)
            if ($z.wdt) { $poz.VatId = [int]$u.vat_wdt_id }
        }
        # Do jakich dostaw jest faktura. Gdy Subiekt nie przyjmie uwag, faktura i tak powstaje, a biuro dostaje informacje.
        $bezUwag = ''
        if ($z.uwagi) {
            $stan.krok = 'uwagi'
            try { $d.Uwagi = [string]$z.uwagi; if ([string]$d.Uwagi -ne [string]$z.uwagi) { throw 'inna tresc' } }
            catch { if (Zerwane-Polaczenie $_) { throw }; $bezUwag = "Dopisz w Subiekcie w uwagach faktury: $($z.uwagi). " }
        }
        # Data zakonczenia dostawy = ostatnia WM z faktury. Subiekt sam wpisuje tu dzisiaj; wpis jest odczytywany z powrotem.
        if ($z.data_dostawy) {
            $stan.krok = 'data dostawy'
            $dzien = [datetime]::ParseExact([string]$z.data_dostawy, 'yyyy-MM-dd', $kultura); $przyjeta = $false
            try { $d.DataZakonczeniaDostawy = $dzien; $przyjeta = ([datetime]$d.DataZakonczeniaDostawy).Date -eq $dzien } catch { if (Zerwane-Polaczenie $_) { throw } }
            if (-not $przyjeta) {
                $bezUwag += "Zmien w Subiekcie date zakonczenia dostawy na $($dzien.ToString('dd.MM.yyyy')) i pobierz PDF ponownie. "
                try { Zapisz-Dziennik "Pola z data w dokumencie: $(@($d | Get-Member -Name 'Data*' | ForEach-Object { $_.Name }) -join ', ')" } catch { }
            }
        }
        $stan.krok = 'przeliczenie faktury'
        $d.SkutekMagazynowy = $false
        $d.Przelicz()
        $netto = Kwota $d.WartoscNetto; $brutto = Kwota $d.WartoscBrutto
        if ($z.waluta -ne 'PLN' -and ([decimal]$d.WalutaKurs -ne $k.kurs -or ([datetime]$d.WalutaDataKursu).Date -ne $k.data)) {
            throw "Subiekt nie przyjal kursu NBP $($k.kurs) z $($k.data.ToString('yyyy-MM-dd')) - faktura nie zostala wystawiona"
        }
        # Kontrola przed zapisem: inna kwota, waluta albo VAT = faktura nie powstaje.
        if ([Math]::Abs($netto - (Kwota $z.netto)) -gt 0.05) { throw "Subiekt policzyl $netto netto, a w PROTRIMIE jest $($z.netto) - faktura nie zostala wystawiona" }
        if ([string]$d.WalutaSymbol -ne $z.waluta) { throw "Subiekt ustawil inna walute: $($d.WalutaSymbol)" }
        if ($z.wdt -and $netto -ne $brutto) { throw 'Faktura WDT ma VAT inny niz 0 % - faktura nie zostala wystawiona' }
        if (-not $z.wdt -and $brutto -le $netto) { throw 'Faktura z VAT nie ma naliczonego VAT - faktura nie zostala wystawiona' }
        if ([bool]$d.SkutekMagazynowy) { throw 'Subiekt chce ruszyc stan magazynu - faktura nie zostala wystawiona' }
        $stan.krok = 'platnosc'
        $termin = (Get-Date).Date.AddDays([int]$z.termin_dni)
        if ($z.gotowka) {
            $termin = (Get-Date).Date
            $d.PlatnoscKredytKwota = 0
            $d.PlatnoscGotowkaKwota = [double]$brutto
            if ((Kwota $d.PlatnoscGotowkaKwota) -ne $brutto -or (Kwota $d.PlatnoscKredytKwota) -ne 0) { throw 'Subiekt nie przyjal platnosci gotowka - faktura nie zostala wystawiona' }
        } else {
            $d.PlatnoscGotowkaKwota = 0
            $d.PlatnoscKredytId = [int]$u.platnosc_id
            $d.PlatnoscKredytTermin = $termin
            $d.PlatnoscKredytKwota = [double]$brutto
        }
        $stan.krok = 'podsumowanie'
        if ($stan.pytaj) {
            Write-Host ''
            Write-Host '--- SPRAWDZ PRZED ZAPISEM ---' -ForegroundColor Yellow
            Write-Host "Klient:   $($stan.klient)"
            Write-Host "Rodzaj:   $(if ($z.wdt) { 'WDT, VAT 0 %' } else { 'krajowa, z VAT' })"
            foreach ($p in $z.pozycje) { Write-Host "Pozycja:  $($p.nazwa)   $($p.kg) kg x $($p.cena) $($z.waluta)" }
            if ($z.waluta -ne 'PLN') { Write-Host "Kurs:     $($d.WalutaKurs)  z dnia $(try { ([datetime]$d.WalutaDataKursu).ToString('yyyy-MM-dd') } catch { '?' })" }
            Write-Host "Netto:    $netto $($z.waluta)"
            Write-Host "Brutto:   $brutto $($z.waluta)"
            Write-Host "Termin:   $($termin.ToString('yyyy-MM-dd'))"
            Write-Host 'KSeF:     program NIE wysyla. Magazyn: bez zmian.'
            if ((Read-Host 'Zapisac te fakture w Subiekcie? Wpisz TAK') -cne 'TAK') { throw 'Przerwane, nic nie zapisano' }
        }
        $stan.krok = 'zapis w Subiekcie'
        $stan.zapis = $true
        $d.Zapisz()
        $wynik = @{ numer = [string]$d.NumerPelny; netto = $netto.ToString($kultura); brutto = $brutto.ToString($kultura)
                    termin = $termin.ToString('yyyy-MM-dd'); pdf = $null; uwaga = $bezUwag }
        if (-not $wynik.numer) { throw 'Subiekt zapisal fakture, ale nie podal numeru' }
        # Magazyn w Subiekcie nietkniety: gdyby zapis jednak wywolal skutek, wycofujemy go.
        try {
            if ([bool]$d.SkutekMagazynowy) {
                $sub.SuDokumentyManager.SkutekMagazynowyCofnij($d.Identyfikator)
                Zapisz-Dziennik "Wycofano skutek magazynowy: $($wynik.numer)"
            }
        } catch { $wynik.uwaga += 'Wycofaj w Subiekcie skutek magazynowy tej faktury - programowi sie nie udalo. ' }
        try { $wynik.pdf = [Convert]::ToBase64String((Pdf-Faktury $sub $u $d $z.waluta)) }
        catch {
            if ($stan.pytaj) { $e = $_; try { Proby-Wzorca $sub $u $d } catch { Write-Host $_.Exception.Message }; $_ = $e } $wynik.uwaga += 'Faktura jest w Subiekcie, ale nie udalo sie zrobic PDF: ' + $_.Exception.Message }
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

function Procesy-Subiekta { Get-Process -Name 'subiekt*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Id } }

function Zamknij-Wlasnego {
    if ($script:wlasny) { try { $script:wlasny.Zakoncz() } catch { }; $script:wlasny = $null }
}

function Uruchom-Subiekta {
    Write-Host 'Uruchamiam Subiekta. Jesli pokaze sie okno logowania, zaloguj sie jak zwykle.'
    $gt = New-Object -ComObject 'InsERT.GT'
    $gt.Produkt = 1
    $przed = @(Procesy-Subiekta)
    $sub = $gt.Uruchom(0, 0)
    # Chowamy i zamykamy TYLKO Subiekta, ktorego sami uruchomilismy. Okna biura nie ruszamy.
    $script:wlasny = $null
    $po = @(Procesy-Subiekta); $nowe = @($po | Where-Object { $przed -notcontains $_ })
    if ($nowe.Count -gt 0) {
        $script:wlasny = $sub
        try { $sub.Okno.Widoczne = $false } catch { }
    }
    Zapisz-Dziennik $(if ($nowe.Count) { 'Otwarto wlasna, ukryta kopie Subiekta.' } else { 'Podlaczono do otwartego Subiekta.' })
    $baza = ''; try { $baza = [string]$gt.Baza } catch { }
    return @{ sub = $sub; podmiot = $baza; procesy = $(if ($nowe.Count) { $nowe } else { $po }) }
}

# --- Praca w tle (-Rodzic) ---
$plikRodzica = Join-Path $folder 'rodzic.txt'
function Proces-Zyje([int]$nr) { try { return -not [Diagnostics.Process]::GetProcessById($nr).HasExited } catch { return $false } }
function Rodzic-Zyje { return (Proces-Zyje $script:rodzicNr) }
function Skrot-Programu { try { return (Get-FileHash (Join-Path $folder 'faktury.ps1')).Hash } catch { return '' } }

# Pracuje jeden program naraz. Poprzedni moze konczyc fakture albo trzymac zalogowanego Subiekta:
# zostawiamy mu numer nowej PROTRIMY (przejmie ja razem z zalogowanym Subiektem) i czekamy w zapasie.
function Zajmij-Miejsce([int]$co = 2000) {
    $script:miejsce = [Threading.Mutex]::new($false, 'Local\PROTRIMA-Subiekt')
    $pierwszy = $true
    while (Rodzic-Zyje) {
        try { if ($script:miejsce.WaitOne($(if ($pierwszy) { 0 } else { $co }))) { return $true } } catch { return $true }
        if ($pierwszy) { Set-Content $plikRodzica $script:rodzicNr; $pierwszy = $false }
    }
    return $false
}

# PROTRIMA zamknieta: zalogowanego Subiekta trzymamy do jej ponownego otwarcia, zeby biuro
# nie logowalo sie od nowa. Po 10 godzinach, po aktualizacji albo bez Subiekta program sie konczy.
function Czekaj-Na-Protrime($s) {
    if (-not $script:wlasny -or -not (Subiekt-Zyje $s)) { return $false }
    Zapisz-Dziennik 'PROTRIMA zamknieta, Subiekt zostaje zalogowany i czeka na nia.'
    $od = Get-Date
    while (((Get-Date) - $od).TotalHours -lt 10 -and (Subiekt-Zyje $s)) {
        $nr = 0; try { $nr = [int](Get-Content $plikRodzica -Raw -ErrorAction Stop) } catch { }
        if ($nr -and (Proces-Zyje $nr)) {
            Remove-Item $plikRodzica -Force -ErrorAction SilentlyContinue
            if ((Skrot-Programu) -ne $script:wersja) { return $false }
            $script:rodzicNr = $nr
            Zapisz-Dziennik 'PROTRIMA otwarta ponownie, Subiekt jest juz zalogowany.'
            return $true
        }
        Start-Sleep -Seconds 1
    }
    return $false
}

function Subiekt-Zyje($s) {
    if (-not $s) { return $false }
    $teraz = @(Procesy-Subiekta)
    return @($s.procesy | Where-Object { $teraz -contains $_ }).Count -gt 0
}

# Subiekt zamkniety w trakcie pracy: polaczenie COM jest martwe, nastepne zlecenie otworzy go na nowo.
function Zerwane-Polaczenie($e) { return @(-2147023174, -2147417848, -2147023170) -contains $e.Exception.GetBaseException().HResult }

# Zbyt dlugie logowanie: PROTRIMA mogla juz uznac zlecenie za przerwane, wiec faktury nie zapisujemy.
function Subiekt-Do-Zlecenia($s) {
    if (Subiekt-Zyje $s) { return $s }
    $od = Get-Date
    Zapisz-Dziennik 'Otwieram Subiekta do wystawienia faktury.'
    $s = Uruchom-Subiekta
    if (((Get-Date) - $od).TotalMinutes -ge 3) {
        Zamknij-Wlasnego
        throw 'Subiekt otwieral sie za dlugo (czekal na zalogowanie?). Zaloguj sie w Subiekcie i wystaw fakture jeszcze raz.'
    }
    return $s
}

# Nazwy musza byc takie same jak w PROTRIMIE (backend: nazwy_faktury.py).
$zz = [char]0x17C; $ll = [char]0x142
$rodzaje = @(
    @{ symbol = 'KEBAB KURCZAK'; nazwa = "Kebab mro${zz}ony kurczak / Frozen kebab chicken" }
    @{ symbol = 'KEBAB KURCZAK MIX'; nazwa = "Kebab mro${zz}ony kurczak mix udo/filet / Chicken mix" }
    @{ symbol = 'KEBAB KURCZAK-INDYK'; nazwa = "Kebab mro${zz}ony kurczak-indyk/Frozen chicken-turkey" }
    @{ symbol = 'KEBAB DANA-HINDI'; nazwa = "Kebab mro${zz}ony dana-hindi / Frozen kebab dana-hindi" }
    @{ symbol = 'KEBAB YAPRAK'; nazwa = "Kebab mro${zz}ony yaprak / Frozen kebab yaprak" }
    @{ symbol = 'KEBAB WOLOWINA'; nazwa = "Kebab mro${zz}ony wo${ll}owina / Frozen kebab beef" }
    @{ symbol = 'KEBAB SEBZELI'; nazwa = "Kebab mro${zz}ony SEBZELI / Frozen chicken SEBZELI" }
    @{ symbol = 'KEBAB INDYK'; nazwa = "Kebab mro${zz}ony indyk / Frozen kebab turkey" }
)

function Pytaj-Liczbe([string]$pytanie) {
    while ($true) {
        $t = (Read-Host $pytanie) -replace '\s', '' -replace ',', '.'
        $n = [decimal]0
        if ([decimal]::TryParse($t, [Globalization.NumberStyles]::AllowDecimalPoint, $kultura, [ref]$n) -and $n -gt 0) { return $n }
        Write-Host 'Wpisz liczbe wieksza od zera, np. 3,20'
    }
}

function Faktura-Reczna($u) {
    Write-Host '--- FAKTURA PRZEZ PROGRAM --- Nic nie zapisze sie bez Twojego TAK na koncu.' -ForegroundColor Yellow
    $s = Uruchom-Subiekta
    if ($s.podmiot) { Write-Host "Firma w Subiekcie: $($s.podmiot)" }
    $nip = (Read-Host 'NIP klienta (zagraniczny z literami kraju, np. DE...)').Trim()
    $wdt = (Read-Host 'WDT, czyli VAT 0 %? (T/N)') -match '^[tT]'
    $waluta = if ((Read-Host 'Faktura w euro? (T/N)') -match '^[tT]') { 'EUR' } else { 'PLN' }
    for ($i = 0; $i -lt $rodzaje.Count; $i++) { Write-Host "  $($i + 1) = $($rodzaje[$i].nazwa)" }
    $pozycje = @(); $netto = [decimal]0
    while ($true) {
        $t = (Read-Host $(if ($pozycje.Count) { 'Nastepny rodzaj 1-8 (sam Enter = koniec)' } else { 'Rodzaj 1-8' })).Trim()
        if (-not $t -and $pozycje.Count) { break }
        if ($t -notmatch '^[1-8]$') { Write-Host 'Wpisz numer od 1 do 8'; continue }
        $r = $rodzaje[[int]$t - 1]
        $kg = Pytaj-Liczbe 'Ile kg'; $cena = Pytaj-Liczbe "Cena netto za kg ($waluta)"
        $pozycje += @{ symbol = $r.symbol; nazwa = $r.nazwa; kg = $kg; cena = $cena }
        $netto += Kwota ($kg * $cena)
    }
    $dni = (Read-Host 'Termin platnosci w dniach (sam Enter = 7)').Trim()
    if ($dni -notmatch '^\d{1,3}$') { $dni = 7 }
    $z = @{ klient = @{ nazwa = ''; nip = $nip; kraj = 'PL' }; wdt = $wdt; waluta = $waluta; termin_dni = [int]$dni; netto = $netto; pozycje = $pozycje }
    $stan = @{ zapis = $false; pytaj = $true }
    try { $w = Wystaw-Fakture $s.sub $u $z $stan }
    catch {
        if ($stan.zapis) { Write-Host 'UWAGA: sprawdz w Subiekcie, czy faktura powstala, zanim uruchomisz program drugi raz.' -ForegroundColor Yellow }
        throw (Opis-Bledu $_ $stan)
    }
    Zapisz-Dziennik "Wystawiono $($w.numer), netto $($w.netto), brutto $($w.brutto) $waluta $($w.uwaga)"
    if ($w.pdf) { Zapisz-Pdf $w.numer ([Convert]::FromBase64String($w.pdf)) }
}

function Praca {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $u = Wczytaj-Ustawienia
    if ($Pdf) { Pdf-Gotowej $u; return }
    if ($Reczna) { Faktura-Reczna $u; return }
    if ($u.adres -notmatch '^https://') { throw 'Adres PROTRIMY musi zaczynac sie od https://' }
    $tlo = $Rodzic -gt 0
    if ($tlo -and -not $u.kod) { throw 'Brak kodu polaczenia' }
    if (-not $u.kod) {
        $u.kod = (Read-Host 'Kod polaczenia (PROTRIMA: Papiery kursu, przycisk Polacz Subiekta)').Trim()
        if (-not $u.kod) { throw 'Nie podano kodu polaczenia' }
        $u | ConvertTo-Json | Set-Content $plikUstawien -Encoding UTF8
    }
    Zaufaj-Certyfikatowi $u.certyfikat $u.adres
    $s = $null
    if ($tlo) {
        $script:rodzicNr = $Rodzic; $script:wersja = Skrot-Programu; $script:wlasny = $null
        if (-not (Zajmij-Miejsce)) { return }
        $u = Wczytaj-Ustawienia
        # Subiekta otwiera dopiero faktura albo prosba o kwoty, NIGDY sam start PROTRIMY: Sfera nie wchodzi
        # w okno otwarte przez biuro, tylko otwiera druga kopie z logowaniem (wlasciciel 28.12.2026).
        Zapisz-Dziennik 'Program do faktur dziala w tle.'
    } else {
        $s = Uruchom-Subiekta
        Zapisz-Dziennik "Polaczono z Subiektem ($($s.podmiot)). Zostaw to okno otwarte."
    }
    $cisza = $false; $obieg = 0
    while ($true) {
        if ($tlo -and -not (Rodzic-Zyje)) {
            if (-not (Czekaj-Na-Protrime $s)) { Zapisz-Dziennik 'PROTRIMA zamknieta, koncze prace.'; return }
            $u = Wczytaj-Ustawienia
        }
        try {
            Wyslij-Zalegle $u
            $o = Wyslij $u 'pobierz' @{ podmiot = $(if ($s) { $s.podmiot } else { '' }); gotowka = $true; towary = $true; pdfy = $true; uwagi = $true; kwoty = [bool]($s -and (Subiekt-Zyje $s)) }
            $z = $o.zlecenie
            if ($cisza) { Zapisz-Dziennik 'Polaczenie z PROTRIMA wrocilo.'; $cisza = $false }
            if ($z) {
                Zapisz-Dziennik "Zlecenie: $($z.klient.nazwa), $($z.netto) $($z.waluta)"
                $stan = @{ zapis = $false }
                try {
                    if ($tlo) { $s = Subiekt-Do-Zlecenia $s }
                    $w = Wystaw-Fakture $s.sub $u $z $stan
                    Odloz-Wynik $z.id 'wynik' $w "$($w.numer) $($z.klient.nazwa)"
                    Zapisz-Dziennik "Wystawiono $($w.numer) $($w.uwaga)"
                } catch {
                    Odloz-Wynik $z.id 'blad' @{ komunikat = (Opis-Bledu $_ $stan); mogla_powstac = [bool]$stan.zapis; brak_towarow = @($stan.brak | Where-Object { $_ }) } $z.klient.nazwa
                    Zapisz-Dziennik "BLAD: $(Opis-Bledu $_ $stan)"
                    if ($tlo -and (Zerwane-Polaczenie $_)) { $script:wlasny = $null; $s = $null }
                }
                Wyslij-Zalegle $u
            }
            foreach ($p in @($o.pdfy | Where-Object { $_ })) {
                try {
                    if ($tlo) { $s = Subiekt-Do-Zlecenia $s }
                    $k = Pdf-Ponownie $s.sub $u $p
                } catch {
                    $k = @{ numer = [string]$p.numer; pdf = $null; uwaga = $_.Exception.Message }
                    if ($tlo) { if (Zerwane-Polaczenie $_) { $script:wlasny = $null }; $s = $null }
                }
                [void](Wyslij $u "$($p.id)/pdf" $k)
                Zapisz-Dziennik "PDF $($p.numer): $(if ($k.pdf) { 'wyslany ponownie' } else { $k.uwaga })"
            }
            if ($o.otworz -and $tlo) { try { $s = Subiekt-Do-Zlecenia $s } catch { Zapisz-Dziennik "Kwoty faktur: $($_.Exception.Message)"; $s = $null } }
            foreach ($p in @($o.kwoty | Where-Object { $_ })) {
                try { $k = Odczytaj-Kwote $s.sub $p }
                catch {
                    Zapisz-Dziennik "Nie odczytano kwoty $(@($p.numery)[0]): $($_.Exception.Message)"
                    if ($tlo -and (Zerwane-Polaczenie $_)) { $script:wlasny = $null; $s = $null; break }
                    continue
                }
                [void](Wyslij $u "$($p.id)/kwota" $k)
                Zapisz-Dziennik "Kwota $(@($p.numery)[0]): $(if ($k.jest) { "$($k.brutto) $($k.waluta)" } else { 'nie ma w Subiekcie' })"
            }
        } catch {
            $kod = 0; try { $kod = [int]$_.Exception.Response.StatusCode } catch { }
            # PROTRIMA wpisala w miedzyczasie nowy kod: przechodzimy na niego bez restartu.
            if ($kod -eq 401 -and $tlo) { $n = Wczytaj-Ustawienia; if ($n.kod -and $n.kod -ne $u.kod) { $u = $n; continue } }
            if ($kod -eq 401) { $u.kod = ''; $u | ConvertTo-Json | Set-Content $plikUstawien -Encoding UTF8; throw "PROTRIMA nie przyjela kodu polaczenia. $(if ($tlo) { 'Polacz ten komputer jeszcze raz.' } else { 'Uruchom program jeszcze raz i wpisz nowy kod.' })" }
            if (-not $cisza) { Zapisz-Dziennik "Brak polaczenia z PROTRIMA: $($_.Exception.Message)"; $cisza = $true }
        }
        $obieg++
        if ($MaksObiegow -gt 0 -and $obieg -ge $MaksObiegow) { return }
        Start-Sleep -Seconds 2
    }
}

try { Praca } catch { Zapisz-Dziennik "BLAD: $($_.Exception.Message)" } finally { Zamknij-Wlasnego }
