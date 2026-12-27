//! Pictures as files.

use std::fs;
use std::io::Write;
use std::path::Path;

use sfh_measure::Picture;

use crate::{Error, Result};

/// Writes the picture beside its name and then renames it, so that no one reads half of one.
pub fn write_png(path: &Path, picture: &Picture) -> Result<()> {
    let bytes = encoded(picture).map_err(|why| Error::new(format!("{}: {why}", path.display())))?;
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    // another thread or program may write the same picture
    static COUNT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let count = COUNT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let beside = path.with_file_name(format!(".{name}.{}-{count}", std::process::id()));
    let written = fs::File::create(&beside)
        .and_then(|mut file| file.write_all(&bytes))
        .and_then(|()| fs::rename(&beside, path));
    written.map_err(|why| {
        let _ = fs::remove_file(&beside);
        Error::at(path)(why)
    })
}

fn encoded(picture: &Picture) -> std::result::Result<Vec<u8>, png::EncodingError> {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, picture.width as u32, picture.height as u32);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(&picture.rgb)?;
    writer.finish()?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    fn picture() -> Picture {
        Picture {
            width: 3,
            height: 2,
            rgb: (0..18).collect(),
        }
    }

    #[test]
    fn a_picture_is_read_back_as_it_was() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("made.png");
        fs::write(&path, "an old one").unwrap();
        write_png(&path, &picture()).unwrap();
        let decoder = png::Decoder::new(Cursor::new(fs::read(&path).unwrap()));
        let mut reader = decoder.read_info().unwrap();
        let mut rgb = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut rgb).unwrap();
        assert_eq!((info.width, info.height), (3, 2));
        assert_eq!(rgb, picture().rgb);
        // and nothing is left beside it
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_picture_that_cannot_be_written_says_where_and_leaves_nothing() {
        let folder = tempfile::tempdir().unwrap();
        let fault = write_png(&folder.path().join("no/made.png"), &picture()).unwrap_err();
        assert!(fault.to_string().contains("made.png"), "{fault}");
        // a folder is in the way
        let path = folder.path().join("made.png");
        fs::create_dir(&path).unwrap();
        fs::write(path.join("in"), "it").unwrap();
        assert!(write_png(&path, &picture()).is_err());
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
        let short = Picture {
            rgb: vec![],
            ..picture()
        };
        assert!(write_png(&folder.path().join("short.png"), &short).is_err());
    }
}
