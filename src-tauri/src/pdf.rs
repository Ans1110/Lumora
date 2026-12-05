use crate::error::{Error, Result};
use lopdf::{Document, Object, ObjectId};
use std::collections::BTreeMap;
use std::path::Path;

fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> impl std::future::Future<Output = Result<T>> {
    async move { tauri::async_runtime::spawn_blocking(f).await.map_err(|e| Error(e.to_string()))? }
}

fn save(mut doc: Document, out: &str) -> Result<()> {
    doc.prune_objects();
    doc.renumber_objects();
    doc.compress();
    let mut buf = Vec::new();
    doc.save_to(&mut buf)?;
    crate::fs::atomic_write(Path::new(out), &buf)
}

/// `pages` are 1-based page numbers.
#[tauri::command]
pub async fn pdf_delete_pages(path: String, pages: Vec<u32>, out: String) -> Result<()> {
    blocking(move || {
        let mut doc = Document::load(&path)?;
        if pages.len() >= doc.get_pages().len() {
            return Err("cannot delete every page".into());
        }
        doc.delete_pages(&pages);
        save(doc, &out)
    })
    .await
}

#[tauri::command]
pub async fn pdf_extract_pages(path: String, pages: Vec<u32>, out: String) -> Result<()> {
    blocking(move || {
        let mut doc = Document::load(&path)?;
        let drop: Vec<u32> = doc.get_pages().keys().copied().filter(|n| !pages.contains(n)).collect();
        doc.delete_pages(&drop);
        save(doc, &out)
    })
    .await
}

#[tauri::command]
pub async fn pdf_rotate_pages(path: String, pages: Vec<u32>, degrees: i64, out: String) -> Result<()> {
    blocking(move || {
        let mut doc = Document::load(&path)?;
        let map = doc.get_pages();
        for n in pages {
            let Some(&id) = map.get(&n) else { continue };
            let dict = doc.get_object_mut(id)?.as_dict_mut()?;
            let cur = dict.get(b"Rotate").ok().and_then(|o| o.as_i64().ok()).unwrap_or(0);
            dict.set("Rotate", Object::Integer((cur + degrees).rem_euclid(360)));
        }
        save(doc, &out)
    })
    .await
}

#[tauri::command]
pub fn pdf_page_count(path: String) -> Result<usize> {
    Ok(Document::load(&path)?.get_pages().len())
}

/// Concatenate PDFs in order (adapted from the lopdf merge example; keeps page order per file).
#[tauri::command]
pub async fn pdf_merge(paths: Vec<String>, out: String) -> Result<()> {
    blocking(move || {
        if paths.len() < 2 {
            return Err("pick at least two PDFs".into());
        }
        let mut max_id = 1;
        let mut pages: Vec<(ObjectId, Object)> = Vec::new();
        let mut objects: BTreeMap<ObjectId, Object> = BTreeMap::new();
        for p in &paths {
            let mut doc = Document::load(p)?;
            doc.renumber_objects_with(max_id);
            max_id = doc.max_id + 1;
            for (_, id) in doc.get_pages() {
                pages.push((id, doc.get_object(id)?.to_owned()));
            }
            objects.extend(doc.objects);
        }

        let mut merged = Document::with_version("1.5");
        let mut catalog: Option<(ObjectId, Object)> = None;
        let mut pages_root: Option<(ObjectId, lopdf::Dictionary)> = None;
        for (id, obj) in &objects {
            match obj.type_name().unwrap_or(b"") {
                b"Catalog" => {
                    if catalog.is_none() {
                        catalog = Some((*id, obj.clone()));
                    }
                }
                b"Pages" => {
                    if let Ok(d) = obj.as_dict() {
                        match &mut pages_root {
                            Some((_, existing)) => {
                                for (k, v) in d.iter() {
                                    if !existing.has(k) {
                                        existing.set(k.clone(), v.clone());
                                    }
                                }
                            }
                            None => pages_root = Some((*id, d.clone())),
                        }
                    }
                }
                b"Page" | b"Outlines" | b"Outline" => {}
                _ => {
                    merged.objects.insert(*id, obj.clone());
                }
            }
        }
        let (pages_id, mut pages_dict) = pages_root.ok_or("no page tree found")?;
        let (catalog_id, catalog_obj) = catalog.ok_or("no catalog found")?;

        for (id, obj) in &pages {
            if let Ok(d) = obj.as_dict() {
                let mut d = d.clone();
                d.set("Parent", pages_id);
                merged.objects.insert(*id, Object::Dictionary(d));
            }
        }
        pages_dict.set("Count", pages.len() as u32);
        pages_dict.set("Kids", pages.iter().map(|(id, _)| Object::Reference(*id)).collect::<Vec<_>>());
        merged.objects.insert(pages_id, Object::Dictionary(pages_dict));

        let mut cat = catalog_obj.as_dict()?.clone();
        cat.set("Pages", pages_id);
        cat.remove(b"Outlines");
        merged.objects.insert(catalog_id, Object::Dictionary(cat));
        merged.trailer.set("Root", catalog_id);
        merged.max_id = merged.objects.keys().map(|(n, _)| *n).max().unwrap_or(0);
        merged.adjust_zero_pages();
        save(merged, &out)
    })
    .await
}

/// Wrap one JPEG (raw IPC body) into a single-page PDF. Headers: x-path, x-width, x-height
/// (pixel size) and x-scale (pixels per PDF point), so the page keeps the drawing's real size.
#[tauri::command]
pub async fn jpeg_to_pdf(request: tauri::ipc::Request<'_>) -> Result<()> {
    use lopdf::content::{Content, Operation};
    use lopdf::{dictionary, Stream};

    let tauri::ipc::InvokeBody::Raw(jpeg) = request.body() else {
        return Err("expected raw bytes".into());
    };
    let jpeg = jpeg.clone();
    let out = crate::fs::header_path(&request)?;
    let num = |k: &str| -> Result<f32> {
        request.headers().get(k).and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).ok_or_else(|| Error(format!("missing {k}")))
    };
    let (w, h, scale) = (num("x-width")?, num("x-height")?, num("x-scale")?.max(0.1));

    blocking(move || {
        let (pw, ph) = (w / scale, h / scale);
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let img = Stream::new(
            dictionary! {
                "Type" => "XObject", "Subtype" => "Image",
                "Width" => w as i64, "Height" => h as i64,
                "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8, "Filter" => "DCTDecode",
            },
            jpeg,
        )
        .with_compression(false);
        let img_id = doc.add_object(img);
        let content = Content {
            operations: vec![
                Operation::new("q", vec![]),
                Operation::new("cm", vec![pw.into(), 0.into(), 0.into(), ph.into(), 0.into(), 0.into()]),
                Operation::new("Do", vec!["Im0".into()]),
                Operation::new("Q", vec![]),
            ],
        };
        let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode()?));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "Contents" => content_id,
            "MediaBox" => vec![0.into(), 0.into(), pw.into(), ph.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im0" => img_id } },
        });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! {
            "Type" => "Pages", "Kids" => vec![page_id.into()], "Count" => 1,
        }));
        let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog_id);
        let mut buf = Vec::new();
        doc.save_to(&mut buf)?;
        crate::fs::atomic_write(Path::new(&out), &buf)
    })
    .await
}
