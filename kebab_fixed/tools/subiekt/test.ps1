# Test na atrapie Subiekta i PROTRIMY (bez Windows): pwsh -File test.ps1
$src = $PSScriptRoot; $script:ile = 0
$e = $null; $t = $null
[void][Management.Automation.Language.Parser]::ParseFile("$src/faktury.ps1", [ref]$t, [ref]$e); if ($e) { $e; exit 1 }
function Sprawdz($opis, $ok) { $script:ile++; if (-not $ok) { Write-Host "NIE: $opis"; $global:zle = $true } else { Write-Host "ok: $opis" } }
class Poz { [double]$VatProcent = $global:vatProc; [string]$TowarNazwa; [string]$Jm = 'Kg'; [double]$IloscJm; [double]$CenaNettoPrzedRabatem; [int]$VatId = 3 }
class Lista : Collections.IEnumerable { [Collections.ArrayList]$l = @(); [Collections.IEnumerator] GetEnumerator() { return $this.l.GetEnumerator() } [object] Dodaj($s) { $p = [Poz]::new(); $p.TowarNazwa = $global:towary[$s]; $p.Jm = $global:jm; [void]$this.l.Add($p); return $p } }
class Dok {
  [int]$Identyfikator = 77;
  [object]$KontrahentId; [bool]$LiczonyOdCenNetto; [int]$TransakcjaRodzajOperacjiVat; [string]$WalutaSymbol = 'PLN'; [int]$WalutaTabelaBanku; [int]$WalutaTypKursu; [double]$WalutaKurs = 1; [object]$WalutaDataKursu = [datetime]'2026-12-21'
  [string]$Uwagi = ''; [object]$DataZakonczeniaDostawy = [datetime]::Today
  [object]$Pozycje = [Lista]::new(); [bool]$SkutekMagazynowy = $true; [double]$WartoscNetto; [double]$WartoscBrutto; [object]$PlatnoscGotowkaKwota; [int]$PlatnoscKredytId; [object]$PlatnoscKredytTermin; [double]$PlatnoscKredytKwota; [string]$NumerPelny
  [void] PobierzKursWaluty() { throw 'nie uzywamy' }
  [void] Przelicz() { $n = 0; $b = 0; foreach ($p in $this.Pozycje.l) { $w = $p.IloscJm * $p.CenaNettoPrzedRabatem * $global:mnoznik; $n += $w; $b += $w * $(if ($p.VatId -eq 7) { 1 } else { 1.05 }) }; $this.WartoscNetto = $n; $this.WartoscBrutto = $b }
  [void] Zapisz() { if ($global:awaria) { throw 'padl prad' }; $global:zapisane += $this; $this.SkutekMagazynowy = $global:rusza; $this.NumerPelny = "FS $($global:zapisane.Count)/12/2026" }
  [void] DrukujDoPliku([string]$p, [int]$t) { if ($global:bezPdf) { throw 'drukarka' }; [IO.File]::WriteAllText($p, '%PDF-1.4' + $(if ($global:drukarka -in $global:etykiety) { ' 3 0 obj [0 0 216 144 ] endobj /MediaBox 3 0 R' })) }
  [void] DrukujDoPlikuWgWzorca([int]$w, [string]$p, [int]$t) { if ($global:bezPdf) { throw 'drukarka' }; $global:drukowano += $global:drukarka; [IO.File]::WriteAllText($p, "%PDF-wzorzec-$w" + $(if ($global:drukarka -in $global:etykiety) { ' 13 0 obj [0 0 595 841 ] endobj 3 0 obj [0 0 216 144 ] endobj /MediaBox 3 0 R' } else { ' 3 0 obj [0 0 595 841 ] endobj /MediaBox 3 0 R' })) }
  [void] Zamknij() { $global:zamkniete++ }
}
class Pole { [object]$Value; [string]$Name }
class Pola : Collections.IEnumerable { [Collections.IEnumerator] GetEnumerator() { $l = @(); for ($i = 0; $i -lt $this.Count; $i++) { $l += $this.Item($i) }; return $l.GetEnumerator() } [object[]]$w; [int]$Count; [object] Item($i) { $p = [Pole]::new(); $p.Value = $this.w[$i]; $p.Name = "kol$i"; return $p } }
class Rs { [object[]]$r = @(); [int]$i = 0; [bool]$EOF; [Pola]$Fields = [Pola]::new()
  [void] Ustaw() { $this.EOF = $this.i -ge $this.r.Count; if (-not $this.EOF) { $this.Fields.w = $this.r[$this.i]; $this.Fields.Count = $this.r[$this.i].Count } }
  [void] MoveNext() { $this.i++; $this.Ustaw() } [void] Close() { } }
class Pol { [object] Execute([string]$q) { if ($q -notmatch '^SELECT ') { throw 'tylko odczyt' }; $global:pytan++; if ($global:polZle -eq 2 -or ($global:polZle -eq 1 -and $global:pytan % 2)) { throw 'zle argumenty' }; $rs = [Rs]::new()
  if ($q -match 'sl_StawkaVAT') { $global:sql = $q; $rs.r = $global:stawki } elseif ($q -match 'INFORMATION_SCHEMA') { $rs.r = @(, @('wy_Wzorzec', 'wwz_Nazwa', 'wwz_Id')) } else { $global:sql = $q; $rs.r = $global:wzorce }; $rs.Ustaw(); return $rs } }
