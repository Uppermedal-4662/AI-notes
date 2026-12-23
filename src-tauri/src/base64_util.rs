//! Minimal, dependency-free RFC 4648 base64 encoder.
//! Used to send compressed board slide images (WebP/PNG) from `.snote` ZIP
//! archives straight to the WebView as data URLs without extra crate bloat.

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

#[cfg(test)]
mod tests {
    use super::encode_base64;

    #[test]
    fn encodes_rfc4648_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foob"), "Zm9vYg==");
        assert_eq!(encode_base64(b"fooba"), "Zm9vYmE=");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }
}
