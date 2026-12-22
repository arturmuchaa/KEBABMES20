# PROTRIMA - odczyt jednej faktury z Subiekta GT. TYLKO ODCZYT: niczego nie dodaje, nie zmienia i nie wysyla.
$ErrorActionPreference = 'Stop'
$plik = Join-Path ([Environment]::GetFolderPath('Desktop')) 'subiekt-odczyt.txt'
$linie = New-Object System.Collections.ArrayList
function Pisz([string]$t) { [void]$linie.Add($t) }
function Pola([string]$tytul, $obiekt) {
    Pisz ''
    Pisz "=== $tytul ==="
    if ($null -eq $obiekt) { Pisz '(brak)'; return }
    foreach ($c in (Get-Member -InputObject $obiekt)) {
        if ($c.MemberType -eq 'Property') {
            try { $w = [string]$obiekt.($c.Name) } catch { $w = '(nie do odczytu)' }
            Pisz ("{0} = {1}    [{2}]" -f $c.Name, $w, $c.Definition)
        } elseif ($c.MemberType -match 'Method|ParameterizedProperty') {
            Pisz ("{0}    [{1}]" -f $c.Name, $c.Definition)
        }
    }
}
$dok = $null
try {
    Write-Host ''
    Write-Host 'Ten program tylko odczytuje jedna fakture. Niczego nie zmienia i nie wysyla.'
    $numer = Read-Host 'Wpisz pelny numer faktury EUR/WDT dokladnie tak, jak w Subiekcie (np. FS 72/12/2026)'
    Write-Host 'Uruchamiam Subiekta. Jesli pokaze sie okno logowania, zaloguj sie jak zwykle.'
    $gt = New-Object -ComObject 'InsERT.GT'
    $gt.Produkt = 1
    $sub = $gt.Uruchom(0, 0)
    Pola 'SUBIEKT: DOKUMENTY (MENEDZER)' $sub.SuDokumentyManager
    if (-not $sub.SuDokumentyManager.Istnieje($numer)) { throw "Subiekt nie widzi dokumentu o numerze: $numer" }
    $dok = $sub.SuDokumentyManager.Wczytaj($numer)
    Pola 'FAKTURA' $dok
    Pola 'LISTA POZYCJI' $dok.Pozycje
    try { $poz = $dok.Pozycje.Element(1) } catch { $poz = $null }
    Pola 'PIERWSZA POZYCJA' $poz
    Write-Host 'Gotowe.'
} catch {
    Pisz ''
    Pisz ('BLAD: ' + $_.Exception.Message)
    Write-Host ('BLAD: ' + $_.Exception.Message) -ForegroundColor Red
} finally {
    if ($null -ne $dok) { try { $dok.Zamknij() } catch { } }
    $linie | Out-File -FilePath $plik -Encoding UTF8
    Write-Host "Wynik zapisany na pulpicie: $plik"
}