class Baza { [object]$Polaczenie = [Pol]::new() }
class Men { [bool] Istnieje($n) { return $n -eq 'FS 74/12/2026' } [object] Wczytaj($n) { $d = [Dok]::new(); $d.WalutaSymbol = 'EUR'; $d.NumerPelny = $(if ($global:innyNumer) { 'FS 74/12/2025' } else { $n }); $d.KontrahentId = 'DE999999999'; $d.WartoscBrutto = 2500.5; $d.PlatnoscKredytKwota = 2500.5; $d.PlatnoscKredytTermin = [datetime]'2026-12-29'; return $d } [void] SkutekMagazynowyCofnij([int]$id) { if ($global:bezCofania) { throw 'nie' }; $global:cofniete += $id } [object] DodajFS() { return [Dok]::new() } }
class Kh { [int]$Identyfikator = 20; [string]$NIP; [string]$Nazwa = 'TESTOWY'; [void] Zamknij() { } }
class Khs { [bool] Istnieje($s) { return $global:kartoteka.ContainsKey([string]$s) } [object] Wczytaj($s) { $k = [Kh]::new(); $k.NIP = $global:kartoteka[[string]$s]; return $k } }
class Tow { [bool] Istnieje($s) { return $global:towary.ContainsKey([string]$s) } }
class NowyTowar { [string]$Symbol; [string]$Nazwa; [bool]$Aktywny; [int]$SprzedazVatId; [int]$ZakupVatId; [object]$Miary = $(if ($global:bezMiar) { $null } else { [Miary]::new() })
  [void] Zapisz() { $global:towary[$this.Symbol] = $this.Nazwa; $global:zalozone += $this; if ($this.Miary) { $global:jm = $this.Miary.Podstawowa } } [void] Zamknij() { } }
class Miary { [string]$Podstawowa = 'szt.' }
class TowMen { [object] DodajTowar() { return [NowyTowar]::new() } }
class Okno { [bool]$Widoczne = $true }
class Sub { [object]$Okno = [Okno]::new(); [void] Zakoncz() { $global:zakonczone++ } [object]$Baza = [Baza]::new(); [object]$SuDokumentyManager = [Men]::new(); [object]$Kontrahenci = [Khs]::new(); [object]$Towary = [Tow]::new(); [object]$TowaryManager = [TowMen]::new() }
class Gt { [int]$Produkt; [string]$Baza = 'TEST'; [object] Uruchom($a, $b) { $global:uruchomiono++; if ($global:startuje) { $global:proc = @($global:startuje) }; if ($global:wolny) { $global:przesun = 10 }; if ($global:zamykane -and $global:uruchomiono -eq 1) { $global:znika = 2 }; return [Sub]::new() } }
class Siec { [void] SetDefaultPrinter([string]$n) { if ($global:bezZmiany) { throw 'odmowa' }; $global:drukarka = $n } }
$global:drukarka = 'biuro'; $global:drukarki = @('biuro', 'Zebra', 'Microsoft Print to PDF'); $global:etykiety = @('Zebra'); $global:drukowano = @(); $global:bezZmiany = $false
function Get-CimInstance { param($ClassName) $global:drukarki | ForEach-Object { [pscustomobject]@{ Name = $_; Default = ($_ -eq $global:drukarka) } } }
function New-Object { param($TypeName, $ComObject) if ($ComObject -eq 'WScript.Network') { return [Siec]::new() } if ($ComObject) { return [Gt]::new() } Microsoft.PowerShell.Utility\New-Object $TypeName }
function Start-Sleep { if ($global:poSpaniu) { & $global:poSpaniu } }
$global:proc = @(); $global:procPo = @(500)
$global:przesun = 0; $global:znika = 0
function Get-Date { param($Format) $t = [datetime]::Now.AddMinutes($global:przesun); if ($Format) { return $t.ToString($Format) }; return $t }
function Get-Process { if ($global:znika -gt 0 -and --$global:znika -eq 0) { $global:proc = @(); $global:startuje = 600 }; $global:proc | ForEach-Object { [pscustomobject]@{ Id = $_ } }; $global:proc = @($global:proc) + @($global:procPo) }
function Invoke-RestMethod { param($Method, $Uri, $Body, $ContentType, $Headers, $TimeoutSec)
  if ($Uri -match 'api.nbp.pl') {
    $global:nbp = $Uri; if ($global:kurs -eq 0) { throw 'brak sieci' }
    return [pscustomobject]@{ rates = @([pscustomobject]@{ effectiveDate = '2026-12-18'; mid = 4.447 }, [pscustomobject]@{ effectiveDate = '2026-12-21'; mid = $global:kurs }) } }
  $global:ostatniKod = $Headers['X-Subiekt-Token']
  if ($global:dobryKod -and $global:ostatniKod -ne $global:dobryKod) { $global:poBledzie | Set-Content "$global:prac/ustawienia.json"; $w = [Exception]::new('401'); $w | Add-Member Response ([pscustomobject]@{ StatusCode = 401 }); throw $w }
  if ($global:zlyKod) { $w = [Exception]::new('401'); $w | Add-Member Response ([pscustomobject]@{ StatusCode = 401 }); throw $w }
  if ($global:bezSieci -gt 0 -and $Uri -notmatch 'pobierz') { $global:bezSieci--; throw 'siec' }
  $c = [Text.Encoding]::UTF8.GetString($Body) | ConvertFrom-Json
  if ($Uri -match 'pobierz') { $global:zglosil = $c; $z = $global:kolejka; $global:kolejka = $null; $q = $global:pytania; $global:pytania = $null; $ot = [bool]$global:otworz; $global:otworz = $false; $pp = $global:pdfy; $global:pdfy = $null; return [pscustomobject]@{ zlecenie = $z; kwoty = $q; otworz = $ot; pdfy = $pp } }
  $global:odebrane += [pscustomobject]@{ uri = $Uri; c = $c; kod = $Headers['X-Subiekt-Token'] }; return $c }
