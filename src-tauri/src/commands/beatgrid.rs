use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct BeatGridEmbedResultDto {
    pub embedded: bool,
    pub bpm: Option<f64>,
    pub key: Option<String>,
    pub camelot: Option<String>,
    pub grid_type: Option<String>,
    pub markers: usize,
    pub reason: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct HotCueDto {
    pub index: u8,
    pub position_ms: u32,
    pub color_rgb: [u8; 3],
    pub label: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct CueTrackLoadDto {
    pub peaks: Vec<f32>,
    pub duration_seconds: f64,
    pub bpm: f64,
    pub key: Option<String>,
    pub camelot: Option<String>,
    pub beats: Vec<f64>,
    pub downbeats: Vec<f64>,
    pub cues: Vec<HotCueDto>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DjExportTrackDto {
    pub path: String,
    pub title: String,
    pub artist: Option<String>,
    pub bpm: f64,
    pub key: Option<String>,
    pub duration_seconds: f64,
    pub first_downbeat_sec: f64,
    pub cues: Vec<HotCueDto>,
}

/// Computes the fraction of 50ms windows whose RMS exceeds -46 dBFS.
/// Speech and podcasts typically contain frequent pauses and lower sustained energy.
fn active_energy_ratio(samples: &[f32], sample_rate: u32) -> f64 {
    let win = (sample_rate as usize / 20).max(256);
    if samples.len() < win {
        return 0.0;
    }
    let mut active = 0usize;
    let mut total = 0usize;
    for chunk in samples.chunks_exact(win) {
        let sum_sq: f64 = chunk.iter().map(|&s| (s as f64) * (s as f64)).sum();
        let rms = (sum_sq / (win as f64)).sqrt();
        if rms > 0.005 {
            active += 1;
        }
        total += 1;
    }
    if total == 0 {
        0.0
    } else {
        active as f64 / total as f64
    }
}

/// Encodes either a rigid single-anchor or adaptive multi-marker `Serato BeatGrid` ID3 GEOB payload via `triseratops`.
pub fn encode_serato_beatgrid(
    beats: &[f64],
    downbeats: &[f64],
    global_bpm: f64,
) -> (Vec<u8>, &'static str, usize) {
    use triseratops::tag::beatgrid::{Beatgrid, NonTerminalMarker, TerminalMarker};
    use triseratops::tag::format::id3::ID3Tag;
    use triseratops::tag::generic::Version;

    let fallback_bpm = global_bpm.clamp(30.0, 300.0);
    let first_anchor = downbeats
        .first()
        .copied()
        .or_else(|| beats.first().copied())
        .unwrap_or(0.0)
        .max(0.0);

    let mut non_terminal_markers: Vec<NonTerminalMarker> = Vec::new();
    let mut terminal_pos = first_anchor as f32;
    let mut terminal_bpm = fallback_bpm as f32;
    let mut grid_type = "rigid";

    if beats.len() >= 8 {
        let intervals: Vec<f64> = beats
            .windows(2)
            .map(|w| w[1] - w[0])
            .filter(|&dt| dt > 0.15 && dt < 2.5)
            .collect();

        if intervals.len() >= 4 {
            let mut sorted = intervals.clone();
            sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let median_dt = sorted[sorted.len() / 2];
            let mean_dt = intervals.iter().sum::<f64>() / (intervals.len() as f64);
            let variance = intervals
                .iter()
                .map(|dt| {
                    let d = dt - mean_dt;
                    d * d
                })
                .sum::<f64>()
                / (intervals.len() as f64);
            let rel_std = variance.sqrt() / median_dt.max(1e-6);

            if rel_std >= 0.015 {
                let mut anchor_idx = 0usize;
                let mut anchor_bpm = 60.0 / (beats[4] - beats[0]).mul_add(0.25, 0.0).max(0.15);

                let mut i = 4usize;
                while i + 4 < beats.len() {
                    let local_dt = (beats[i + 4] - beats[i]) / 4.0;
                    if local_dt > 0.15 && local_dt < 2.5 {
                        let local_bpm = 60.0 / local_dt;
                        if (local_bpm - anchor_bpm).abs() > 1.5 && (i - anchor_idx) >= 4 {
                            non_terminal_markers.push(NonTerminalMarker {
                                position: beats[anchor_idx].max(0.0) as f32,
                                beats_till_next_marker: (i - anchor_idx) as u32,
                            });
                            anchor_idx = i;
                            anchor_bpm = local_bpm;
                        }
                    }
                    i += 4;
                }

                terminal_pos = beats[anchor_idx].max(0.0) as f32;
                terminal_bpm = anchor_bpm.clamp(30.0, 300.0) as f32;
                if !non_terminal_markers.is_empty() {
                    grid_type = "adaptive";
                }
            }
        }
    }

    let total_markers = non_terminal_markers.len() + 1;
    let beatgrid = Beatgrid {
        version: Version { major: 1, minor: 0 },
        non_terminal_markers,
        terminal_marker: Some(TerminalMarker {
            position: terminal_pos,
            bpm: terminal_bpm,
        }),
        footer: Some(0),
    };

    let mut out = Vec::new();
    let _ = beatgrid.write_id3(&mut out);
    (out, grid_type, total_markers)
}

pub fn encode_serato_autotags(bpm: f64) -> Vec<u8> {
    use triseratops::tag::autotags::Autotags;
    use triseratops::tag::format::id3::ID3Tag;
    use triseratops::tag::generic::Version;

    let autotags = Autotags {
        version: Version { major: 1, minor: 1 },
        bpm: bpm.clamp(30.0, 300.0),
        auto_gain: 0.0,
        gain_db: 0.0,
    };
    let mut out = Vec::new();
    let _ = autotags.write_id3(&mut out);
    out
}

/// Encodes Hot Cues into spec-accurate `Serato Markers2` ID3 GEOB payload via `triseratops`.
pub fn encode_serato_markers2(cues: &[HotCueDto]) -> Vec<u8> {
    use triseratops::tag::color::Color;
    use triseratops::tag::format::id3::ID3Tag;
    use triseratops::tag::generic::{Cue, Position, Version};
    use triseratops::tag::markers2::{
        BPMLockMarker, Marker, Markers2, Markers2Content, TrackColorMarker,
    };

    let mut markers = Vec::with_capacity(cues.len() + 2);
    markers.push(Marker::Color(TrackColorMarker {
        color: Color {
            red: 0xFF,
            green: 0xFF,
            blue: 0xFF,
        },
    }));
    markers.push(Marker::BPMLock(BPMLockMarker { is_locked: false }));

    for cue in cues {
        if cue.index > 7 {
            continue;
        }
        markers.push(Marker::Cue(Cue {
            index: cue.index,
            position: Position {
                millis: cue.position_ms,
            },
            color: Color {
                red: cue.color_rgb[0],
                green: cue.color_rgb[1],
                blue: cue.color_rgb[2],
            },
            label: cue.label.clone(),
        }));
    }

    let m2 = Markers2 {
        version: Some(Version { major: 1, minor: 1 }),
        size: 0,
        content: Markers2Content {
            version: Version { major: 1, minor: 1 },
            markers,
        },
    };
    let mut out = Vec::new();
    let _ = m2.write_id3(&mut out);
    if out.last() != Some(&0) {
        out.push(0);
    }
    out
}

/// Encodes Hot Cues into spec-accurate legacy `Serato Markers_` ID3 GEOB payload via `triseratops`.
pub fn encode_serato_markers_legacy(cues: &[HotCueDto]) -> Vec<u8> {
    use triseratops::tag::color::Color;
    use triseratops::tag::format::id3::ID3Tag;
    use triseratops::tag::generic::{Position, Version};
    use triseratops::tag::markers::{Marker, MarkerType, Markers};

    let mut entries = Vec::with_capacity(14);
    for slot in 0u8..14 {
        if slot < 5 {
            if let Some(cue) = cues.iter().find(|c| c.index == slot) {
                entries.push(Marker {
                    start_position: Some(Position {
                        millis: cue.position_ms,
                    }),
                    end_position: None,
                    color: Color {
                        red: cue.color_rgb[0],
                        green: cue.color_rgb[1],
                        blue: cue.color_rgb[2],
                    },
                    marker_type: MarkerType::Cue,
                    is_locked: false,
                });
                continue;
            }
        }
        entries.push(Marker {
            start_position: None,
            end_position: None,
            color: Color {
                red: 0,
                green: 0,
                blue: 0,
            },
            marker_type: if slot < 5 {
                MarkerType::Invalid
            } else {
                MarkerType::Loop
            },
            is_locked: false,
        });
    }

    let m = Markers {
        version: Version { major: 2, minor: 5 },
        entries,
        track_color: Color {
            red: 0xFF,
            green: 0xFF,
            blue: 0xFF,
        },
    };
    let mut out = Vec::new();
    let _ = m.write_id3(&mut out);
    out
}

fn write_mp3_bpm_key_and_grid(
    path: &str,
    bpm: f64,
    key_name: Option<&str>,
    beatgrid_bytes: &[u8],
) -> Result<(), String> {
    write_mp3_tags_internal(path, bpm, key_name, beatgrid_bytes, None, None)
}

fn write_mp3_tags_internal(
    path: &str,
    bpm: f64,
    key_name: Option<&str>,
    beatgrid_bytes: &[u8],
    markers2_bytes: Option<&[u8]>,
    markers_legacy_bytes: Option<&[u8]>,
) -> Result<(), String> {
    use lofty::config::WriteOptions;
    use lofty::file::TaggedFileExt;
    use lofty::id3::v2::{
        BinaryFrame, ExtendedTextFrame, Frame, FrameId, Id3v2Tag, TextInformationFrame,
    };
    use lofty::probe::Probe;
    use lofty::tag::{TagExt, TagType};
    use std::borrow::Cow;

    let mut tagged_file = Probe::open(path)
        .map_err(|e| format!("Failed to open MP3 for beatgrid tagging: {e}"))?
        .read()
        .map_err(|e| format!("Failed to read MP3 tags: {e}"))?;

    let mut id3v2: Id3v2Tag = tagged_file
        .remove(TagType::Id3v2)
        .map(Into::into)
        .unwrap_or_default();

    let tbpm_id = FrameId::Valid(Cow::Borrowed("TBPM"));
    let tkey_id = FrameId::Valid(Cow::Borrowed("TKEY"));
    let txxx_id = FrameId::Valid(Cow::Borrowed("TXXX"));

    // Remove any pre-existing TBPM/TKEY/INITIALKEY frames so stale tags (e.g. from FFmpeg) cannot shadow the new values.
    let _ = id3v2.remove(&tbpm_id).count();
    let bpm_str = format!("{}", bpm.round() as u32);
    id3v2.insert(Frame::Text(TextInformationFrame::new(
        tbpm_id,
        lofty::TextEncoding::Latin1,
        bpm_str,
    )));

    if let Some(k) = key_name {
        let short_key = k.trim();
        if !short_key.is_empty() {
            let _ = id3v2.remove(&tkey_id).count();
            let remaining_txxx: Vec<Frame<'_>> = id3v2
                .remove(&txxx_id)
                .filter(|f| match f {
                    Frame::UserText(u) => !u.description.eq_ignore_ascii_case("INITIALKEY"),
                    _ => true,
                })
                .collect();
            for frame in remaining_txxx {
                id3v2.insert(frame);
            }
            id3v2.insert(Frame::Text(TextInformationFrame::new(
                tkey_id,
                lofty::TextEncoding::Latin1,
                short_key.to_string(),
            )));
            id3v2.insert(Frame::UserText(ExtendedTextFrame::new(
                lofty::TextEncoding::UTF8,
                "INITIALKEY".to_string(),
                short_key.to_string(),
            )));
        }
    }

    let autotags_bytes = encode_serato_autotags(bpm);

    // Remove any previous Serato GEOB frames we are updating
    let serato_grid_marker = b"Serato BeatGrid\0";
    let serato_autotags_marker = b"Serato Autotags\0";
    let serato_cues_marker = b"Serato Markers2\0";
    let serato_legacy_marker = b"Serato Markers_\0";
    let geob_id = FrameId::Valid(Cow::Borrowed("GEOB"));
    let existing_geobs: Vec<Frame<'_>> = id3v2
        .remove(&geob_id)
        .filter(|f| match f {
            Frame::Binary(b) => {
                let is_grid = b
                    .data
                    .windows(serato_grid_marker.len())
                    .any(|w| w == serato_grid_marker);
                let is_auto = b
                    .data
                    .windows(serato_autotags_marker.len())
                    .any(|w| w == serato_autotags_marker);
                let is_cues = markers2_bytes.is_some()
                    && b.data
                        .windows(serato_cues_marker.len())
                        .any(|w| w == serato_cues_marker);
                let is_legacy = markers_legacy_bytes.is_some()
                    && b.data
                        .windows(serato_legacy_marker.len())
                        .any(|w| w == serato_legacy_marker);
                !is_grid && !is_auto && !is_cues && !is_legacy
            }
            _ => true,
        })
        .collect();
    for frame in existing_geobs {
        id3v2.insert(frame);
    }

    let push_geob = |tag: &mut Id3v2Tag, descriptor: &[u8], payload: &[u8]| {
        let mut buf = Vec::with_capacity(3 + descriptor.len() + payload.len());
        buf.extend_from_slice(&[0x00, 0x00, 0x00]);
        buf.extend_from_slice(descriptor);
        buf.extend_from_slice(payload);
        tag.insert(Frame::Binary(BinaryFrame::new(geob_id.clone(), buf)));
    };

    push_geob(&mut id3v2, serato_autotags_marker, &autotags_bytes);
    push_geob(&mut id3v2, serato_grid_marker, beatgrid_bytes);
    if let Some(m2) = markers2_bytes {
        push_geob(&mut id3v2, serato_cues_marker, m2);
    }
    if let Some(ml) = markers_legacy_bytes {
        push_geob(&mut id3v2, serato_legacy_marker, ml);
    }

    id3v2
        .save_to_path(path, WriteOptions::new().use_id3v23(true))
        .map_err(|e| format!("Failed to save beatgrid tags: {e}"))?;

    Ok(())
}

pub fn analyze_and_embed_mp3_grid_sync(
    path: &str,
    mode: &str,
) -> Result<BeatGridEmbedResultDto, String> {
    if mode == "off" {
        return Ok(BeatGridEmbedResultDto {
            embedded: false,
            bpm: None,
            key: None,
            camelot: None,
            grid_type: None,
            markers: 0,
            reason: Some("Disabled in settings".to_string()),
        });
    }

    if mode == "songs-only" {
        use lofty::file::AudioFile;
        if let Ok(tagged) = lofty::probe::Probe::open(path).and_then(|p| p.read()) {
            let dur_secs = tagged.properties().duration().as_secs();
            if dur_secs > 0 && (dur_secs < 25 || dur_secs > 900) {
                return Ok(BeatGridEmbedResultDto {
                    embedded: false,
                    bpm: None,
                    key: None,
                    camelot: None,
                    grid_type: None,
                    markers: 0,
                    reason: Some(format!("Skipped non-song duration ({dur_secs}s)")),
                });
            }
        }
    }

    let (samples, sample_rate) = crate::commands::audio::decode_mono_f32_sync(path, Some(150))?;
    let active_ratio = active_energy_ratio(&samples, sample_rate);

    if mode == "songs-only" && active_ratio < 0.45 {
        return Ok(BeatGridEmbedResultDto {
            embedded: false,
            bpm: None,
            key: None,
            camelot: None,
            grid_type: None,
            markers: 0,
            reason: Some(format!(
                "Skipped non-musical audio (active energy {:.0}%)",
                active_ratio * 100.0
            )),
        });
    }

    let config = stratum_dsp::AnalysisConfig::default();
    let result = stratum_dsp::analyze_audio(&samples, sample_rate, &config)
        .map_err(|e| format!("Beat-grid analysis failed: {e}"))?;

    if mode == "songs-only"
        && (result.bpm <= 0.0 || result.beat_grid.beats.len() < 8 || result.bpm_confidence < 0.25)
    {
        return Ok(BeatGridEmbedResultDto {
            embedded: false,
            bpm: Some(result.bpm as f64),
            key: None,
            camelot: None,
            grid_type: None,
            markers: 0,
            reason: Some(format!(
                "Skipped low beat confidence ({:.2})",
                result.bpm_confidence
            )),
        });
    }

    let beats_f64: Vec<f64> = result.beat_grid.beats.iter().map(|&b| b as f64).collect();
    let downbeats_f64: Vec<f64> = result
        .beat_grid
        .downbeats
        .iter()
        .map(|&d| d as f64)
        .collect();
    let (grid_bytes, grid_type, markers) =
        encode_serato_beatgrid(&beats_f64, &downbeats_f64, result.bpm as f64);

    let key_name = result.key.as_ref().map(|k| k.name().to_string());
    let camelot = result.key.as_ref().map(|k| k.alphanumeric().to_string());

    write_mp3_bpm_key_and_grid(path, result.bpm as f64, key_name.as_deref(), &grid_bytes)?;

    Ok(BeatGridEmbedResultDto {
        embedded: true,
        bpm: Some((result.bpm as f64 * 10.0).round() / 10.0),
        key: key_name,
        camelot,
        grid_type: Some(grid_type.to_string()),
        markers,
        reason: None,
    })
}

#[tauri::command]
pub async fn analyze_and_embed_mp3_grid(
    path: String,
    mode: Option<String>,
) -> Result<BeatGridEmbedResultDto, String> {
    let resolved_mode = mode.unwrap_or_else(|| "songs-only".to_string());
    tokio::task::spawn_blocking(move || analyze_and_embed_mp3_grid_sync(&path, &resolved_mode))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

struct ExistingCueTags {
    bpm: Option<f64>,
    key: Option<String>,
    first_downbeat_sec: Option<f64>,
    cues: Vec<HotCueDto>,
}

fn read_existing_cue_tags(path: &str) -> ExistingCueTags {
    use lofty::file::TaggedFileExt;
    use lofty::id3::v2::{Frame, FrameId, Id3v2Tag};
    use lofty::probe::Probe;
    use lofty::tag::{ItemKey, TagType};
    use std::borrow::Cow;
    use triseratops::tag::beatgrid::Beatgrid;
    use triseratops::tag::container::{TagContainer, TagFormat};
    use triseratops::tag::format::Tag;

    let Ok(mut tagged) = Probe::open(path).and_then(|p| p.read()) else {
        return ExistingCueTags {
            bpm: None,
            key: None,
            first_downbeat_sec: None,
            cues: Vec::new(),
        };
    };
    let Some(tag) = tagged.remove(TagType::Id3v2) else {
        return ExistingCueTags {
            bpm: None,
            key: None,
            first_downbeat_sec: None,
            cues: Vec::new(),
        };
    };

    let bpm_from_item = tag
        .get_string(ItemKey::Bpm)
        .and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|&b| b >= 30.0 && b <= 300.0);
    let key_from_item = tag
        .get_string(ItemKey::InitialKey)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let id3v2: Id3v2Tag = tag.into();
    let bpm = bpm_from_item.or_else(|| {
        id3v2
            .get_text(&FrameId::Valid(Cow::Borrowed("TBPM")))
            .and_then(|v| v.trim().parse::<f64>().ok())
            .filter(|&b| b >= 30.0 && b <= 300.0)
    });
    let key = key_from_item.or_else(|| {
        id3v2
            .get_text(&FrameId::Valid(Cow::Borrowed("TKEY")))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    });
    let geob_id = FrameId::Valid(Cow::Borrowed("GEOB"));
    let m2_marker = b"Serato Markers2\0";
    let ml_marker = b"Serato Markers_\0";
    let bg_marker = b"Serato BeatGrid\0";

    let mut container = TagContainer::new();
    let mut parsed_cues = false;
    let mut first_downbeat_sec: Option<f64> = None;
    let mut grid_bpm: Option<f64> = None;

    for frame in &id3v2 {
        if frame.id() == &geob_id {
            if let Frame::Binary(b) = frame {
                if let Some(pos) = b.data.windows(m2_marker.len()).position(|w| w == m2_marker) {
                    let payload = &b.data[pos + m2_marker.len()..];
                    if container.parse_markers2(payload, TagFormat::ID3).is_ok() {
                        parsed_cues = true;
                    }
                } else if let Some(pos) =
                    b.data.windows(ml_marker.len()).position(|w| w == ml_marker)
                {
                    let payload = &b.data[pos + ml_marker.len()..];
                    if container.parse_markers(payload, TagFormat::ID3).is_ok() {
                        parsed_cues = true;
                    }
                } else if let Some(pos) =
                    b.data.windows(bg_marker.len()).position(|w| w == bg_marker)
                {
                    let payload = &b.data[pos + bg_marker.len()..];
                    if let Ok(bg) = Beatgrid::parse(payload) {
                        first_downbeat_sec = bg
                            .non_terminal_markers
                            .first()
                            .map(|m| m.position as f64)
                            .or_else(|| bg.terminal_marker.as_ref().map(|t| t.position as f64));
                        grid_bpm = bg.terminal_marker.as_ref().map(|t| t.bpm as f64);
                    }
                }
            }
        }
    }

    let cues = if parsed_cues {
        container
            .cues()
            .into_iter()
            .filter(|c| c.index <= 7)
            .map(|c| HotCueDto {
                index: c.index,
                position_ms: c.position.millis,
                color_rgb: [c.color.red, c.color.green, c.color.blue],
                label: c.label,
            })
            .collect()
    } else {
        Vec::new()
    };

    ExistingCueTags {
        bpm: bpm.or(grid_bpm.filter(|&b| b >= 30.0 && b <= 300.0)),
        key,
        first_downbeat_sec,
        cues,
    }
}

fn generate_beats_from_bpm(
    bpm: f64,
    first_downbeat_sec: f64,
    duration_seconds: f64,
) -> (Vec<f64>, Vec<f64>) {
    if bpm <= 0.0 || duration_seconds <= 0.0 {
        return (Vec::new(), Vec::new());
    }
    let beat_interval = 60.0 / bpm;
    let mut anchor = first_downbeat_sec.max(0.0);
    while anchor - beat_interval >= 0.0 {
        anchor -= beat_interval;
    }

    let mut beats = Vec::new();
    let mut downbeats = Vec::new();
    let mut idx = 0usize;
    let mut t = anchor;
    while t <= duration_seconds {
        beats.push(t);
        if idx % 4 == 0 {
            downbeats.push(t);
        }
        idx += 1;
        t = anchor + (idx as f64) * beat_interval;
    }
    (beats, downbeats)
}

#[tauri::command]
pub async fn load_cue_track_data(
    path: String,
    target_peaks: Option<usize>,
    force_reanalyze: Option<bool>,
) -> Result<CueTrackLoadDto, String> {
    tokio::task::spawn_blocking(move || {
        let target_buckets = target_peaks.unwrap_or(2400).clamp(100, 3000);
        let is_mp3 = path.to_lowercase().ends_with(".mp3");
        let existing = if is_mp3 {
            read_existing_cue_tags(&path)
        } else {
            ExistingCueTags {
                bpm: None,
                key: None,
                first_downbeat_sec: None,
                cues: Vec::new(),
            }
        };

        let use_tag_fast_path =
            !force_reanalyze.unwrap_or(false) && existing.bpm.is_some();

        if use_tag_fast_path {
            let bpm = ((existing.bpm.unwrap_or(120.0)) * 10.0).round() / 10.0;
            let (peaks, duration_seconds, _, _) =
                crate::commands::audio::compute_waveform_and_optional_mono(
                    &path,
                    target_buckets,
                    None,
                )?;
            let anchor = existing.first_downbeat_sec.unwrap_or(0.0);
            let (beats, downbeats) = generate_beats_from_bpm(bpm, anchor, duration_seconds);
            return Ok(CueTrackLoadDto {
                peaks,
                duration_seconds,
                bpm,
                key: existing.key.clone(),
                camelot: existing.key,
                beats,
                downbeats,
                cues: existing.cues,
            });
        }

        let (peaks, duration_seconds, samples, sample_rate) =
            crate::commands::audio::compute_waveform_and_optional_mono(
                &path,
                target_buckets,
                Some(90),
            )?;

        let config = stratum_dsp::AnalysisConfig::default();
        let result = stratum_dsp::analyze_audio(&samples, sample_rate, &config)
            .map_err(|e| format!("Cue track analysis failed: {e}"))?;

        let beats: Vec<f64> = result.beat_grid.beats.iter().map(|&b| b as f64).collect();
        let downbeats: Vec<f64> = result
            .beat_grid
            .downbeats
            .iter()
            .map(|&d| d as f64)
            .collect();
        let key = result.key.as_ref().map(|k| k.name().to_string());
        let camelot = result.key.as_ref().map(|k| k.alphanumeric().to_string());

        Ok(CueTrackLoadDto {
            peaks,
            duration_seconds,
            bpm: ((result.bpm as f64) * 10.0).round() / 10.0,
            key,
            camelot,
            beats,
            downbeats,
            cues: existing.cues,
        })
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

fn atomic_write_string(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create directory: {e}"))?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, content).map_err(|e| format!("Failed to write temp file: {e}"))?;
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    std::fs::rename(&tmp, path).map_err(|e| format!("Failed to finalize file: {e}"))
}

fn escape_xml(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

fn path_to_file_uri(path: &str) -> String {
    let normalized = path.replace('\\', "/");
    let with_leading = if normalized.starts_with('/') {
        normalized
    } else {
        format!("/{normalized}")
    };
    let mut encoded = String::with_capacity(with_leading.len() + 16);
    for b in with_leading.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'/' | b':' => {
                encoded.push(b as char);
            }
            _ => encoded.push_str(&format!("%{b:02X}")),
        }
    }
    format!("file://localhost{encoded}")
}

fn format_rekordbox_track_block(track_id: usize, t: &DjExportTrackDto) -> String {
    let location = path_to_file_uri(&t.path);
    let tonality = t.key.as_deref().unwrap_or("");
    let artist = t.artist.as_deref().unwrap_or("");
    let mut block = format!(
        "    <TRACK TrackID=\"{}\" Name=\"{}\" Artist=\"{}\" Kind=\"MP3 File\" TotalTime=\"{}\" AverageBpm=\"{:.2}\" Tonality=\"{}\" Location=\"{}\">\n",
        track_id,
        escape_xml(&t.title),
        escape_xml(artist),
        t.duration_seconds.round() as u64,
        t.bpm,
        escape_xml(tonality),
        escape_xml(&location),
    );
    block.push_str(&format!(
        "      <TEMPO Inizio=\"{:.3}\" Bpm=\"{:.2}\" Metro=\"4/4\" Battito=\"1\"/>\n",
        t.first_downbeat_sec.max(0.0),
        t.bpm,
    ));
    for cue in &t.cues {
        block.push_str(&format!(
            "      <POSITION_MARK Name=\"{}\" Type=\"0\" Start=\"{:.3}\" Num=\"{}\" Red=\"{}\" Green=\"{}\" Blue=\"{}\"/>\n",
            escape_xml(&cue.label),
            (cue.position_ms as f64) / 1000.0,
            cue.index,
            cue.color_rgb[0],
            cue.color_rgb[1],
            cue.color_rgb[2],
        ));
    }
    block.push_str("    </TRACK>");
    block
}

pub fn build_rekordbox_xml(tracks: &[DjExportTrackDto]) -> String {
    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<DJ_PLAYLISTS Version=\"1.0.0\">\n  <PRODUCT Name=\"ElToolkitDeRWBU\" Version=\"0.1.4\" Company=\"RWBU\"/>\n",
    );
    xml.push_str(&format!("  <COLLECTION Entries=\"{}\">\n", tracks.len()));
    for (idx, t) in tracks.iter().enumerate() {
        xml.push_str(&format_rekordbox_track_block(idx + 1, t));
        xml.push('\n');
    }
    xml.push_str("  </COLLECTION>\n  <PLAYLISTS>\n    <NODE Type=\"0\" Name=\"ROOT\" Count=\"1\">\n");
    xml.push_str(&format!(
        "      <NODE Name=\"ElToolkit Cue\" Type=\"1\" KeyType=\"0\" Entries=\"{}\">\n",
        tracks.len()
    ));
    for idx in 0..tracks.len() {
        xml.push_str(&format!("        <TRACK Key=\"{}\"/>\n", idx + 1));
    }
    xml.push_str("      </NODE>\n    </NODE>\n  </PLAYLISTS>\n</DJ_PLAYLISTS>\n");
    xml
}

pub fn upsert_rekordbox_xml_file(xml_path: &Path, track: &DjExportTrackDto) -> Result<(), String> {
    let target_loc = format!("Location=\"{}\"", escape_xml(&path_to_file_uri(&track.path)));
    let mut existing_blocks: Vec<String> = Vec::new();

    if let Ok(existing) = std::fs::read_to_string(xml_path) {
        let mut cursor = 0usize;
        while let Some(rel_start) = existing[cursor..].find("    <TRACK ") {
            let abs_start = cursor + rel_start;
            if let Some(rel_end) = existing[abs_start..].find("    </TRACK>") {
                let abs_end = abs_start + rel_end + "    </TRACK>".len();
                let block = &existing[abs_start..abs_end];
                if !block.contains(&target_loc) {
                    existing_blocks.push(block.to_string());
                }
                cursor = abs_end;
            } else {
                break;
            }
        }
    }

    let total = existing_blocks.len() + 1;
    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<DJ_PLAYLISTS Version=\"1.0.0\">\n  <PRODUCT Name=\"ElToolkitDeRWBU\" Version=\"0.1.4\" Company=\"RWBU\"/>\n",
    );
    xml.push_str(&format!("  <COLLECTION Entries=\"{total}\">\n"));
    for block in &existing_blocks {
        xml.push_str(block);
        xml.push('\n');
    }
    xml.push_str(&format_rekordbox_track_block(total, track));
    xml.push('\n');
    xml.push_str("  </COLLECTION>\n  <PLAYLISTS>\n    <NODE Type=\"0\" Name=\"ROOT\" Count=\"1\">\n");
    xml.push_str(&format!(
        "      <NODE Name=\"ElToolkit Cue\" Type=\"1\" KeyType=\"0\" Entries=\"{total}\">\n"
    ));
    // Note: Keep TrackID keys aligned for newly appended track; existing tracks keep their TrackID attribute
    for block in &existing_blocks {
        if let Some(id_start) = block.find("TrackID=\"") {
            let rest = &block[id_start + "TrackID=\"".len()..];
            if let Some(id_end) = rest.find('"') {
                xml.push_str(&format!("        <TRACK Key=\"{}\"/>\n", &rest[..id_end]));
            }
        }
    }
    xml.push_str(&format!("        <TRACK Key=\"{total}\"/>\n"));
    xml.push_str("      </NODE>\n    </NODE>\n  </PLAYLISTS>\n</DJ_PLAYLISTS>\n");

    atomic_write_string(xml_path, &xml)
}

fn split_traktor_location(path: &str) -> (String, String, String) {
    let p = Path::new(path);
    let file = p
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("track.mp3")
        .to_string();
    let parent = p
        .parent()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .replace('\\', "/");

    let (volume, rest) = if parent.len() >= 2 && parent.as_bytes()[1] == b':' {
        (parent[0..2].to_string(), &parent[2..])
    } else {
        ("".to_string(), parent.as_str())
    };
    let parts: Vec<&str> = rest.split('/').filter(|s| !s.is_empty()).collect();
    let dir = if parts.is_empty() {
        "/:".to_string()
    } else {
        format!("/{}:/", parts.join("/:"))
    };
    (volume, dir, file)
}

fn format_traktor_entry_block(t: &DjExportTrackDto) -> String {
    let (volume, dir, file) = split_traktor_location(&t.path);
    let artist = t.artist.as_deref().unwrap_or("");
    let key = t.key.as_deref().unwrap_or("");
    let mut block = format!(
        "    <ENTRY TITLE=\"{}\" ARTIST=\"{}\">\n",
        escape_xml(&t.title),
        escape_xml(artist),
    );
    block.push_str(&format!(
        "      <LOCATION DIR=\"{}\" FILE=\"{}\" VOLUME=\"{}\" VOLUMEID=\"{}\"></LOCATION>\n",
        escape_xml(&dir),
        escape_xml(&file),
        escape_xml(&volume),
        escape_xml(&volume),
    ));
    block.push_str(&format!(
        "      <INFO PLAYTIME=\"{}\" KEY=\"{}\"></INFO>\n",
        t.duration_seconds.round() as u64,
        escape_xml(key),
    ));
    block.push_str(&format!(
        "      <TEMPO BPM=\"{:.6}\" BPM_QUALITY=\"100.000000\"></TEMPO>\n",
        t.bpm,
    ));
    block.push_str(&format!(
        "      <CUE_V2 NAME=\"AutoGrid\" DISPL_ORDER=\"0\" TYPE=\"4\" START=\"{:.6}\" LEN=\"0.000000\" REPEATS=\"-1\" HOTCUE=\"-1\">\n        <GRID BPM=\"{:.6}\"></GRID>\n      </CUE_V2>\n",
        t.first_downbeat_sec.max(0.0) * 1000.0,
        t.bpm,
    ));
    for cue in &t.cues {
        block.push_str(&format!(
            "      <CUE_V2 NAME=\"{}\" DISPL_ORDER=\"0\" TYPE=\"0\" START=\"{:.6}\" LEN=\"0.000000\" REPEATS=\"-1\" HOTCUE=\"{}\"></CUE_V2>\n",
            escape_xml(&cue.label),
            cue.position_ms as f64,
            cue.index,
        ));
    }
    block.push_str("    </ENTRY>");
    block
}

pub fn build_traktor_nml(tracks: &[DjExportTrackDto]) -> String {
    let mut nml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"no\" ?>\n<NML VERSION=\"19\">\n  <HEAD COMPANY=\"www.native-instruments.com\" PROGRAM=\"Traktor\"></HEAD>\n",
    );
    nml.push_str(&format!("  <COLLECTION ENTRIES=\"{}\">\n", tracks.len()));
    for t in tracks {
        nml.push_str(&format_traktor_entry_block(t));
        nml.push('\n');
    }
    nml.push_str("  </COLLECTION>\n</NML>\n");
    nml
}

pub fn upsert_traktor_nml_file(nml_path: &Path, track: &DjExportTrackDto) -> Result<(), String> {
    let (volume, dir, file) = split_traktor_location(&track.path);
    let target_loc = format!(
        "<LOCATION DIR=\"{}\" FILE=\"{}\" VOLUME=\"{}\"",
        escape_xml(&dir),
        escape_xml(&file),
        escape_xml(&volume),
    );
    let mut existing_blocks: Vec<String> = Vec::new();

    if let Ok(existing) = std::fs::read_to_string(nml_path) {
        let mut cursor = 0usize;
        while let Some(rel_start) = existing[cursor..].find("    <ENTRY ") {
            let abs_start = cursor + rel_start;
            if let Some(rel_end) = existing[abs_start..].find("    </ENTRY>") {
                let abs_end = abs_start + rel_end + "    </ENTRY>".len();
                let block = &existing[abs_start..abs_end];
                if !block.contains(&target_loc) {
                    existing_blocks.push(block.to_string());
                }
                cursor = abs_end;
            } else {
                break;
            }
        }
    }

    let total = existing_blocks.len() + 1;
    let mut nml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"no\" ?>\n<NML VERSION=\"19\">\n  <HEAD COMPANY=\"www.native-instruments.com\" PROGRAM=\"Traktor\"></HEAD>\n",
    );
    nml.push_str(&format!("  <COLLECTION ENTRIES=\"{total}\">\n"));
    for block in &existing_blocks {
        nml.push_str(block);
        nml.push('\n');
    }
    nml.push_str(&format_traktor_entry_block(track));
    nml.push('\n');
    nml.push_str("  </COLLECTION>\n</NML>\n");

    atomic_write_string(nml_path, &nml)
}

#[tauri::command]
pub async fn save_mp3_beatgrid_and_cues(
    path: String,
    bpm: f64,
    key: Option<String>,
    beats: Vec<f64>,
    downbeats: Vec<f64>,
    cues: Vec<HotCueDto>,
    bridge_dir: Option<String>,
    title: Option<String>,
    duration_seconds: Option<f64>,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        if !path.to_lowercase().ends_with(".mp3") {
            return Err("ID3v2.3 cue embedding currently supports .mp3 files.".to_string());
        }
        let (grid_bytes, _, _) = encode_serato_beatgrid(&beats, &downbeats, bpm);
        let markers2_bytes = encode_serato_markers2(&cues);
        let markers_legacy_bytes = encode_serato_markers_legacy(&cues);
        write_mp3_tags_internal(
            &path,
            bpm,
            key.as_deref(),
            &grid_bytes,
            Some(&markers2_bytes),
            Some(&markers_legacy_bytes),
        )?;

        if let Some(dir) = bridge_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let resolved_title = title.unwrap_or_else(|| {
                Path::new(&path)
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Track")
                    .to_string()
            });
            let first_downbeat = downbeats
                .first()
                .copied()
                .or_else(|| beats.first().copied())
                .unwrap_or(0.0);
            let track_dto = DjExportTrackDto {
                path: path.clone(),
                title: resolved_title,
                artist: None,
                bpm,
                key,
                duration_seconds: duration_seconds.unwrap_or(0.0),
                first_downbeat_sec: first_downbeat,
                cues,
            };
            let base = Path::new(dir);
            upsert_rekordbox_xml_file(&base.join("eltoolkit-rekordbox.xml"), &track_dto)?;
            upsert_traktor_nml_file(&base.join("eltoolkit-traktor.nml"), &track_dto)?;
        }

        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn export_rekordbox_xml(
    tracks: Vec<DjExportTrackDto>,
    output_path: String,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let xml = build_rekordbox_xml(&tracks);
        atomic_write_string(Path::new(&output_path), &xml)?;
        Ok(output_path)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn export_traktor_nml(
    tracks: Vec<DjExportTrackDto>,
    output_path: String,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let nml = build_traktor_nml(&tracks);
        atomic_write_string(Path::new(&output_path), &nml)?;
        Ok(output_path)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn triseratops_beatgrid_rigid_and_adaptive_encode() {
        let rigid_beats: Vec<f64> = (0..16).map(|i| 0.25 + (i as f64) * 0.5).collect();
        let (bytes, grid_type, markers) = encode_serato_beatgrid(&rigid_beats, &[0.25], 120.0);
        assert_eq!(grid_type, "rigid");
        assert_eq!(markers, 1);
        assert!(!bytes.is_empty());

        let mut drift_beats = Vec::new();
        let mut t = 0.0;
        for _ in 0..8 {
            drift_beats.push(t);
            t += 0.5;
        }
        for _ in 0..12 {
            drift_beats.push(t);
            t += 60.0 / 140.0;
        }
        let (_, drift_type, drift_markers) = encode_serato_beatgrid(&drift_beats, &[0.0], 130.0);
        assert_eq!(drift_type, "adaptive");
        assert!(drift_markers >= 2);
    }

    #[test]
    fn music_gate_rejects_mostly_silent_speech() {
        let mut samples = vec![0.0f32; 44_100 * 4];
        for s in samples.iter_mut().take(8820) {
            *s = 0.2;
        }
        assert!(active_energy_ratio(&samples, 44_100) < 0.2);
    }

    #[test]
    fn id3v23_roundtrip_writes_tbpm_tkey_and_serato_geob() {
        use lofty::config::WriteOptions;
        use lofty::file::TaggedFileExt;
        use lofty::id3::v2::{
            BinaryFrame, ExtendedTextFrame, Frame, FrameId, Id3v2Tag, Id3v2Version,
            TextInformationFrame,
        };
        use lofty::probe::Probe;
        use lofty::tag::{TagExt, TagType};
        use std::borrow::Cow;

        let mut dir = std::env::temp_dir();
        dir.push(format!("eltoolkit_test_id3v23_{}.mp3", std::process::id()));

        let mut frame = vec![0xFFu8, 0xFB, 0x90, 0x00];
        frame.resize(417, 0x00);
        let mut mp3_bytes = Vec::with_capacity(417 * 3);
        for _ in 0..3 {
            mp3_bytes.extend_from_slice(&frame);
        }
        std::fs::write(&dir, &mp3_bytes).unwrap();

        let (grid_bytes, _, _) = encode_serato_beatgrid(&[0.2, 0.7, 1.2, 1.7], &[0.2], 120.0);
        let mut id3v2 = Id3v2Tag::default();
        id3v2.insert(Frame::Text(TextInformationFrame::new(
            FrameId::Valid(Cow::Borrowed("TBPM")),
            lofty::TextEncoding::Latin1,
            "120".to_string(),
        )));
        id3v2.insert(Frame::Text(TextInformationFrame::new(
            FrameId::Valid(Cow::Borrowed("TKEY")),
            lofty::TextEncoding::Latin1,
            "Am".to_string(),
        )));
        id3v2.insert(Frame::UserText(ExtendedTextFrame::new(
            lofty::TextEncoding::UTF8,
            "INITIALKEY".to_string(),
            "Am".to_string(),
        )));
        let mut geob = vec![0x00, 0x00, 0x00];
        geob.extend_from_slice(b"Serato BeatGrid\0");
        geob.extend_from_slice(&grid_bytes);
        id3v2.insert(Frame::Binary(BinaryFrame::new(
            FrameId::Valid(Cow::Borrowed("GEOB")),
            geob,
        )));

        id3v2
            .save_to_path(&dir, WriteOptions::new().use_id3v23(true))
            .unwrap();

        let read_back = Probe::open(&dir).unwrap().read().unwrap();
        let tag = read_back.tag(TagType::Id3v2).unwrap();
        let v2: Id3v2Tag = tag.clone().into();
        assert_eq!(v2.original_version(), Id3v2Version::V3);
        assert_eq!(
            v2.get_text(&FrameId::Valid(Cow::Borrowed("TBPM"))),
            Some("120")
        );
        assert_eq!(
            v2.get_text(&FrameId::Valid(Cow::Borrowed("TKEY"))),
            Some("Am")
        );
        assert!(v2.get(&FrameId::Valid(Cow::Borrowed("GEOB"))).is_some());

        let _ = std::fs::remove_file(&dir);
    }

    fn decode_serato_markers2(raw: &[u8]) -> Vec<HotCueDto> {
        use triseratops::tag::container::{TagContainer, TagFormat};

        let mut container = TagContainer::new();
        if container.parse_markers2(raw, TagFormat::ID3).is_err() {
            return Vec::new();
        }
        container
            .cues()
            .into_iter()
            .filter(|c| c.index <= 7)
            .map(|c| HotCueDto {
                index: c.index,
                position_ms: c.position.millis,
                color_rgb: [c.color.red, c.color.green, c.color.blue],
                label: c.label,
            })
            .collect()
    }

    #[test]
    fn triseratops_markers2_roundtrip_preserves_cues_and_colors() {
        let cues = vec![
            HotCueDto {
                index: 0,
                position_ms: 12_340,
                color_rgb: [0xCC, 0x00, 0x00],
                label: "Intro".to_string(),
            },
            HotCueDto {
                index: 2,
                position_ms: 48_900,
                color_rgb: [0x00, 0xCC, 0xFF],
                label: "Drop 1".to_string(),
            },
        ];
        let encoded = encode_serato_markers2(&cues);
        let decoded = decode_serato_markers2(&encoded);
        assert_eq!(decoded.len(), 2);
        assert_eq!(decoded[0].index, 0);
        assert_eq!(decoded[0].position_ms, 12_340);
        assert_eq!(decoded[0].color_rgb, [0xCC, 0x00, 0x00]);
        assert_eq!(decoded[0].label, "Intro");
        assert_eq!(decoded[1].index, 2);
        assert_eq!(decoded[1].position_ms, 48_900);
        assert_eq!(decoded[1].label, "Drop 1");
    }

    #[test]
    fn incremental_xml_and_nml_upsert_preserves_existing_tracks() {
        let mut dir = std::env::temp_dir();
        dir.push(format!("eltoolkit_bridge_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);

        let rb_path = dir.join("eltoolkit-rekordbox.xml");
        let nml_path = dir.join("eltoolkit-traktor.nml");

        let track_a = DjExportTrackDto {
            path: "C:\\Music\\TrackA.mp3".to_string(),
            title: "Track A".to_string(),
            artist: None,
            bpm: 128.0,
            key: Some("Am".to_string()),
            duration_seconds: 200.0,
            first_downbeat_sec: 0.25,
            cues: vec![HotCueDto {
                index: 0,
                position_ms: 1000,
                color_rgb: [204, 0, 0],
                label: "Cue 1".to_string(),
            }],
        };
        let track_b = DjExportTrackDto {
            path: "C:\\Music\\TrackB.mp3".to_string(),
            title: "Track B".to_string(),
            artist: None,
            bpm: 140.0,
            key: Some("Cm".to_string()),
            duration_seconds: 180.0,
            first_downbeat_sec: 0.1,
            cues: vec![],
        };

        upsert_rekordbox_xml_file(&rb_path, &track_a).unwrap();
        upsert_rekordbox_xml_file(&rb_path, &track_b).unwrap();
        let rb_content = std::fs::read_to_string(&rb_path).unwrap();
        assert!(rb_content.contains("Entries=\"2\""));
        assert!(rb_content.contains("Track A"));
        assert!(rb_content.contains("Track B"));

        // Updating Track A preserves Track B and keeps count at 2
        let mut track_a_v2 = track_a.clone();
        track_a_v2.bpm = 129.0;
        upsert_rekordbox_xml_file(&rb_path, &track_a_v2).unwrap();
        let rb_updated = std::fs::read_to_string(&rb_path).unwrap();
        assert!(rb_updated.contains("Entries=\"2\""));
        assert!(rb_updated.contains("129.00"));
        assert!(rb_updated.contains("Track B"));

        upsert_traktor_nml_file(&nml_path, &track_a).unwrap();
        upsert_traktor_nml_file(&nml_path, &track_b).unwrap();
        let nml_content = std::fs::read_to_string(&nml_path).unwrap();
        assert!(nml_content.contains("ENTRIES=\"2\""));
        assert!(nml_content.contains("TrackA.mp3"));
        assert!(nml_content.contains("TrackB.mp3"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn triseratops_all_four_geob_id3v23_roundtrip_writes_cues_and_grid() {
        let dir = std::env::temp_dir().join("eltoolkit_test_all_geobs.mp3");
        let _ = std::fs::remove_file(&dir);
        // Two consecutive minimal valid MPEG1 Layer III frames (128kbps, 44.1kHz, 417 bytes each)
        let mut frame = vec![0xFF, 0xFB, 0x90, 0x00];
        frame.resize(417, 0);
        let mut mpeg = Vec::with_capacity(834);
        mpeg.extend_from_slice(&frame);
        mpeg.extend_from_slice(&frame);
        std::fs::write(&dir, &mpeg).unwrap();

        use lofty::config::WriteOptions;
        use lofty::file::TaggedFileExt;
        use lofty::id3::v2::{Frame, FrameId, Id3v2Tag, TextInformationFrame};
        use lofty::probe::Probe;
        use lofty::tag::{TagExt, TagType};
        use std::borrow::Cow;

        // Pre-seed stale TBPM & TKEY tags to verify they are cleanly replaced (not duplicated)
        let mut pre_tag = Id3v2Tag::default();
        pre_tag.insert(Frame::Text(TextInformationFrame::new(
            FrameId::Valid(Cow::Borrowed("TBPM")),
            lofty::TextEncoding::UTF8,
            "99".to_string(),
        )));
        pre_tag.insert(Frame::Text(TextInformationFrame::new(
            FrameId::Valid(Cow::Borrowed("TKEY")),
            lofty::TextEncoding::UTF8,
            "Cm".to_string(),
        )));
        pre_tag
            .save_to_path(&dir, WriteOptions::new().use_id3v23(true))
            .unwrap();

        let cues = vec![
            HotCueDto {
                index: 0,
                position_ms: 1500,
                color_rgb: [0xCC, 0x00, 0x00],
                label: "Intro".to_string(),
            },
            HotCueDto {
                index: 1,
                position_ms: 16500,
                color_rgb: [0x00, 0x88, 0xCC],
                label: "Drop".to_string(),
            },
        ];
        let (grid_bytes, _, _) = encode_serato_beatgrid(&[0.5, 1.0, 1.5, 2.0], &[0.5], 128.0);
        let markers2_bytes = encode_serato_markers2(&cues);
        let markers_legacy_bytes = encode_serato_markers_legacy(&cues);

        write_mp3_tags_internal(
            dir.to_str().unwrap(),
            128.0,
            Some("8A"),
            &grid_bytes,
            Some(&markers2_bytes),
            Some(&markers_legacy_bytes),
        )
        .unwrap();

        let parsed = read_existing_cue_tags(dir.to_str().unwrap());
        assert_eq!(parsed.bpm, Some(128.0));
        assert_eq!(parsed.key.as_deref(), Some("8A"));
        assert_eq!(parsed.cues.len(), 2);
        assert_eq!(parsed.cues[0].position_ms, 1500);
        assert_eq!(parsed.cues[0].label, "Intro");
        assert_eq!(parsed.cues[1].position_ms, 16500);
        assert_eq!(parsed.cues[1].label, "Drop");

        let verify_file = Probe::open(&dir).unwrap().read().unwrap();
        let verify_v2: Id3v2Tag = verify_file.tag(TagType::Id3v2).unwrap().clone().into();
        let tbpm_count = verify_v2
            .get_texts(&FrameId::Valid(Cow::Borrowed("TBPM")))
            .map(|it| it.count())
            .unwrap_or(0);
        assert_eq!(tbpm_count, 1);
        assert_eq!(
            verify_v2.get_text(&FrameId::Valid(Cow::Borrowed("TBPM"))),
            Some("128")
        );

        let _ = std::fs::remove_file(&dir);
    }
}
