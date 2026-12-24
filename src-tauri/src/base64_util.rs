//! Minimal, dependency-free RFC 4648 base64 encoder & decoder.
//! Used to send compressed board slide images (WebP/PNG) to the WebView and to
//! persist Android-imported `.snote` archives cleanly into `<app_data>/library/`.

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Encodes arbitrary bytes into a standard padded Base64 string.
pub fn encode_base64(input: &[u8]) -> String {
    if input.is_empty() {
        return String::new();
    }

    let capacity = input.len().div_ceil(3) * 4;
    let mut output = String::with_capacity(capacity);

    let mut chunks = input.chunks_exact(3);
    for chunk in &mut chunks {
        let n = ((chunk[0] as u32) << 16) | ((chunk[1] as u32) << 8) | (chunk[2] as u32);
        output.push(ALPHABET[((n >> 18) & 0x3F) as usize] as char);
        output.push(ALPHABET[((n >> 12) & 0x3F) as usize] as char);
        output.push(ALPHABET[((n >> 6) & 0x3F) as usize] as char);
        output.push(ALPHABET[(n & 0x3F) as usize] as char);
    }

    match chunks.remainder() {
        [b0] => {
            let n = (*b0 as u32) << 16;
            output.push(ALPHABET[((n >> 18) & 0x3F) as usize] as char);
            output.push(ALPHABET[((n >> 12) & 0x3F) as usize] as char);
            output.push('=');
            output.push('=');
        }
        [b0, b1] => {
            let n = ((*b0 as u32) << 16) | ((*b1 as u32) << 8);
            output.push(ALPHABET[((n >> 18) & 0x3F) as usize] as char);
            output.push(ALPHABET[((n >> 12) & 0x3F) as usize] as char);
            output.push(ALPHABET[((n >> 6) & 0x3F) as usize] as char);
            output.push('=');
        }
        _ => {}
    }

    output
}

fn decode_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' | b'-' => Some(62),
        b'/' | b'_' => Some(63),
        _ => None,
    }
}

/// Decodes a standard (or URL-safe) Base64 string into raw bytes.
pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut clean: Vec<u8> = Vec::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_whitespace() {
            continue;
        }
        clean.push(b);
    }
    if clean.is_empty() {
        return Ok(Vec::new());
    }
    if clean.len() % 4 != 0 {
        return Err("Invalid Base64 length.".to_string());
    }

    let mut out = Vec::with_capacity((clean.len() / 4) * 3);
    for quad in clean.chunks_exact(4) {
        let v0 = decode_val(quad[0]).ok_or_else(|| "Invalid Base64 byte.".to_string())?;
        let v1 = decode_val(quad[1]).ok_or_else(|| "Invalid Base64 byte.".to_string())?;
        out.push((v0 << 2) | (v1 >> 4));

        if quad[2] != b'=' {
            let v2 = decode_val(quad[2]).ok_or_else(|| "Invalid Base64 byte.".to_string())?;
            out.push((v1 << 4) | (v2 >> 2));
            if quad[3] != b'=' {
                let v3 = decode_val(quad[3]).ok_or_else(|| "Invalid Base64 byte.".to_string())?;
                out.push((v2 << 6) | v3);
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::{decode_base64, encode_base64};

    #[test]
    fn encodes_and_decodes_rfc4648_vectors() {
        for (raw, enc) in [
            (b"".as_slice(), ""),
            (b"f".as_slice(), "Zg=="),
            (b"fo".as_slice(), "Zm8="),
            (b"foo".as_slice(), "Zm9v"),
            (b"foob".as_slice(), "Zm9vYg=="),
            (b"fooba".as_slice(), "Zm9vYmE="),
            (b"foobar".as_slice(), "Zm9vYmFy"),
        ] {
            assert_eq!(encode_base64(raw), enc);
            assert_eq!(decode_base64(enc).unwrap(), raw);
        }
    }
}
