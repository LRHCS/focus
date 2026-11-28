//! Writes a Windows .ico file from raw RGBA images (one per size).
//!
//! Pinned taskbar buttons take their icon from a file (the pinned shortcut's
//! icon location), so the accent-coloured icon has to exist on disk. Each image
//! is a 32-bit BGRA bitmap with alpha, so it stays crisp and transparent.

/// One square image: `rgba.len() == size * size * 4`.
pub struct Rgba<'a> {
    pub size: u32,
    pub rgba: &'a [u8],
}

pub fn encode(images: &[Rgba]) -> Vec<u8> {
    let mut out = Vec::new();
    // ICONDIR: reserved, type 1 (icon), image count
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&(images.len() as u16).to_le_bytes());

    // Each bitmap: BITMAPINFOHEADER + pixels (bottom-up, BGRA) + AND mask.
    let bitmaps: Vec<Vec<u8>> = images.iter().map(bitmap).collect();
    let mut offset = 6 + 16 * images.len() as u32;
    for (img, bmp) in images.iter().zip(&bitmaps) {
        let dim = if img.size >= 256 { 0 } else { img.size as u8 }; // 0 means 256
        out.extend_from_slice(&[dim, dim, 0, 0]); // width, height, palette, reserved
        out.extend_from_slice(&1u16.to_le_bytes()); // colour planes
        out.extend_from_slice(&32u16.to_le_bytes()); // bits per pixel
        out.extend_from_slice(&(bmp.len() as u32).to_le_bytes());
        out.extend_from_slice(&offset.to_le_bytes());
        offset += bmp.len() as u32;
    }
    for bmp in bitmaps {
        out.extend_from_slice(&bmp);
    }
    out
}

fn bitmap(img: &Rgba) -> Vec<u8> {
    let n = img.size as usize;
    let mask_row = n.div_ceil(32) * 4; // 1 bit per pixel, rows padded to 4 bytes
    let mut b = Vec::with_capacity(40 + n * n * 4 + mask_row * n);
    b.extend_from_slice(&40u32.to_le_bytes()); // header size
    b.extend_from_slice(&(n as i32).to_le_bytes()); // width
    b.extend_from_slice(&((2 * n) as i32).to_le_bytes()); // height ×2: colour + mask
    b.extend_from_slice(&1u16.to_le_bytes()); // planes
    b.extend_from_slice(&32u16.to_le_bytes()); // bits per pixel
    b.extend_from_slice(&[0u8; 24]); // no compression; sizes/resolution/palette unused
    for y in (0..n).rev() {
        for x in 0..n {
            let i = (y * n + x) * 4;
            b.extend_from_slice(&[img.rgba[i + 2], img.rgba[i + 1], img.rgba[i], img.rgba[i + 3]]);
        }
    }
    b.extend(std::iter::repeat_n(0u8, mask_row * n)); // all visible; alpha does the work
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_a_valid_header_and_bottom_up_bgra() {
        // 2×2: top-left red, rest transparent.
        let mut px = vec![0u8; 16];
        px[..4].copy_from_slice(&[255, 0, 0, 255]);
        let big = vec![0u8; 256 * 256 * 4];
        let ico = encode(&[Rgba { size: 2, rgba: &px }, Rgba { size: 256, rgba: &big }]);

        assert_eq!(&ico[..6], &[0, 0, 1, 0, 2, 0], "icon with 2 images");
        assert_eq!(ico[6], 2, "first entry 2 px");
        assert_eq!(ico[6 + 16], 0, "256 px is written as 0");
        let offset = u32::from_le_bytes(ico[18..22].try_into().unwrap()) as usize;
        assert_eq!(offset, 6 + 32);
        // Bottom row is stored first, so the red top-left pixel starts the second row.
        let row1 = offset + 40 + 2 * 4;
        assert_eq!(&ico[row1..row1 + 4], &[0, 0, 255, 255], "BGRA");
    }
}