$kur = "Kebab mro$([char]0x17C)ony kurczak / Frozen kebab chicken"; $global:jm = 'Kg'; $global:vatProc = 5
$global:rusza = $false; $global:bezCofania = $false; $global:towary = @{ 'KEBAB KURCZAK' = $kur.ToUpper(); 'KEBAB YAPRAK' = 'Kebab yaprak' }
function Zlecenie($zmiany) { $h = @{ id = 'z1'; waluta = 'EUR'; wdt = $true; netto = 980.0; termin_dni = 7; klient = @{ nazwa = 'TESTOWY'; nip = 'DE 999.999.999'; kraj = 'DE' }
  pozycje = @(@{ symbol = 'KEBAB KURCZAK'; nazwa = $kur; kg = 100; cena = 3.2 }, @{ symbol = 'KEBAB KURCZAK'; nazwa = $kur; kg = 100; cena = 3.2 }, @{ symbol = 'KEBAB YAPRAK'; nazwa = 'Kebab yaprak'; kg = 100; cena = 3.4 }) }; foreach ($k in $zmiany.Keys) { $h[$k] = $zmiany[$k] }; return ($h | ConvertTo-Json -Depth 5 | ConvertFrom-Json) }
function Bieg($z, $obiegi = 1) {
  $global:kolejka = $z; $global:odebrane = @(); $global:zapisane = @(); $global:zamkniete = 0
  . "$global:prac/faktury.ps1" -MaksObiegow $obiegi 6>$null }
$global:prac = Join-Path ([IO.Path]::GetTempPath()) 'agent'; Remove-Item $global:prac -Recurse -Force -ErrorAction SilentlyContinue; [void](New-Item -ItemType Directory $global:prac); Copy-Item "$src/faktury.ps1" $global:prac
'{"adres":"https://przyklad.test/","kod":"tajny"}' | Set-Content "$global:prac/ustawienia.json"
$global:wzorce = @(, @(17, 'FS Standard Euro (1)')); $global:kurs = 4.4; $global:mnoznik = 1; $global:awaria = $false; $global:bezPdf = $false; $global:bezSieci = 0; $global:kartoteka = @{ 'DE999999999' = 'DE999999999' }

