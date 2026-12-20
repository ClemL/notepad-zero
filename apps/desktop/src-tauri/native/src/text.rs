//! Encoding detection/conversion for files touched by Find/Replace in Files.
//! Mirrors `packages/core/src/text/encoding.ts` so both builds treat files the same way.

use encoding_rs::{UTF_16BE, UTF_16LE, WINDOWS_1252};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Encoding {
    #[serde(rename = "utf-8")]
    Utf8,
    #[serde(rename = "utf-8-bom")]
    Utf8Bom,
    #[serde(rename = "utf-16le")]
    Utf16Le,
    #[serde(rename = "utf-16be")]
    Utf16Be,
    #[serde(rename = "windows-1252")]
    Windows1252,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Eol {
    #[serde(rename = "CRLF")]
    Crlf,
    #[serde(rename = "LF")]
    Lf,
}

pub fn detect_encoding(b: &[u8]) -> Encoding {
    if b.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Encoding::Utf8Bom;
    }
    if b.starts_with(&[0xFF, 0xFE]) {
        return Encoding::Utf16Le;
    }
    if b.starts_with(&[0xFE, 0xFF]) {
        return Encoding::Utf16Be;
    }
    let sample = b.len().min(4096) & !1;
    if sample >= 4 {
        let (mut even, mut odd) = (0usize, 0usize);
        for i in (0..sample).step_by(2) {
            if b[i] == 0 {
                even += 1;
            }
            if b[i + 1] == 0 {
                odd += 1;
            }
        }
        let pairs = (sample / 2) as f64;
        if odd as f64 / pairs > 0.4 && (even as f64 / pairs) < 0.05 {
            return Encoding::Utf16Le;
        }
        if even as f64 / pairs > 0.4 && (odd as f64 / pairs) < 0.05 {
            return Encoding::Utf16Be;
        }
    }
    if std::str::from_utf8(b).is_ok() {
        Encoding::Utf8
    } else {
        Encoding::Windows1252
    }
}

/// Binary heuristic: NUL in the first 8 KB, unless the file is UTF-16.
pub fn looks_binary(b: &[u8]) -> bool {
    if b.starts_with(&[0xFF, 0xFE]) || b.starts_with(&[0xFE, 0xFF]) {
        return false;
    }
    let n = b.len().min(8192);
    if b[..n].contains(&0) {
        return !matches!(detect_encoding(b), Encoding::Utf16Le | Encoding::Utf16Be);
    }
    false
}

pub fn decode(b: &[u8], enc: Encoding) -> String {
    match enc {
        Encoding::Utf8 | Encoding::Utf8Bom => {
            let body = b.strip_prefix(&[0xEF, 0xBB, 0xBF][..]).unwrap_or(b);
            String::from_utf8_lossy(body).into_owned()
        }
        Encoding::Utf16Le => UTF_16LE.decode_with_bom_removal(b).0.into_owned(),
        Encoding::Utf16Be => UTF_16BE.decode_with_bom_removal(b).0.into_owned(),
        Encoding::Windows1252 => WINDOWS_1252.decode_without_bom_handling(b).0.into_owned(),
    }
}

pub fn encode(text: &str, enc: Encoding) -> Result<Vec<u8>, String> {
    Ok(match enc {
        Encoding::Utf8 => text.as_bytes().to_vec(),
        Encoding::Utf8Bom => {
            let mut v = vec![0xEF, 0xBB, 0xBF];
            v.extend_from_slice(text.as_bytes());
            v
        }
        Encoding::Utf16Le | Encoding::Utf16Be => {
            let le = enc == Encoding::Utf16Le;
            let mut v = if le { vec![0xFF, 0xFE] } else { vec![0xFE, 0xFF] };
            for u in text.encode_utf16() {
                let [a, b] = if le { u.to_le_bytes() } else { u.to_be_bytes() };
                v.push(a);
                v.push(b);
            }
            v
        }
        Encoding::Windows1252 => {
            let (bytes, _, had_errors) = WINDOWS_1252.encode(text);
            if had_errors {
                return Err("text contains characters that Windows-1252 cannot represent".into());
            }
            bytes.into_owned()
        }
    })
}

pub fn detect_eol(text: &str) -> Eol {
    let (mut crlf, mut lf) = (0usize, 0usize);
    let bytes = text.as_bytes();
    for (i, &c) in bytes.iter().enumerate().take(1_000_000) {
        if c == b'\n' {
            if i > 0 && bytes[i - 1] == b'\r' {
                crlf += 1;
            } else {
                lf += 1;
            }
        }
    }
    if crlf == 0 && lf == 0 {
        return Eol::Crlf;
    }
    if crlf >= lf {
        Eol::Crlf
    } else {
        Eol::Lf
    }
}

pub fn to_lf(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

pub fn with_eol(lf_text: &str, eol: Eol) -> String {
    match eol {
        Eol::Lf => lf_text.to_string(),
        Eol::Crlf => lf_text.replace('\n', "\r\n"),
    }
}

/// A decoded text file: LF-normalized text plus what is needed to write it back unchanged.
pub struct TextFile {
    pub text: String,
    pub encoding: Encoding,
    pub eol: Eol,
}

pub fn decode_file(b: &[u8]) -> TextFile {
    let encoding = detect_encoding(b);
    let raw = decode(b, encoding);
    let eol = detect_eol(&raw);
    TextFile { text: to_lf(&raw), encoding, eol }
}

pub fn encode_file(lf_text: &str, encoding: Encoding, eol: Eol) -> Result<Vec<u8>, String> {
    encode(&with_eol(lf_text, eol), encoding)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_all_encodings() {
        let s = "Caf\u{e9} \u{20ac} 100 \u{2014} na\u{ef}ve";
        for enc in [Encoding::Utf8, Encoding::Utf8Bom, Encoding::Utf16Le, Encoding::Utf16Be, Encoding::Windows1252] {
            let b = encode(s, enc).unwrap();
            assert_eq!(detect_encoding(&b), enc, "{enc:?}");
            assert_eq!(decode(&b, enc), s);
        }
    }

    #[test]
    fn detects_eol_and_binary() {
        assert_eq!(detect_eol("a\r\nb\r\n"), Eol::Crlf);
        assert_eq!(detect_eol("a\nb\n"), Eol::Lf);
        assert!(looks_binary(&[0x4D, 0x5A, 0x00, 0x01, 0x02, 0x03, 0x00, 0x00, 0xFF, 0x13]));
        assert!(!looks_binary(&encode("hello", Encoding::Utf16Le).unwrap()));
    }

    #[test]
    fn preserves_file_format() {
        let bytes = encode("x\r\ny\r\n", Encoding::Utf8Bom).unwrap();
        let f = decode_file(&bytes);
        assert_eq!(f.text, "x\ny\n");
        assert_eq!(encode_file(&f.text, f.encoding, f.eol).unwrap(), bytes);
    }
}
