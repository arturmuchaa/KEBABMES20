//! Strony JPEG ze skanera → jeden PDF. Obrazy wchodzą bez ponownego
//! kompresowania, więc rozpoznawanie dostaje dokładnie to, co zeskanowano.

use super::{Blad, Wynik};

/// (szerokość, wysokość, liczba składowych koloru) z nagłówka JPEG.
pub fn wymiary(j: &[u8]) -> Option<(u32, u32, u8)> {
    if j.len() < 4 || j[0] != 0xFF || j[1] != 0xD8 {
        return None;
    }
    let mut i = 2;
    while i + 4 <= j.len() {
        if j[i] != 0xFF {
            i += 1;
            continue;
        }
        let m = j[i + 1];
        if m == 0xFF {
            i += 1;
            continue;
        }
        if m == 0x01 || (0xD0..=0xD8).contains(&m) {
            i += 2;
            continue;
        }
        if m == 0xD9 || m == 0xDA {
            return None;
        }
        let dl = u16::from_be_bytes([j[i + 2], j[i + 3]]) as usize;
        // SOF0–SOF15 bez DHT (C4), JPG (C8) i DAC (CC).
        if (0xC0..=0xCF).contains(&m) && ![0xC4, 0xC8, 0xCC].contains(&m) {
            let s = j.get(i + 4..i + 10)?;
            let (w, h) = (u16::from_be_bytes([s[3], s[4]]) as u32, u16::from_be_bytes([s[1], s[2]]) as u32);
            return (w > 0 && h > 0).then_some((w, h, s[5]));
        }
        if dl < 2 {
            return None;
        }
        i += 2 + dl;
    }
    None
}

pub fn z_jpegow(strony: &[Vec<u8>], dpi: u32) -> Wynik<Vec<u8>> {
    if strony.is_empty() {
        return Err(Blad::nowy("pusty_skan", "Skaner nie przysłał żadnej strony."));
    }
    let dpi = dpi.max(1) as f32;
    let mut out: Vec<u8> = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec();
    let mut miejsca: Vec<usize> = Vec::new();
    let dzieci: Vec<String> = (0..strony.len()).map(|i| format!("{} 0 R", 3 + i * 3)).collect();
    let obiekt = |out: &mut Vec<u8>, miejsca: &mut Vec<usize>, tresc: &[u8]| {
        miejsca.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n", miejsca.len()).as_bytes());
        out.extend_from_slice(tresc);
        out.extend_from_slice(b"\nendobj\n");
    };
    obiekt(&mut out, &mut miejsca, b"<< /Type /Catalog /Pages 2 0 R >>");
    obiekt(&mut out, &mut miejsca,
        format!("<< /Type /Pages /Kids [{}] /Count {} >>", dzieci.join(" "), strony.len()).as_bytes());
    for (i, j) in strony.iter().enumerate() {
        let (w, h, skl) = wymiary(j).ok_or_else(|| Blad::nowy("zly_obraz", format!("Strona {} przyszła uszkodzona. Zeskanuj jeszcze raz.", i + 1)))?;
        let kolor = match skl {
            1 => "/DeviceGray",
            3 => "/DeviceRGB",
            _ => return Err(Blad::nowy("zly_obraz", "Skaner przysłał obraz w nieobsługiwanym formacie kolorów.")),
        };
        let (pw, ph) = (w as f32 * 72.0 / dpi, h as f32 * 72.0 / dpi);
        let nr = 3 + i * 3;
        obiekt(&mut out, &mut miejsca, format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {pw:.2} {ph:.2}] /Resources << /XObject << /S {} 0 R >> >> /Contents {} 0 R >>",
            nr + 2, nr + 1).as_bytes());
        let rysuj = format!("q {pw:.2} 0 0 {ph:.2} 0 0 cm /S Do Q");
        obiekt(&mut out, &mut miejsca, format!("<< /Length {} >>\nstream\n{rysuj}\nendstream", rysuj.len()).as_bytes());
        let mut obraz = format!(
            "<< /Type /XObject /Subtype /Image /Width {w} /Height {h} /ColorSpace {kolor} /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
            j.len()).into_bytes();
        obraz.extend_from_slice(j);
        obraz.extend_from_slice(b"\nendstream");
        obiekt(&mut out, &mut miejsca, &obraz);
    }
    let xref = out.len();
    out.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", miejsca.len() + 1).as_bytes());
    for m in &miejsca {
        out.extend_from_slice(format!("{m:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n", miejsca.len() + 1).as_bytes());
    Ok(out)
}