Bieg (Zlecenie @{}); $d = $global:zapisane[0]; $o = $global:odebrane[0]
Sprawdz 'WDT EUR: jedna faktura, dwie pozycje wedlug ceny' ($global:zapisane.Count -eq 1 -and $d.Pozycje.l.Count -eq 2 -and $d.Pozycje.l[0].IloscJm -eq 200)
Sprawdz 'WDT EUR: waluta, rodzaj, VAT 0, bez magazynu' ($d.WalutaSymbol -eq 'EUR' -and $d.TransakcjaRodzajOperacjiVat -eq 2 -and $d.Pozycje.l[0].VatId -eq 7 -and -not $d.SkutekMagazynowy -and $d.PlatnoscKredytKwota -eq 980)
Sprawdz 'numer, kwota i PDF odeslane' ($o.uri -eq 'https://przyklad.test/api/subiekt-agent/z1/wynik' -and $o.c.numer -eq 'FS 1/12/2026' -and $o.c.brutto -eq '980' -and $o.c.pdf -and $o.kod -eq 'tajny')
Bieg (Zlecenie @{ waluta = 'PLN'; wdt = $false }); Sprawdz 'krajowa PLN z VAT' ($global:zapisane[0].WalutaSymbol -eq 'PLN' -and $global:odebrane[0].c.brutto -eq '1029')
$global:mnoznik = 1.1; Bieg (Zlecenie @{}); Sprawdz 'inna kwota = nie zapisuje' ($global:zapisane.Count -eq 0 -and $global:odebrane[0].uri -match 'blad' -and $global:odebrane[0].c.mogla_powstac -eq $false); $global:mnoznik = 1
$global:kurs = 0; Bieg (Zlecenie @{}); Sprawdz 'brak kursu NBP = nie zapisuje' ($global:zapisane.Count -eq 0 -and $global:odebrane[0].c.komunikat -match 'kursu NBP'); $global:kurs = 4.429
Bieg (Zlecenie @{}); Sprawdz 'kurs NBP z ostatniego dnia roboczego przed dzisiaj' ($global:zapisane[0].WalutaKurs -eq 4.429 -and $global:zapisane[0].WalutaDataKursu -eq [datetime]'2026-12-21' -and $global:nbp -match ((Get-Date).AddDays(-1).ToString('yyyy-MM-dd') + '/\?format'))
Bieg (Zlecenie @{ klient = @{ nazwa = 'X'; nip = 'DE111'; kraj = 'DE' } }); Sprawdz 'nieznany NIP = nie zapisuje' ($global:zapisane.Count -eq 0 -and $global:odebrane[0].c.komunikat -match 'nie ma klienta')
$global:kartoteka = @{ 'DE999999999' = 'DE123' }; Bieg (Zlecenie @{}); Sprawdz 'symbol jak NIP, ale inny NIP = nie zapisuje' ($global:zapisane.Count -eq 0); $global:kartoteka = @{ '999999999' = '999999999' }
Bieg (Zlecenie @{}); Sprawdz 'NIP w Subiekcie bez liter kraju' ($global:zapisane.Count -eq 1)
Bieg (Zlecenie @{ pozycje = @(@{ symbol = 'KEBAB KURCZAK'; nazwa = $kur; kg = 100; cena = 3 }, @{ symbol = 'KEBAB YAPRAK'; nazwa = 'Kebab yaprak'; kg = 100; cena = 3 }); netto = 600 })
Sprawdz 'ta sama cena, inne mieso = osobne pozycje' ($global:zapisane.Count -eq 1 -and $global:zapisane[0].Pozycje.l.Count -eq 2)
$global:towary['KEBAB YAPRAK'] = 'Cos innego'; Bieg (Zlecenie @{}); Sprawdz 'inna nazwa towaru = nie zapisuje' ($global:zapisane.Count -eq 0 -and $global:odebrane[0].c.komunikat -match 'ma byc')
$global:towary.Remove('KEBAB YAPRAK'); Bieg (Zlecenie @{}); Sprawdz 'brak towaru = nie zapisuje i mowi jaki' ($global:zapisane.Count -eq 0 -and $global:odebrane[0].c.komunikat -match 'KEBAB YAPRAK'); $global:towary['KEBAB YAPRAK'] = 'Kebab yaprak'
$global:jm = 'szt.'; Bieg (Zlecenie @{}); Sprawdz 'towar w sztukach = nie zapisuje' ($global:zapisane.Count -eq 0); $global:jm = 'Kg'
$global:towary['JOGURT'] = 'Jogurt naturalny'; $jog = @{ symbol = 'JOGURT'; nazwa = 'Jogurt naturalny'; kg = 20; jm = 'szt'; cena = 4.5 }
$global:jm = 'szt.'; Bieg (Zlecenie @{ pozycje = @(, $jog); netto = 90 }); Sprawdz 'inny towar w sztukach: ilosc i cena za sztuke' ($global:zapisane.Count -eq 1 -and $global:zapisane[0].Pozycje.l[0].IloscJm -eq 20 -and $global:zapisane[0].WartoscNetto -eq 90); $global:jm = 'Kg'
Bieg (Zlecenie @{ pozycje = @(, $jog); netto = 90 }); Sprawdz 'inny towar: zla jednostka w Subiekcie = nie zapisuje' ($global:zapisane.Count -eq 0 -and $global:odebrane[0].c.komunikat -match 'zamiast szt'); Sprawdz 'program mowi, ze umie inne towary' ($global:zglosil.towary -eq $true)
# Zakladanie innego towaru: tylko po zgodzie biura (zaloz_vat), kebabu nigdy.
$global:zalozone = @(); $global:stawki = @(, @('100005', '5')); $global:bezMiar = $false
$tor = @{ symbol = 'TORTILLA'; nazwa = 'Tortilla 30 cm'; kg = 10; jm = 'opak.'; cena = 3; inny = $true }; $torz = $tor.Clone(); $torz.zaloz_vat = 5
Bieg (Zlecenie @{ pozycje = @(, $tor); netto = 30 }); $o = $global:odebrane[0]
Sprawdz 'brak innego towaru: pyta biuro, nic nie zaklada' ($global:zapisane.Count -eq 0 -and $global:zalozone.Count -eq 0 -and $o.uri -match 'blad' -and @($o.c.brak_towarow)[0] -eq 'TORTILLA' -and -not $o.c.mogla_powstac)
Bieg (Zlecenie @{ pozycje = @(, $torz); netto = 30 }); $n = $global:zalozone[0]
Sprawdz 'po zgodzie: towar z nazwa, jednostka i VAT, potem faktura' ($global:zalozone.Count -eq 1 -and $n.Nazwa -eq 'Tortilla 30 cm' -and $n.Miary.Podstawowa -eq 'opak.' -and $n.SprzedazVatId -eq 100005 -and $global:zapisane.Count -eq 1 -and $global:odebrane[0].c.numer)
Bieg (Zlecenie @{ pozycje = @(, $torz); netto = 30 }); Sprawdz 'drugi raz juz nie zaklada' ($global:zalozone.Count -eq 1 -and $global:zapisane.Count -eq 1)
$global:vatProc = 23; Bieg (Zlecenie @{ pozycje = @(, $torz); netto = 30 }); Sprawdz 'inny VAT w Subiekcie = nie zapisuje faktury' ($global:zapisane.Count -eq 0 -and $global:odebrane[0].c.komunikat -match 'VAT 23'); $global:vatProc = 5
$global:towary.Remove('TORTILLA'); $global:bezMiar = $true; Bieg (Zlecenie @{ pozycje = @(, $torz); netto = 30 })
Sprawdz 'nieznana jednostka: towaru i faktury nie ma, komunikat dla serwisu' ($global:zalozone.Count -eq 1 -and $global:zapisane.Count -eq 0 -and $global:odebrane[0].c.komunikat -match 'recznie. Dla serwisu: .*Miary' -and -not @($global:odebrane[0].c.brak_towarow).Count); $global:bezMiar = $false
$global:stawki = @(); Bieg (Zlecenie @{ pozycje = @(, $torz); netto = 30 }); Sprawdz 'nieznana stawka VAT = nic nie zaklada' ($global:zalozone.Count -eq 1 -and $global:zapisane.Count -eq 0 -and $global:odebrane[0].c.komunikat -match 'stawki VAT'); $global:jm = 'Kg'
$global:rusza = $true; $global:cofniete = @(); Bieg (Zlecenie @{}); Sprawdz 'skutek magazynowy wycofany' (@($global:cofniete) -contains 77 -and $global:odebrane[0].c.numer)
$global:bezCofania = $true; Bieg (Zlecenie @{}); Sprawdz 'nieudane wycofanie: numer wraca z uwaga' ($global:odebrane[0].c.numer -and $global:odebrane[0].c.uwaga -match 'skutek'); $global:rusza = $false
$global:awaria = $true; Bieg (Zlecenie @{}); Sprawdz 'awaria przy zapisie = do sprawdzenia' ($global:odebrane[0].uri -match 'blad' -and $global:odebrane[0].c.mogla_powstac -eq $true); $global:awaria = $false
$global:bezPdf = $true; Bieg (Zlecenie @{}); Sprawdz 'bez PDF numer i tak wraca' ($global:odebrane[0].c.numer -and $global:odebrane[0].c.uwaga -match 'PDF'); $global:bezPdf = $false
Bieg (Zlecenie @{ uwagi = 'Dotyczy: WM/1/12/26, WM/2/12/26' }); Sprawdz 'uwagi: numery WM na fakturze' ($global:zapisane[0].Uwagi -eq 'Dotyczy: WM/1/12/26, WM/2/12/26' -and -not $global:odebrane[0].c.uwaga)
Bieg (Zlecenie @{}); Sprawdz 'bez uwag pole zostaje puste' ($global:zapisane[0].Uwagi -eq '' -and $global:zapisane[0].DataZakonczeniaDostawy -eq [datetime]::Today)
Bieg (Zlecenie @{ data_dostawy = '2026-12-19' }); Sprawdz 'data zakonczenia dostawy = ostatnia WM' ($global:zapisane[0].DataZakonczeniaDostawy -eq [datetime]'2026-12-19' -and -not $global:odebrane[0].c.uwaga)
(Get-Content "$src/faktury.ps1" -Raw).Replace('$d.DataZakonczeniaDostawy', '$d.NieMaTakiegoPola') | Set-Content "$global:prac/faktury.ps1"
Bieg (Zlecenie @{ data_dostawy = '2026-12-19' }); Sprawdz 'nieznane pole daty: faktura jest, biuro wie co zmienic' ($global:zapisane.Count -eq 1 -and $global:odebrane[0].c.uwaga -match '19\.12\.2026')
Copy-Item "$src/faktury.ps1" $global:prac -Force
$global:bezSieci = 2; Bieg (Zlecenie @{}) 3; Sprawdz 'zerwany internet: numer wraca, jedna faktura' ($global:zapisane.Count -eq 1 -and @($global:odebrane).Count -eq 1 -and $global:odebrane[0].c.numer -eq 'FS 1/12/2026')
Sprawdz 'nic nie zostalo do wyslania' (@(Get-ChildItem "$global:prac/wyslane" -Filter *.json).Count -eq 0)
function Read-Host($p) { $o = $global:odp[0]; $global:odp = @($global:odp | Select-Object -Skip 1); return $o }
function Recznie($o) { $global:odp = $o; $global:zapisane = @(); Get-ChildItem $global:prac -Filter *.pdf | Remove-Item; $global:ekran = (. "$global:prac/faktury.ps1" -Reczna 6>&1 | Out-String) }
$global:awaria = $false; $global:towary['KEBAB DANA-HINDI'] = "Kebab mro$([char]0x17C)ony dana-hindi / Frozen kebab dana-hindi"
Recznie @('DE999999999', 't', 't', '9', '1', 'abc', '1 200,5', '3,20', '4', '100', '3,5', '', '', 'TAK')
Sprawdz 'reczna: pokazuje kurs i date' ($global:ekran -match '4.429' -and $global:ekran -match '2026-12-21')
Sprawdz 'reczna: dwie pozycje, WDT EUR, bez magazynu' ($global:zapisane.Count -eq 1 -and $global:zapisane[0].WartoscNetto -eq 4191.6 -and $global:zapisane[0].TransakcjaRodzajOperacjiVat -eq 2 -and -not $global:zapisane[0].SkutekMagazynowy)
Sprawdz 'reczna: PDF obok programu i podsumowanie z klientem' ((Test-Path "$global:prac/Faktura FS-1-12-2026.pdf") -and $global:ekran -match 'TESTOWY' -and $global:ekran -match '4191')
$global:jm = 'szt.'; Recznie @('DE999999999', 't', 't', '1', '100', '3', '', '14', 'TAK'); $global:jm = 'Kg'
Sprawdz 'reczna: blad mowi, w ktorym miejscu' ($global:ekran -match 'krok: dodanie pozycji KEBAB KURCZAK, linia \d+')
Recznie @('DE999999999', 't', 't', '1', '100', '3', '', '14', 'nie'); Sprawdz 'reczna: bez TAK nic nie zapisuje' ($global:zapisane.Count -eq 0 -and $global:ekran -match 'nic nie zapisano')
Recznie @('DE999999999', 't', 't', '1', '100', '3', '', '', 'TAK')
Sprawdz 'EUR drukowana wedlug wzorca euro' ((Get-Content "$global:prac/Faktura FS-1-12-2026.pdf" -Raw) -match 'wzorzec-17' -and $global:sql -match 'FS standard EURO \(1\)')
Recznie @('DE999999999', 'n', 'n', '1', '100', '3', '', '', 'TAK'); Sprawdz 'PLN wedlug wzorca PL' ((Get-Content "$global:prac/Faktura FS-1-12-2026.pdf" -Raw) -match 'wzorzec-17' -and $global:sql -match 'FS standard PL')
$global:wzorce = @(); Recznie @('DE999999999', 't', 't', '1', '100', '3', '', '', 'TAK')
Sprawdz 'brak wzorca: faktura jest, bez zlego PDF i z uwaga' ($global:zapisane.Count -eq 1 -and -not (Test-Path "$global:prac/Faktura FS-1-12-2026.pdf") -and $global:ekran -match 'znaleziony 0 razy')
$global:wzorce = @(, @(17, 'FS Standard Euro (1)')); $global:odp = @('FS 74/12/2026', 't'); $global:zapisane = @(); $global:ekran = (. "$global:prac/faktury.ps1" -Pdf 6>&1 | Out-String)
Sprawdz 'PDF gotowej faktury, bez nowej' ($global:zapisane.Count -eq 0 -and (Get-Content "$global:prac/Faktura FS-74-12-2026.pdf" -Raw) -match 'wzorzec-17')
Sprawdz 'dobry wzorzec = bez prob' (-not (Test-Path "$global:prac/proba-1-nr-17.pdf"))
$global:wzorce = @(, @(17, 'FS standard EURO (1)', 33)); $global:odp = @('FS 74/12/2026', 'n'); $global:zapisane = @(); $global:ekran = (. "$global:prac/faktury.ps1" -Pdf 6>&1 | Out-String)
Sprawdz 'zly wzorzec: proby dla kazdego numeru i opis, bez nowej faktury' ($global:zapisane.Count -eq 0 -and (Test-Path "$global:prac/proba-1-nr-17.pdf") -and (Get-Content "$global:prac/proba-2-nr-33.pdf" -Raw) -match 'wzorzec-33' -and (Get-Content "$global:prac/wzorzec-opis.txt" -Raw) -match 'kol2 = 33')
$global:polZle = 1; $global:pytan = 0; $global:odp = @('FS 74/12/2026', 't'); $global:ekran = (. "$global:prac/faktury.ps1" -Pdf 6>&1 | Out-String)
Sprawdz 'drugi sposob odczytu bazy, gdy pierwszy zawodzi' ($global:ekran -match 'nr 17')
$global:polZle = 2; Remove-Item "$global:prac/wzorzec-opis.txt"; $global:odp = @('FS 74/12/2026'); $global:ekran = (. "$global:prac/faktury.ps1" -Pdf 6>&1 | Out-String)
Sprawdz 'baza nie odpowiada: opis powstaje i mowi dlaczego' ((Get-Content "$global:prac/wzorzec-opis.txt" -Raw) -match 'sposob 1: .*zle argumenty.*sposob 3')
Remove-Item "$global:prac/wzorzec-opis.txt"; Recznie @('DE999999999', 't', 't', '1', '100', '3', '', '', 'TAK')
Sprawdz 'reczna: gdy PDF zawiedzie, opis powstaje od razu' ($global:zapisane.Count -eq 1 -and $global:ekran -match 'nie udalo sie zrobic PDF: odczyt bazy' -and (Test-Path "$global:prac/wzorzec-opis.txt")); $global:polZle = 0
$global:proc = @(); $global:procPo = @(500); $global:zakonczone = 0; $global:odp = @('FS 74/12/2026', 't'); . "$global:prac/faktury.ps1" -Pdf 6>&1 | Out-Null
Sprawdz 'zamyka Subiekta, ktorego sam uruchomil' ($global:zakonczone -eq 1)
$global:proc = @(400); $global:procPo = @(); $global:zakonczone = 0; $global:odp = @('FS 74/12/2026', 't'); . "$global:prac/faktury.ps1" -Pdf 6>&1 | Out-Null
Sprawdz 'nie zamyka Subiekta biura' ($global:zakonczone -eq 0)
Sprawdz 'certyfikat: przyjmuje tylko ten wpisany' ([ProtrimaCert]::Odcisk.Length -eq 64 -and -not [ProtrimaCert]::Sprawdz($null, $null, $null, 'None'))
$c = [Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=obcy', [Security.Cryptography.RSA]::Create(2048), 'SHA256', [Security.Cryptography.RSASignaturePadding]::Pkcs1).CreateSelfSigned([DateTimeOffset]::Now, [DateTimeOffset]::Now.AddDays(1))
$przed = [ProtrimaCert]::Sprawdz($null, $c, $null, 'None'); [ProtrimaCert]::Odcisk = $c.GetCertHashString('SHA256')
Sprawdz 'certyfikat: obcy odrzucony, znany przyjety' (-not $przed -and [ProtrimaCert]::Sprawdz($null, $c, $null, 'RemoteCertificateChainErrors'))
Bieg (Zlecenie @{ gotowka = $true; termin_dni = 0 }); $d = $global:zapisane[0]
Sprawdz 'gotowka: cala kwota gotowka, nic na termin' ($global:zapisane.Count -eq 1 -and $d.PlatnoscGotowkaKwota -eq 980 -and $d.PlatnoscKredytKwota -eq 0 -and $global:odebrane[0].c.termin -eq [datetime]::Now.ToString('yyyy-MM-dd'))
Bieg (Zlecenie @{ termin_dni = 21 }); $d = $global:zapisane[0]
Sprawdz 'termin z PROTRIMY: 21 dni' ($d.PlatnoscGotowkaKwota -eq 0 -and $d.PlatnoscKredytKwota -eq 980 -and $d.PlatnoscKredytTermin -eq [datetime]::Today.AddDays(21))
Sprawdz 'program mowi PROTRIMIE, ze umie gotowke' ($global:zglosil.gotowka -eq $true)
# Praca w tle: uruchamia i pilnuje jej PROTRIMA (-Rodzic = numer jej procesu).
function BiegTlo($z, $obiegi = 1, $rodzic = $PID) {
  $global:kolejka = $z; $global:odebrane = @(); $global:zapisane = @(); $global:zakonczone = 0; $global:uruchomiono = 0
  $global:ekran = (. "$global:prac/faktury.ps1" -Rodzic $rodzic -MaksObiegow $obiegi 6>&1 | Out-String) }
$global:proc = @(); $global:procPo = @(); $global:startuje = 500; BiegTlo $null 3
Sprawdz 'w tle: bez zlecenia nie otwiera Subiekta' ($global:uruchomiono -eq 0)
$global:proc = @(400); $global:startuje = $null; BiegTlo $null 3
Sprawdz 'w tle: biuro ma otwartego Subiekta, start PROTRIMY nie otwiera kolejnego' ($global:uruchomiono -eq 0 -and $global:zakonczone -eq 0)
$global:proc = @(); $global:procPo = @(); $global:startuje = 500; BiegTlo (Zlecenie @{}) 2
Sprawdz 'w tle: zlecenie samo otwiera Subiekta i faktura powstaje' ($global:uruchomiono -eq 1 -and $global:zapisane.Count -eq 1 -and $global:odebrane[0].uri -match 'z1/wynik' -and $global:zakonczone -eq 1)
$global:proc = @(); $global:krok = 0; $global:poSpaniu = { $global:krok++; if ($global:krok -eq 1) { $global:proc = @(); $global:startuje = 600; $global:kolejka = Zlecenie @{ id = 'z2' } } }
BiegTlo (Zlecenie @{}) 2; $global:poSpaniu = $null
Sprawdz 'w tle: biuro zamknelo Subiekta, zlecenie otwiera go na nowo' ($global:uruchomiono -eq 2 -and $global:zapisane.Count -eq 2)
$global:proc = @(); $global:startuje = 500; $global:wolny = $true; BiegTlo (Zlecenie @{}) 1; $global:wolny = $false
Sprawdz 'w tle: zbyt dlugie logowanie = faktura nie powstaje' ($global:zapisane.Count -eq 0 -and $global:odebrane[0].uri -match 'z1/blad' -and -not $global:odebrane[0].c.mogla_powstac)
$global:proc = @(); $global:procPo = @(); $global:startuje = 500; BiegTlo (Zlecenie @{}) 5 999999
Sprawdz 'w tle: PROTRIMA zamknieta = program konczy prace i nie bierze zlecen' ($global:zapisane.Count -eq 0 -and $global:kolejka)
# PROTRIMA zamknieta po fakturze i otwarta ponownie: ten sam zalogowany Subiekt, bez nowego logowania.
function Protrima { Start-Process sleep 300 -PassThru }
function Zamknij-Protrime($p) { $p.Kill(); $p.WaitForExit() }
$spanie = {
  $global:krok++
  if ($global:krok -eq 1) { Zamknij-Protrime $global:p1 }
  if ($global:krok -eq 3) { $global:zakonczonePrzed = $global:zakonczone; $global:p2 = Protrima; Set-Content "$global:prac/rodzic.txt" $global:p2.Id; if ($global:nowaWersja) { Add-Content "$global:prac/faktury.ps1" '# nowa' } else { $global:kolejka = Zlecenie @{ id = 'z2' } } } }
$program = Get-Content "$global:prac/faktury.ps1" -Raw
foreach ($nowa in $false, $true) {
  $global:proc = @(); $global:startuje = 500; $global:krok = 0; $global:nowaWersja = $nowa; $global:p1 = Protrima; $global:poSpaniu = $spanie
  BiegTlo (Zlecenie @{}) 4 $global:p1.Id; $global:poSpaniu = $null; Zamknij-Protrime $global:p2
  if ($nowa) { Sprawdz 'w tle: po aktualizacji stary program oddaje miejsce i zamyka Subiekta' ($global:uruchomiono -eq 1 -and $global:zapisane.Count -eq 1 -and $global:zakonczone -eq 1) }
  else { Sprawdz 'w tle: ponowne otwarcie PROTRIMY = ta sama sesja Subiekta, druga faktura bez logowania' ($global:uruchomiono -eq 1 -and $global:zapisane.Count -eq 2 -and $global:zakonczonePrzed -eq 0 -and $global:zakonczone -eq 1) }
}
Set-Content "$global:prac/faktury.ps1" $program -NoNewline
$global:proc = @(); $global:krok = 0; $global:p1 = Protrima; $global:poSpaniu = { $global:krok++; if ($global:krok -eq 1) { Zamknij-Protrime $global:p1 }; if ($global:krok -eq 3) { $global:przesun += 601 } }
BiegTlo (Zlecenie @{}) 9 $global:p1.Id; $global:poSpaniu = $null; $global:przesun = 0
Sprawdz 'w tle: nikt nie otworzyl PROTRIMY przez 10 godzin = Subiekt zamkniety' ($global:zapisane.Count -eq 1 -and $global:zakonczone -eq 1 -and $global:krok -lt 6)
$global:startuje = $null; $global:proc = @(400); $global:procPo = @()
$ust = Get-Content "$global:prac/ustawienia.json" -Raw; '{"adres":"https://przyklad.test/"}' | Set-Content "$global:prac/ustawienia.json"; BiegTlo $null 1
Sprawdz 'w tle: bez kodu konczy sie, o nic nie pyta' ($global:ekran -match 'Brak kodu')
$ust | Set-Content "$global:prac/ustawienia.json"
$global:dobryKod = 'nowy'; $global:poBledzie = '{"adres":"https://przyklad.test/","kod":"nowy"}'; BiegTlo $null 4; $global:dobryKod = $null
Sprawdz 'w tle: nowy kod z PROTRIMY przejmuje bez restartu i go nie kasuje' ($global:ostatniKod -eq 'nowy' -and (Get-Content "$global:prac/ustawienia.json" -Raw | ConvertFrom-Json).kod -eq 'nowy')
$global:zlyKod = $true; Bieg $null 3; Sprawdz 'zly kod: program prosi o nowy' (-not (Get-Content "$global:prac/ustawienia.json" -Raw | ConvertFrom-Json).kod)
# Kwoty faktur, ktore biuro wystawilo w Subiekcie samo.
$global:dobryKod = $null; $global:zlyKod = $false; $ust | Set-Content "$global:prac/ustawienia.json"
$global:kartoteka = @{ 'DE999999999' = 'DE 999-999-999' }; $global:proc = @(400)
$pyt = @([pscustomobject]@{ id = 'd1'; numery = @('FS 074/12/2026', 'FS 74/12/2026') }, [pscustomobject]@{ id = 'd2'; numery = @('FS 9/12/2026') })
$global:startuje = 500; $global:proc = @(); $global:procPo = @(); $global:otworz = $true; $global:pytania = $pyt; BiegTlo $null 2; $a, $b = $global:odebrane
Sprawdz 'kwota z Subiekta: kwota, waluta, NIP i termin' ($a.uri -match 'd1/kwota$' -and $a.c.jest -and $a.c.brutto -eq '2500.5' -and $a.c.waluta -eq 'EUR' -and $a.c.nip -match '999-999' -and $a.c.termin -eq '2026-12-29')
Sprawdz 'kwota: faktury nie ma, nic nie wystawia i niczego nie zapisuje' ($b.uri -match 'd2/kwota$' -and -not $b.c.jest -and $global:zapisane.Count -eq 0)
Sprawdz 'mowi PROTRIMIE, ze Subiekt jest otwarty' ($global:zglosil.kwoty -eq $true)
$global:proc = @(); $global:otworz = $true; $global:innyNumer = $true; $global:pytania = @($pyt[0]); BiegTlo $null 2; $global:innyNumer = $false
Sprawdz 'kwota: podobny numer to nie ten numer' ($global:odebrane.Count -eq 1 -and -not $global:odebrane[0].c.jest)
$global:proc = @(); $global:procPo = @(); $global:startuje = 500; BiegTlo $null 2
Sprawdz 'bez prosby biura nie otwiera Subiekta po kwoty' ($global:uruchomiono -eq 0 -and $global:zglosil.kwoty -eq $false)
$global:proc = @(); $global:startuje = 500; $global:otworz = $true; BiegTlo $null 3
Sprawdz 'prosba biura otwiera Subiekta raz' ($global:uruchomiono -eq 1 -and $global:zglosil.kwoty -eq $true)
# PDF na drukarce etykiet (29.12.2026): Subiekt uklada strone wedlug drukarki domyslnej Windows.
function Tresc($o) { return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($o.c.pdf)) }
$global:startuje = $null; $global:proc = @(400); $global:drukowano = @(); Bieg (Zlecenie @{ waluta = 'EUR' })
Sprawdz 'dobra drukarka: jeden wydruk, domyslnej nie rusza' (($global:drukowano -join ',') -eq 'biuro' -and $global:drukarka -eq 'biuro')
$global:drukarka = 'Zebra'; $global:drukowano = @(); Bieg (Zlecenie @{ waluta = 'EUR' })
Sprawdz 'domyslna Zebra: PDF powstaje na A4, a Zebra zostaje domyslna' (($global:drukowano -join ',') -eq 'Zebra,Microsoft Print to PDF' -and (Tresc $global:odebrane[0]) -match '595 841 \] endobj /MediaBox' -and $global:drukarka -eq 'Zebra' -and $global:zapisane.Count -eq 1)
$bylo = $env:APPDATA; $env:APPDATA = "$global:prac/appdata"; New-Item -ItemType Directory -Force "$env:APPDATA/KebabMES" | Out-Null
'{"dokumenty":{"etykiety":{"drukarka":"Zebra"},"wz":{"drukarka":"biuro"}}}' | Set-Content "$env:APPDATA/KebabMES/druk.json"
$global:drukowano = @(); Bieg (Zlecenie @{ waluta = 'EUR' })
Sprawdz 'najpierw drukarka, na ktorej biuro drukuje WZ' (($global:drukowano -join ',') -eq 'Zebra,biuro' -and $global:drukarka -eq 'Zebra'); $env:APPDATA = $bylo
$global:etykiety = @('Zebra', 'Microsoft Print to PDF'); Bieg (Zlecenie @{ waluta = 'EUR' }); $o = $global:odebrane[0]
Sprawdz 'zadna drukarka nie daje A4: numer wraca, zlego PDF nie ma' ($o.c.numer -and -not $o.c.pdf -and $o.c.uwaga -match 'Zebra' -and $global:drukarka -eq 'Zebra'); $global:etykiety = @('Zebra')
$global:bezZmiany = $true; Bieg (Zlecenie @{ waluta = 'EUR' }); Sprawdz 'Windows nie pozwala zmienic drukarki: numer i tak wraca' ($global:odebrane[0].c.numer -and -not $global:odebrane[0].c.pdf); $global:bezZmiany = $false
$global:proc = @(); $global:procPo = @(); $global:startuje = 500; $global:pdfy = @([pscustomobject]@{ id = 'f1'; numer = 'FS 74/12/2026'; waluta = 'EUR' }, [pscustomobject]@{ id = 'f2'; numer = 'FS 9/12/2026'; waluta = 'EUR' }); BiegTlo $null 2; $a, $b = $global:odebrane
Sprawdz 'PDF ponownie: dobry plik wraca, nowej faktury nie ma' ($a.uri -match 'f1/pdf$' -and (Tresc $a) -match 'wzorzec-17' -and $a.c.numer -eq 'FS 74/12/2026' -and $global:zapisane.Count -eq 0 -and $global:uruchomiono -eq 1)
Sprawdz 'PDF ponownie: faktury nie ma w Subiekcie' ($b.uri -match 'f2/pdf$' -and -not $b.c.pdf -and $b.c.uwaga -match 'nie ma'); Sprawdz 'program mowi, ze umie PDF ponownie' ($global:zglosil.pdfy -eq $true)
Write-Host "razem: $script:ile"; if ($global:zle) { exit 1 }
