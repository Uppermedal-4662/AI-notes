//! Zero-dependency pure-Rust multi-page PDF 1.4 generator for `.snote` `fallback.pdf`.
//!
//! Ensures every Smart and Personal `.snote` ZIP includes a readable static PDF
//! emergency backup without requiring Chromium, WeasyPrint, or C libraries.

/// Escapes special characters for PDF literal strings `( ... )`.
fn escape_pdf_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let ascii = if ch.is_ascii() && !ch.is_control() { ch } else { ' ' };
        match ascii {
            '\\' => out.push_str("\\\\"),
            '(' => out.push_str("\\("),
            ')' => out.push_str("\\)"),
            _ => out.push(ascii),
        }
    }
    out
}

/// Word-wraps a single paragraph into lines of at most `max_chars` characters.
fn wrap_line(text: &str, max_chars: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    for word in text.split_whitespace() {
        if current.is_empty() {
            if word.len() > max_chars {
                out.push(word.chars().take(max_chars).collect());
            } else {
                current.push_str(word);
            }
        } else if current.len() + 1 + word.len() <= max_chars {
            current.push(' ');
            current.push_str(word);
        } else {
            out.push(std::mem::take(&mut current));
            current.push_str(word);
        }
    }
    if !current.is_empty() {
        out.push(current);
    }
    if out.is_empty() {
        out.push(String::new());
    }
    out
}

/// Renders a multi-page A4 PDF (595x842 pt) from title, metadata subtitle, and body lines.
pub fn generate_fallback_pdf(title: &str, subtitle: &str, body_lines: &[String]) -> Vec<u8> {
    let mut wrapped: Vec<(bool, String)> = Vec::new();
    for line in wrap_line(title, 68) {
        wrapped.push((true, line));
    }
    for line in wrap_line(subtitle, 84) {
        wrapped.push((false, line));
    }
    wrapped.push((false, "--------------------------------------------------------------------------------".to_string()));

    for raw in body_lines {
        let is_heading = raw.starts_with("## ") || raw.starts_with("# ");
        let clean = raw.trim_start_matches('#').trim();
        let limit = if is_heading { 72 } else { 86 };
        for w in wrap_line(clean, limit) {
            wrapped.push((is_heading, w));
        }
    }

    // Paginate at ~48 lines per A4 page.
    let lines_per_page = 48usize;
    let page_chunks: Vec<&[(bool, String)]> = if wrapped.is_empty() {
        vec![&[]]
    } else {
        wrapped.chunks(lines_per_page).collect()
    };

    // Object numbering:
    // 1 = Catalog, 2 = Pages, 3 = Regular Font (F1), 4 = Bold Font (F2)
    // For each page i: page_obj = 5 + i*2, content_obj = 6 + i*2
    let mut objects: Vec<Vec<u8>> = Vec::new();
    let page_count = page_chunks.len();

    let mut kids_refs = Vec::with_capacity(page_count);
    for i in 0..page_count {
        kids_refs.push(format!("{} 0 R", 5 + i * 2));
    }

    objects.push(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".to_vec());
    objects.push(
        format!(
            "2 0 obj\n<< /Type /Pages /Kids [{}] /Count {} >>\nendobj\n",
            kids_refs.join(" "),
            page_count
        )
        .into_bytes(),
    );
    objects.push(
        b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n".to_vec(),
    );
    objects.push(
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n".to_vec(),
    );

    for (i, chunk) in page_chunks.iter().enumerate() {
        let page_obj_id = 5 + i * 2;
        let content_obj_id = 6 + i * 2;

        let mut stream = String::new();
        stream.push_str("BT\n");
        let mut y: i32 = 800;
        for (is_bold, text) in *chunk {
            let font = if *is_bold { "/F2 12 Tf" } else { "/F1 10 Tf" };
            let escaped = escape_pdf_text(text);
            stream.push_str(&format!("{font} 42 {y} Td ({escaped}) Tj\n"));
            // Reset text matrix position cleanly using absolute Tm for next line
            stream.push_str("1 0 0 1 0 0 Tm\n");
            y -= if *is_bold { 18 } else { 15 };
        }
        // Footer page number
        stream.push_str(&format!(
            "/F1 9 Tf 42 28 Td (AutoNotes Fallback PDF - Page {} of {}) Tj\nET\n",
            i + 1,
            page_count
        ));

        let stream_bytes = stream.into_bytes();
        let page_obj = format!(
            "{page_obj_id} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents {content_obj_id} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>\nendobj\n"
        );
        let mut content_obj = format!(
            "{content_obj_id} 0 obj\n<< /Length {} >>\nstream\n",
            stream_bytes.len()
        )
        .into_bytes();
        content_obj.extend_from_slice(&stream_bytes);
        content_obj.extend_from_slice(b"\nendstream\nendobj\n");

        objects.push(page_obj.into_bytes());
        objects.push(content_obj);
    }

    let mut pdf = Vec::new();
    pdf.extend_from_slice(b"%PDF-1.4\n");
    let mut offsets = Vec::with_capacity(objects.len() + 1);
    offsets.push(0usize);

    for obj in &objects {
        offsets.push(pdf.len());
        pdf.extend_from_slice(obj);
    }

    let xref_pos = pdf.len();
    pdf.extend_from_slice(format!("xref\n0 {}\n", offsets.len()).as_bytes());
    pdf.extend_from_slice(b"0000000000 65535 f \n");
    for off in &offsets[1..] {
        pdf.extend_from_slice(format!("{off:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            offsets.len(),
            xref_pos
        )
        .as_bytes(),
    );
    pdf
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_multipage_pdf() {
        let lines: Vec<String> = (1..=65)
            .map(|i| format!("Line {i}: Work-Energy Theorem states W_net = delta K."))
            .collect();
        let pdf = generate_fallback_pdf("Physics Class 4", "Teacher A | 2026-12-22", &lines);
        assert!(pdf.starts_with(b"%PDF-1.4\n"));
        let as_str = String::from_utf8_lossy(&pdf);
        assert!(as_str.contains("/Count 2"));
        assert!(as_str.contains("%%EOF"));
    }
}
