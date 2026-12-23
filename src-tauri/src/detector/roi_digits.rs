//! Zero-dependency local digit reader for the bottom/corner slide page-number ROI.
//!
//! Designed for low-RAM PCs and Android without bundling heavy Tesseract C++ binaries:
//! 1. Crops the normalized ROI (`x, y, w, h`) from a captured board frame.
//! 2. Estimates local background luminance from ROI border pixels so it works equally
//!    well on dark boards (white digits) and light boards (dark digits).
//! 3. Segments foreground connected components left-to-right (up to 4 digits: 1..9999).
//! 4. Normalizes each digit bounding box to a 5x7 bitmap and matches against canonical
//!    5x7 numeral templates using Jaccard + Hamming similarity.

use image::DynamicImage;
use serde::{Deserialize, Serialize};

/// Normalized Region-of-Interest rectangle (`0.0..=1.0`) for slide page numbers.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct PageRoi {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Default for PageRoi {
    fn default() -> Self {
        // Default bottom-right corner where most slide decks place page numbers.
        Self {
            x: 0.86,
            y: 0.90,
            w: 0.12,
            h: 0.08,
        }
    }
}

/// Canonical 5x7 bitmap templates for digits '0'..='9' (row-major, 35 bits).
const DIGIT_TEMPLATES: [[u8; 7]; 10] = [
    // 0
    [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
    // 1
    [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
    // 2
    [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
    // 3
    [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
    // 4
    [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
    // 5
    [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
    // 6
    [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110],
    // 7
    [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
    // 8
    [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
    // 9
    [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b01110],
];

/// Attempts to read an integer slide/page number from the specified ROI.
/// Returns `Some((page_number, confidence))` if confident, otherwise `None`.
pub fn read_page_number(img: &DynamicImage, roi: PageRoi) -> Option<(u32, f32)> {
    let gray = img.to_luma8();
    let (iw, ih) = gray.dimensions();
    if iw < 16 || ih < 16 {
        return None;
    }

    let rx = ((roi.x.clamp(0.0, 0.99)) * iw as f32).floor() as u32;
    let ry = ((roi.y.clamp(0.0, 0.99)) * ih as f32).floor() as u32;
    let rw = ((roi.w.clamp(0.01, 1.0)) * iw as f32).round() as u32;
    let rh = ((roi.h.clamp(0.01, 1.0)) * ih as f32).round() as u32;
    let rw = rw.min(iw.saturating_sub(rx));
    let rh = rh.min(ih.saturating_sub(ry));
    if rw < 6 || rh < 7 {
        return None;
    }

    // Estimate background luminance from ROI border pixels.
    let mut border_sum: u64 = 0;
    let mut border_cnt: u64 = 0;
    for x in 0..rw {
        border_sum += gray.get_pixel(rx + x, ry)[0] as u64;
        border_sum += gray.get_pixel(rx + x, ry + rh - 1)[0] as u64;
        border_cnt += 2;
    }
    for y in 1..rh.saturating_sub(1) {
        border_sum += gray.get_pixel(rx, ry + y)[0] as u64;
        border_sum += gray.get_pixel(rx + rw - 1, ry + y)[0] as u64;
        border_cnt += 2;
    }
    let bg_luma = (border_sum / border_cnt.max(1)) as i32;

    // Build foreground mask (pixels differing significantly from border background).
    let mut mask = vec![false; (rw * rh) as usize];
    for y in 0..rh {
        for x in 0..rw {
            let v = gray.get_pixel(rx + x, ry + y)[0] as i32;
            if (v - bg_luma).abs() >= 48 {
                mask[(y * rw + x) as usize] = true;
            }
        }
    }

    // Connected-component labeling (8-connectivity so diagonal strokes stay joined).
    let mut visited = vec![false; mask.len()];
    let mut boxes: Vec<(u32, u32, u32, u32)> = Vec::new();
    let mut stack: Vec<(u32, u32)> = Vec::new();

    for y in 0..rh {
        for x in 0..rw {
            let idx = (y * rw + x) as usize;
            if !mask[idx] || visited[idx] {
                continue;
            }
            visited[idx] = true;
            stack.push((x, y));
            let (mut min_x, mut min_y, mut max_x, mut max_y) = (x, y, x, y);
            let mut area = 0u32;

            while let Some((cx, cy)) = stack.pop() {
                area += 1;
                min_x = min_x.min(cx);
                min_y = min_y.min(cy);
                max_x = max_x.max(cx);
                max_y = max_y.max(cy);

                for dy in -1i32..=1 {
                    for dx in -1i32..=1 {
                        if dx == 0 && dy == 0 {
                            continue;
                        }
                        let nx = cx as i32 + dx;
                        let ny = cy as i32 + dy;
                        if nx >= 0 && nx < rw as i32 && ny >= 0 && ny < rh as i32 {
                            let (ux, uy) = (nx as u32, ny as u32);
                            let nidx = (uy * rw + ux) as usize;
                            if mask[nidx] && !visited[nidx] {
                                visited[nidx] = true;
                                stack.push((ux, uy));
                            }
                        }
                    }
                }
            }

            let bw = max_x - min_x + 1;
            let bh = max_y - min_y + 1;
            // Filter out specks or giant non-digit bars.
            if area >= 5 && bh >= 5 && bh <= rh && bw <= bh * 2 {
                boxes.push((min_x, min_y, max_x, max_y));
            }
        }
    }

    if boxes.is_empty() || boxes.len() > 6 {
        return None;
    }

    // Sort candidate digit blobs left-to-right.
    boxes.sort_by_key(|b| b.0);

    let mut digits = String::new();
    let mut conf_sum = 0.0_f32;
    let mut conf_cnt = 0usize;

    for (x0, y0, x1, y1) in boxes {
        let bw = x1 - x0 + 1;
        let bh = y1 - y0 + 1;
        // Stop at slash '/' separator in "5 / 20" slide counters.
        if let Some((digit, score)) = match_5x7_digit(&mask, rw, x0, y0, bw, bh) {
            if score >= 0.62 {
                digits.push(char::from_digit(digit, 10)?);
                conf_sum += score;
                conf_cnt += 1;
                if digits.len() >= 3 {
                    break;
                }
            } else if !digits.is_empty() {
                // Non-digit separator after leading page number (e.g., '/' in "5/20").
                break;
            }
        }
    }

    if digits.is_empty() || conf_cnt == 0 {
        return None;
    }
    let page_num: u32 = digits.parse().ok()?;
    if page_num == 0 {
        return None;
    }
    Some((page_num, conf_sum / (conf_cnt as f32)))
}

fn match_5x7_digit(
    mask: &[bool],
    stride: u32,
    x0: u32,
    y0: u32,
    bw: u32,
    bh: u32,
) -> Option<(u32, f32)> {
    // Narrow tall vertical bar is almost always '1'.
    if (bw as f32) / (bh as f32) < 0.34 {
        return Some((1, 0.85));
    }

    let mut grid = [0u8; 7];
    for gy in 0..7u32 {
        let sy0 = y0 + (gy * bh) / 7;
        let sy1 = (y0 + ((gy + 1) * bh) / 7).max(sy0 + 1).min(y0 + bh);
        let mut row_bits = 0u8;
        for gx in 0..5u32 {
            let sx0 = x0 + (gx * bw) / 5;
            let sx1 = (x0 + ((gx + 1) * bw) / 5).max(sx0 + 1).min(x0 + bw);
            let mut on = 0u32;
            let mut total = 0u32;
            for sy in sy0..sy1 {
                for sx in sx0..sx1 {
                    total += 1;
                    if mask[(sy * stride + sx) as usize] {
                        on += 1;
                    }
                }
            }
            if on * 2 >= total.max(1) {
                row_bits |= 1 << (4 - gx);
            }
        }
        grid[gy as usize] = row_bits;
    }

    let mut best_digit = 0u32;
    let mut best_score = 0.0_f32;
    for (digit, tpl) in DIGIT_TEMPLATES.iter().enumerate() {
        let mut matches = 0u32;
        let mut inter = 0u32;
        let mut union = 0u32;
        for row in 0..7 {
            let a = grid[row];
            let b = tpl[row];
            let xor = a ^ b;
            matches += 5 - xor.count_ones();
            inter += (a & b).count_ones();
            union += (a | b).count_ones();
        }
        let acc = (matches as f32) / 35.0;
        let jaccard = (inter as f32) / (union.max(1) as f32);
        let score = 0.55 * acc + 0.45 * jaccard;
        if score > best_score {
            best_score = score;
            best_digit = digit as u32;
        }
    }

    Some((best_digit, best_score))
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    fn draw_5x7_digit(img: &mut RgbImage, digit: usize, ox: u32, oy: u32, scale: u32, fg: Rgb<u8>) {
        for (r, &bits) in DIGIT_TEMPLATES[digit].iter().enumerate() {
            for c in 0..5u32 {
                if (bits >> (4 - c)) & 1 == 1 {
                    for dy in 0..scale {
                        for dx in 0..scale {
                            img.put_pixel(ox + c * scale + dx, oy + (r as u32) * scale + dy, fg);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn reads_single_and_two_digit_numbers_on_dark_board() {
        let mut img = RgbImage::from_pixel(320, 180, Rgb([18, 26, 38]));
        // Draw "12" in bottom-right ROI
        draw_5x7_digit(&mut img, 1, 282, 162, 2, Rgb([245, 248, 255]));
        draw_5x7_digit(&mut img, 2, 296, 162, 2, Rgb([245, 248, 255]));
        let dyn_img = DynamicImage::ImageRgb8(img);

        let roi = PageRoi {
            x: 0.84,
            y: 0.86,
            w: 0.15,
            h: 0.13,
        };
        let (num, conf) = read_page_number(&dyn_img, roi).expect("should read page 12");
        assert_eq!(num, 12);
        assert!(conf >= 0.80);
    }
}
