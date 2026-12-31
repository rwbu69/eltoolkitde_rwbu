use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
pub struct AudioMetadataDto {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub year: Option<u32>,
    pub track: Option<u32>,
    pub genre: Option<String>,
    pub duration_seconds: Option<u64>,
}

#[tauri::command]
pub async fn read_audio_tags(path: String) -> Result<AudioMetadataDto, String> {
    tokio::task::spawn_blocking(move || {
        use lofty::file::{AudioFile, TaggedFileExt};
        use lofty::probe::Probe;
        use lofty::tag::Accessor;

        let tagged_file = Probe::open(&path)
            .map_err(|e| format!("Failed to open audio file: {e}"))?
            .read()
            .map_err(|e| format!("Failed to read metadata: {e}"))?;

        let properties = tagged_file.properties();
        let duration = properties.duration().as_secs();

        let tag = tagged_file.primary_tag().or_else(|| tagged_file.first_tag());

        if let Some(tag) = tag {
            Ok(AudioMetadataDto {
                title: tag.title().as_deref().map(str::to_string),
                artist: tag.artist().as_deref().map(str::to_string),
                album: tag.album().as_deref().map(str::to_string),
                year: tag.date().map(|d| d.year as u32),
                track: tag.track(),
                genre: tag.genre().as_deref().map(str::to_string),
                duration_seconds: Some(duration),
            })
        } else {
            Ok(AudioMetadataDto {
                title: None,
                artist: None,
                album: None,
                year: None,
                track: None,
                genre: None,
                duration_seconds: Some(duration),
            })
        }
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
pub async fn write_audio_tags(path: String, tags: AudioMetadataDto) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        use lofty::config::WriteOptions;
        use lofty::file::TaggedFileExt;
        use lofty::probe::Probe;
        use lofty::tag::{Accessor, Tag, TagExt};

        let mut tagged_file = Probe::open(&path)
            .map_err(|e| format!("Failed to open audio file: {e}"))?
            .read()
            .map_err(|e| format!("Failed to read metadata: {e}"))?;

        let tag = match tagged_file.primary_tag_mut() {
            Some(primary_tag) => primary_tag,
            None => {
                let tag_type = tagged_file.primary_tag_type();
                tagged_file.insert_tag(Tag::new(tag_type));
                tagged_file
                    .primary_tag_mut()
                    .ok_or_else(|| "Could not allocate tag".to_string())?
            }
        };

        if let Some(title) = tags.title {
            tag.set_title(title);
        }
        if let Some(artist) = tags.artist {
            tag.set_artist(artist);
        }
        if let Some(album) = tags.album {
            tag.set_album(album);
        }
        if let Some(year) = tags.year {
            tag.set_date(lofty::tag::items::timestamp::Timestamp {
                year: year as u16,
                ..Default::default()
            });
        }
        if let Some(track) = tags.track {
            tag.set_track(track);
        }
        if let Some(genre) = tags.genre {
            tag.set_genre(genre);
        }

        tag.save_to_path(&path, WriteOptions::default())
            .map_err(|e| format!("Failed to save audio tags: {e}"))?;

        Ok(())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[derive(Debug, Serialize, Deserialize)]
pub struct BpmResultDto {
    pub bpm: f64,
    pub confidence: String,
    pub candidates: Vec<f64>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AudioAnalysisDto {
    pub bpm: f64,
    pub confidence: String,
    pub candidates: Vec<f64>,
    pub key: String,
    pub camelot: String,
}

fn compute_dual_band_onsets(samples: &[f32], sample_rate: u32) -> Vec<f32> {
    let window_size = 1024usize;
    let hop_size = 512usize;
    if samples.len() < window_size * 2 {
        return Vec::new();
    }

    // 1-pole low-pass filter at 200 Hz to isolate kick/bass transients from vocals/pads
    let dt = 1.0 / (sample_rate.max(8000) as f32);
    let rc = 1.0 / (2.0 * std::f32::consts::PI * 200.0);
    let alpha = dt / (rc + dt);

    let mut bass = Vec::with_capacity(samples.len());
    let mut high = Vec::with_capacity(samples.len());
    let mut lp = 0.0f32;
    for &s in samples {
        lp += alpha * (s - lp);
        bass.push(lp);
        high.push(s - lp);
    }

    let mut log_bass = Vec::new();
    let mut log_high = Vec::new();
    let mut i = 0usize;
    while i + window_size <= samples.len() {
        let b_rms = (bass[i..i + window_size].iter().map(|&x| x * x).sum::<f32>()
            / window_size as f32)
            .sqrt();
        let h_rms = (high[i..i + window_size].iter().map(|&x| x * x).sum::<f32>()
            / window_size as f32)
            .sqrt();
        log_bass.push((1.0 + 10.0 * b_rms).ln());
        log_high.push((1.0 + 10.0 * h_rms).ln());
        i += hop_size;
    }

    let mut onsets = Vec::with_capacity(log_bass.len());
    onsets.push(0.0);
    for t in 1..log_bass.len() {
        let db = (log_bass[t] - log_bass[t - 1]).max(0.0);
        let dh = (log_high[t] - log_high[t - 1]).max(0.0);
        onsets.push(0.65 * db + 0.35 * dh);
    }
    onsets
}

fn estimate_window_bpm(
    window: &[f32],
    fps: f64,
    min_bpm: f64,
    max_bpm: f64,
) -> Option<(f64, f64)> {
    let min_lag = ((60.0 * fps) / max_bpm).round().max(2.0) as usize;
    let max_lag = ((60.0 * fps) / min_bpm)
        .round()
        .min((window.len() / 2) as f64) as usize;

    if min_lag + 2 >= max_lag || max_lag >= window.len() {
        return None;
    }

    let mean: f32 = window.iter().sum::<f32>() / window.len() as f32;
    let centered: Vec<f32> = window.iter().map(|&v| (v - mean).max(0.0)).collect();

    let autocorr_at = |lag: usize| -> f64 {
        if lag >= centered.len() {
            return 0.0;
        }
        let n = centered.len() - lag;
        let mut sum = 0.0f64;
        for t in 0..n {
            sum += (centered[t] as f64) * (centered[t + lag] as f64);
        }
        sum / (n as f64)
    };

    let mut comb_scores = vec![0.0f64; max_lag + 1];
    let mut best_lag = min_lag;
    let mut best_score = -1.0f64;
    let mut score_sum = 0.0f64;
    let mut score_count = 0usize;

    for lag in min_lag..=max_lag {
        let c1 = autocorr_at(lag);
        let c2 = autocorr_at(lag * 2);
        let c3 = autocorr_at(lag * 3);
        let score = c1 + 0.5 * c2 + 0.25 * c3;
        comb_scores[lag] = score;
        score_sum += score;
        score_count += 1;
        if score > best_score {
            best_score = score;
            best_lag = lag;
        }
    }

    if best_score <= 0.0 || score_count == 0 {
        return None;
    }

    // Parabolic interpolation around best_lag for sub-frame BPM accuracy
    let refined_lag = if best_lag > min_lag && best_lag < max_lag {
        let y0 = comb_scores[best_lag - 1];
        let y1 = comb_scores[best_lag];
        let y2 = comb_scores[best_lag + 1];
        let denom = 2.0 * (y0 - 2.0 * y1 + y2);
        if denom.abs() > 1e-12 {
            let delta = ((y0 - y2) / denom).clamp(-0.5, 0.5);
            (best_lag as f64) + delta
        } else {
            best_lag as f64
        }
    } else {
        best_lag as f64
    };

    let bpm = ((60.0 * fps) / refined_lag).clamp(min_bpm, max_bpm);
    let avg = score_sum / (score_count as f64);
    let clarity = if avg > 0.0 { best_score / avg } else { 1.0 };
    Some((bpm, clarity))
}

fn calculate_tempo_autocorr(
    samples: &[f32],
    sample_rate: u32,
    min_bpm: f64,
    max_bpm: f64,
) -> (f64, String, Vec<f64>) {
    let hop_size = 512usize;
    let onsets = compute_dual_band_onsets(samples, sample_rate);
    if onsets.len() < 32 {
        return (120.0, "low".to_string(), vec![120.0]);
    }

    let fps = (sample_rate as f64) / (hop_size as f64);
    let win_frames = ((12.0 * fps).round() as usize).min(onsets.len());
    let hop_frames = ((6.0 * fps).round() as usize).max(1);

    let mut windows: Vec<(&[f32], f64)> = Vec::new();
    if onsets.len() <= win_frames + hop_frames {
        let energy: f64 = onsets.iter().map(|&x| x as f64).sum::<f64>() / onsets.len() as f64;
        windows.push((&onsets[..], energy));
    } else {
        let mut start = 0usize;
        while start + win_frames <= onsets.len() {
            let slice = &onsets[start..start + win_frames];
            let energy: f64 = slice.iter().map(|&x| x as f64).sum::<f64>() / slice.len() as f64;
            windows.push((slice, energy));
            start += hop_frames;
        }
    }

    // Skip slow/quiet intro windows (< 35% of 75th-percentile onset energy)
    let mut energies: Vec<f64> = windows.iter().map(|(_, e)| *e).collect();
    energies.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let p75 = energies.get((energies.len() * 3) / 4).copied().unwrap_or(0.0);
    let threshold = p75 * 0.35;

    let mut votes: Vec<(f64, f64, f64)> = Vec::new();
    for (slice, energy) in &windows {
        if *energy < threshold && windows.len() > 1 {
            continue;
        }
        if let Some((bpm, clarity)) = estimate_window_bpm(slice, fps, min_bpm, max_bpm) {
            votes.push((bpm, energy * clarity, clarity));
        }
    }

    if votes.is_empty() {
        if let Some((bpm, clarity)) = estimate_window_bpm(&onsets, fps, min_bpm, max_bpm) {
            votes.push((bpm, clarity, clarity));
        } else {
            return (120.0, "low".to_string(), vec![120.0]);
        }
    }

    // Weighted consensus clustering (within +/- 1.5 BPM)
    let mut best_cluster_weight = -1.0f64;
    let mut best_cluster_bpm = votes[0].0;
    let mut best_clarity = votes[0].2;

    for &(center_bpm, _, _) in &votes {
        let mut weight_sum = 0.0f64;
        let mut weighted_bpm = 0.0f64;
        let mut clarity_sum = 0.0f64;
        for &(b, w, c) in &votes {
            if (b - center_bpm).abs() <= 1.5 {
                weight_sum += w;
                weighted_bpm += b * w;
                clarity_sum += c * w;
            }
        }
        if weight_sum > best_cluster_weight {
            best_cluster_weight = weight_sum;
            best_cluster_bpm = weighted_bpm / weight_sum.max(1e-9);
            best_clarity = clarity_sum / weight_sum.max(1e-9);
        }
    }

    let detected_bpm = (best_cluster_bpm * 10.0).round() / 10.0;
    let half_bpm = (detected_bpm / 2.0 * 10.0).round() / 10.0;
    let double_bpm = (detected_bpm * 2.0 * 10.0).round() / 10.0;
    let mut candidates = vec![detected_bpm];
    if half_bpm >= min_bpm {
        candidates.push(half_bpm);
    }
    if double_bpm <= max_bpm {
        candidates.push(double_bpm);
    }

    let confidence = if best_clarity > 2.6 {
        "high".to_string()
    } else if best_clarity > 1.7 {
        "medium".to_string()
    } else {
        "low".to_string()
    };

    (detected_bpm, confidence, candidates)
}

pub fn camelot_for_key(pitch_class: usize, is_minor: bool) -> (&'static str, &'static str) {
    const MAJOR_KEYS: [(&str, &str); 12] = [
        ("C Major", "8B"),
        ("C# Major", "3B"),
        ("D Major", "10B"),
        ("Eb Major", "5B"),
        ("E Major", "12B"),
        ("F Major", "7B"),
        ("F# Major", "2B"),
        ("G Major", "9B"),
        ("Ab Major", "4B"),
        ("A Major", "11B"),
        ("Bb Major", "6B"),
        ("B Major", "1B"),
    ];
    const MINOR_KEYS: [(&str, &str); 12] = [
        ("C Minor", "5A"),
        ("C# Minor", "12A"),
        ("D Minor", "7A"),
        ("Eb Minor", "2A"),
        ("E Minor", "9A"),
        ("F Minor", "4A"),
        ("F# Minor", "11A"),
        ("G Minor", "6A"),
        ("Ab Minor", "1A"),
        ("A Minor", "8A"),
        ("Bb Minor", "3A"),
        ("B Minor", "10A"),
    ];
    let pc = pitch_class % 12;
    if is_minor {
        MINOR_KEYS[pc]
    } else {
        MAJOR_KEYS[pc]
    }
}

fn detect_audio_key_from_samples(samples: &[f32], sample_rate: u32) -> (String, String) {
    if samples.len() < 4096 {
        return ("C Major".to_string(), "8B".to_string());
    }

    // Focus on [15% .. 75%] of decoded audio to skip slow intros AND final-chorus key lifts
    let start_idx = if samples.len() > (sample_rate as usize) * 20 {
        (samples.len() * 15) / 100
    } else {
        0
    };
    let end_idx = if samples.len() > (sample_rate as usize) * 20 {
        (samples.len() * 75) / 100
    } else {
        samples.len()
    };
    let slice = &samples[start_idx..end_idx.max(start_idx + 1)];

    // Decimate to ~11.025 kHz for fast Goertzel chromagram across C2..B5
    let stride = (sample_rate / 11025).max(1) as usize;
    let eff_sr = (sample_rate as f64) / (stride as f64);
    let decimated: Vec<f32> = slice.iter().step_by(stride).copied().collect();

    let frame_len = 4096usize;
    if decimated.len() < frame_len {
        return ("C Major".to_string(), "8B".to_string());
    }

    let mut chroma = [0.0f64; 12];
    let mut frame_count = 0usize;

    // Precompute Goertzel coefficients for MIDI 36 (C2) .. 83 (B5)
    let mut coeffs = [(0usize, 0.0f64); 48];
    for (idx, midi) in (36..84).enumerate() {
        let freq = 440.0 * 2.0f64.powf(((midi as f64) - 69.0) / 12.0);
        let omega = 2.0 * std::f64::consts::PI * freq / eff_sr;
        coeffs[idx] = (midi % 12, 2.0 * omega.cos());
    }

    for frame in decimated.chunks_exact(frame_len).take(180) {
        let energy: f64 = frame.iter().map(|&s| (s as f64) * (s as f64)).sum();
        if energy < 1e-6 {
            continue;
        }
        frame_count += 1;
        for &(pc, coeff) in &coeffs {
            let mut s1 = 0.0f64;
            let mut s2 = 0.0f64;
            for &x in frame {
                let s0 = (x as f64) + coeff * s1 - s2;
                s2 = s1;
                s1 = s0;
            }
            let power = (s1 * s1 + s2 * s2 - coeff * s1 * s2).max(0.0);
            chroma[pc] += power.sqrt();
        }
    }

    if frame_count == 0 {
        return ("C Major".to_string(), "8B".to_string());
    }

    // Temperley (2007) key profiles
    const MAJOR_PROFILE: [f64; 12] = [5.0, 2.0, 3.5, 2.0, 4.5, 4.0, 2.0, 4.5, 2.0, 3.5, 1.5, 4.0];
    const MINOR_PROFILE: [f64; 12] = [5.0, 2.0, 3.5, 4.5, 2.0, 4.0, 2.0, 4.5, 3.5, 2.0, 1.5, 4.0];

    let pearson = |profile: &[f64; 12], shift: usize| -> f64 {
        let mean_c = chroma.iter().sum::<f64>() / 12.0;
        let mean_p = profile.iter().sum::<f64>() / 12.0;
        let mut num = 0.0f64;
        let mut den_c = 0.0f64;
        let mut den_p = 0.0f64;
        for i in 0..12 {
            let dc = chroma[(i + shift) % 12] - mean_c;
            let dp = profile[i] - mean_p;
            num += dc * dp;
            den_c += dc * dc;
            den_p += dp * dp;
        }
        let den = (den_c * den_p).sqrt();
        if den > 1e-12 { num / den } else { -1.0 }
    };

    let mut best_corr = f64::NEG_INFINITY;
    let mut best_pc = 0usize;
    let mut best_minor = false;

    for pc in 0..12 {
        let maj = pearson(&MAJOR_PROFILE, pc);
        if maj > best_corr {
            best_corr = maj;
            best_pc = pc;
            best_minor = false;
        }
        let min = pearson(&MINOR_PROFILE, pc);
        if min > best_corr {
            best_corr = min;
            best_pc = pc;
            best_minor = true;
        }
    }

    let (key_name, camelot) = camelot_for_key(best_pc, best_minor);
    (key_name.to_string(), camelot.to_string())
}

struct SymphoniaTrackDecoder {
    format: Box<dyn symphonia::core::formats::FormatReader>,
    decoder: Box<dyn symphonia::core::codecs::audio::AudioDecoder>,
    track_id: u32,
    sample_rate: u32,
    n_frames: Option<u64>,
}

fn build_codec_registry() -> symphonia::core::codecs::registry::CodecRegistry {
    use symphonia::core::codecs::registry::CodecRegistry;
    use symphonia::core::common::Tier;

    let mut registry = CodecRegistry::new();
    symphonia::default::register_enabled_codecs(&mut registry);
    registry.register_audio_decoder_at_tier::<symphonia_opus::OpusDecoder>(Tier::Fallback);
    registry
}

fn open_symphonia_decoder(path: &str) -> Result<SymphoniaTrackDecoder, String> {
    use symphonia::core::codecs::audio::AudioDecoderOptions;
    use symphonia::core::formats::probe::Hint;
    use symphonia::core::formats::{FormatOptions, TrackType};
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;

    let file = std::fs::File::open(path).map_err(|e| format!("Failed to open audio: {e}"))?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());

    let mut hint = Hint::new();
    if let Some(ext) = std::path::Path::new(path).extension().and_then(|s| s.to_str()) {
        hint.with_extension(ext);
    }

    let format = symphonia::default::get_probe()
        .probe(
            &hint,
            mss,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .map_err(|e| format!("Unsupported format: {e}"))?;

    let track = format
        .default_track(TrackType::Audio)
        .ok_or("No default audio track")?;
    let track_id = track.id;
    let audio_params = track
        .codec_params
        .as_ref()
        .and_then(|p| p.audio())
        .ok_or("Track has no audio codec parameters")?;
    let sample_rate = audio_params.sample_rate.unwrap_or(44100);
    let n_frames = track.num_frames;
    let decoder = build_codec_registry()
        .make_audio_decoder(audio_params, &AudioDecoderOptions::default())
        .map_err(|e| format!("Codec unsupported: {e}"))?;

    Ok(SymphoniaTrackDecoder {
        format,
        decoder,
        track_id,
        sample_rate,
        n_frames,
    })
}

/// Streams mono f32 samples from a decoded Symphonia GenericAudioBufferRef.
/// Uses a zero-copy planar fast-path for `GenericAudioBufferRef::F32` (MP3/AAC/Vorbis/Opus).
/// Returns `false` if the caller requested early stop.
fn for_each_mono_sample(
    decoded: &symphonia::core::audio::GenericAudioBufferRef<'_>,
    interleaved: &mut Vec<f32>,
    mut on_sample: impl FnMut(f32) -> bool,
) -> bool {
    use symphonia::core::audio::{Audio, GenericAudioBufferRef};

    if let GenericAudioBufferRef::F32(buf) = decoded {
        let channels = buf.spec().channels().count().max(1);
        let frames = buf.frames();
        if channels == 1 {
            if let Some(ch0) = buf.plane(0) {
                for &s in ch0 {
                    if !on_sample(s) {
                        return false;
                    }
                }
                return true;
            }
        }
        if channels == 2 {
            if let (Some(left), Some(right)) = (buf.plane(0), buf.plane(1)) {
                for i in 0..frames {
                    if !on_sample((left[i] + right[i]) * 0.5) {
                        return false;
                    }
                }
                return true;
            }
        }
        let inv_ch = 1.0 / (channels as f32);
        for i in 0..frames {
            let mut sum = 0.0f32;
            for ch in 0..channels {
                if let Some(plane) = buf.plane(ch) {
                    sum += plane[i];
                }
            }
            if !on_sample(sum * inv_ch) {
                return false;
            }
        }
        return true;
    }

    let channels = decoded.spec().channels().count().max(1);
    interleaved.clear();
    decoded.copy_to_vec_interleaved(interleaved);
    let inv_ch = 1.0 / (channels as f32);
    for frame in interleaved.chunks(channels) {
        let mono = frame.iter().sum::<f32>() * inv_ch;
        if !on_sample(mono) {
            return false;
        }
    }
    true
}

pub fn decode_mono_f32_sync(path: &str, max_seconds: Option<usize>) -> Result<(Vec<f32>, u32), String> {
    let SymphoniaTrackDecoder {
        mut format,
        mut decoder,
        track_id,
        sample_rate,
        ..
    } = open_symphonia_decoder(path)?;

    let max_samples = max_seconds
        .map(|s| (sample_rate as usize).saturating_mul(s))
        .unwrap_or(usize::MAX);
    let mut mono_samples: Vec<f32> = Vec::with_capacity(
        max_seconds
            .map(|s| (sample_rate as usize).saturating_mul(s).min(4_000_000))
            .unwrap_or(1_024_000),
    );
    let mut interleaved: Vec<f32> = Vec::new();

    while mono_samples.len() < max_samples {
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            Err(symphonia::core::errors::Error::IoError(ref e))
                if e.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(_) => break,
        };

        if packet.track_id != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(_) => continue,
        };

        let keep_going = for_each_mono_sample(&decoded, &mut interleaved, |mono| {
            mono_samples.push(mono);
            mono_samples.len() < max_samples
        });
        if !keep_going {
            break;
        }
    }

    if mono_samples.is_empty() {
        return Err("No audio samples could be decoded".to_string());
    }

    Ok((mono_samples, sample_rate))
}

pub fn analyze_audio_file_sync(
    path: &str,
    min_bpm: f64,
    max_bpm: f64,
) -> Result<AudioAnalysisDto, String> {
    let min_b = min_bpm.clamp(30.0, 300.0);
    let max_b = max_bpm.clamp(min_b + 10.0, 320.0);

    let (mono_samples, sample_rate) = decode_mono_f32_sync(path, Some(90))?;

    let (bpm, confidence, candidates) =
        calculate_tempo_autocorr(&mono_samples, sample_rate, min_b, max_b);
    let (key, camelot) = detect_audio_key_from_samples(&mono_samples, sample_rate);

    Ok(AudioAnalysisDto {
        bpm,
        confidence,
        candidates,
        key,
        camelot,
    })
}

#[tauri::command]
pub async fn detect_audio_bpm(
    path: String,
    min_bpm: Option<f64>,
    max_bpm: Option<f64>,
) -> Result<BpmResultDto, String> {
    tokio::task::spawn_blocking(move || {
        let res = analyze_audio_file_sync(
            &path,
            min_bpm.unwrap_or(60.0),
            max_bpm.unwrap_or(200.0),
        )?;
        Ok(BpmResultDto {
            bpm: res.bpm,
            confidence: res.confidence,
            candidates: res.candidates,
        })
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[derive(Debug, Serialize, Deserialize)]
pub struct WaveformDataDto {
    pub peaks: Vec<f32>,
    pub duration_seconds: f64,
}

pub fn compute_waveform_and_optional_mono(
    path: &str,
    target_buckets: usize,
    collect_mono_max_seconds: Option<usize>,
) -> Result<(Vec<f32>, f64, Vec<f32>, u32), String> {
    let SymphoniaTrackDecoder {
        mut format,
        mut decoder,
        track_id,
        sample_rate: raw_sample_rate,
        n_frames,
    } = open_symphonia_decoder(path)?;
    let sample_rate = raw_sample_rate as f64;

    const MICRO_CHUNK: usize = 256;
    let mut micro_min = 0.0f32;
    let mut micro_max = 0.0f32;
    let mut micro_count = 0;
    let mut intermediate_peaks: Vec<f32> = Vec::new();
    let mut total_samples: usize = 0;
    let mut interleaved: Vec<f32> = Vec::new();

    let max_mono_samples = collect_mono_max_seconds
        .map(|s| s.saturating_mul(raw_sample_rate as usize))
        .unwrap_or(0);
    let mut mono_samples: Vec<f32> = if max_mono_samples > 0 {
        Vec::with_capacity(max_mono_samples.min((raw_sample_rate as usize) * 300))
    } else {
        Vec::new()
    };

    loop {
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            Err(symphonia::core::errors::Error::IoError(ref e))
                if e.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break;
            }
            Err(_) => break,
        };

        if packet.track_id != track_id {
            continue;
        }

        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(_) => continue,
        };

        for_each_mono_sample(&decoded, &mut interleaved, |mono| {
            if max_mono_samples > 0 && mono_samples.len() < max_mono_samples {
                mono_samples.push(mono);
            }
            if mono < micro_min {
                micro_min = mono;
            }
            if mono > micro_max {
                micro_max = mono;
            }
            micro_count += 1;
            total_samples += 1;

            if micro_count >= MICRO_CHUNK {
                intermediate_peaks.push(micro_min);
                intermediate_peaks.push(micro_max);
                micro_min = 0.0;
                micro_max = 0.0;
                micro_count = 0;
            }
            true
        });
    }

    if micro_count > 0 {
        intermediate_peaks.push(micro_min);
        intermediate_peaks.push(micro_max);
    }

    if total_samples == 0 || intermediate_peaks.is_empty() {
        return Err("No audio samples could be decoded".to_string());
    }

    let duration_seconds = if let Some(frames) = n_frames {
        if frames > 0 {
            frames as f64 / sample_rate
        } else {
            total_samples as f64 / sample_rate
        }
    } else {
        total_samples as f64 / sample_rate
    };

    let pairs_count = intermediate_peaks.len() / 2;
    let mut final_peaks = Vec::with_capacity(target_buckets * 2);

    if pairs_count <= target_buckets {
        final_peaks.extend_from_slice(&intermediate_peaks);
    } else {
        let chunk_size = pairs_count as f64 / target_buckets as f64;
        for i in 0..target_buckets {
            let start_idx = (i as f64 * chunk_size).floor() as usize;
            let end_idx = (((i + 1) as f64 * chunk_size).ceil() as usize).min(pairs_count);

            let mut b_min = 0.0f32;
            let mut b_max = 0.0f32;
            for p in start_idx..end_idx {
                let min_val = intermediate_peaks[p * 2];
                let max_val = intermediate_peaks[p * 2 + 1];
                if min_val < b_min {
                    b_min = min_val;
                }
                if max_val > b_max {
                    b_max = max_val;
                }
            }
            final_peaks.push(b_min);
            final_peaks.push(b_max);
        }
    }

    Ok((final_peaks, duration_seconds, mono_samples, raw_sample_rate))
}

#[tauri::command]
pub async fn get_audio_waveform(
    path: String,
    target_peaks: Option<usize>,
) -> Result<WaveformDataDto, String> {
    tokio::task::spawn_blocking(move || {
        let target_buckets = target_peaks.unwrap_or(800).clamp(100, 3000);
        let (final_peaks, duration_seconds, _, _) =
            compute_waveform_and_optional_mono(&path, target_buckets, None)?;

        Ok(WaveformDataDto {
            peaks: final_peaks,
            duration_seconds,
        })
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn camelot_mapping_matches_standard_dj_wheel() {
        assert_eq!(camelot_for_key(0, false), ("C Major", "8B"));
        assert_eq!(camelot_for_key(9, true), ("A Minor", "8A"));
        assert_eq!(camelot_for_key(6, true), ("F# Minor", "11A"));
    }

    #[test]
    fn windowed_bpm_ignores_slow_intro_and_locks_172_bpm() {
        let sr = 44100u32;
        let mut samples = vec![0.0f32; (sr as usize) * 40];
        // First 16s: quiet slow pulse (~80 BPM)
        let slow_step = ((60.0 / 80.0) * sr as f64) as usize;
        let mut pos = 0usize;
        while pos < (sr as usize) * 16 {
            for k in 0..800 {
                if pos + k < samples.len() {
                    samples[pos + k] += 0.1 * (1.0 - k as f32 / 800.0);
                }
            }
            pos += slow_step;
        }
        // Remaining 24s: strong 172 BPM kick pulse
        let fast_step = ((60.0 / 172.0) * sr as f64).round() as usize;
        pos = (sr as usize) * 16;
        while pos < samples.len() {
            for k in 0..1200 {
                if pos + k < samples.len() {
                    let env = 1.0 - k as f32 / 1200.0;
                    let tone = (2.0 * std::f32::consts::PI * 80.0 * (k as f32 / sr as f32)).sin();
                    samples[pos + k] += 0.9 * env * tone;
                }
            }
            pos += fast_step;
        }

        let (bpm, _conf, _cands) = calculate_tempo_autocorr(&samples, sr, 60.0, 200.0);
        assert!((bpm - 172.0).abs() <= 2.0, "expected ~172 BPM, got {bpm}");
    }

    #[test]
    fn key_detector_identifies_a_minor_triad() {
        let sr = 22050u32;
        let len = (sr as usize) * 10;
        let freqs = [220.0f32, 261.63, 329.63, 440.0]; // A3, C4, E4, A4
        let mut samples = Vec::with_capacity(len);
        for i in 0..len {
            let t = i as f32 / sr as f32;
            let val: f32 = freqs
                .iter()
                .map(|&f| (2.0 * std::f32::consts::PI * f * t).sin())
                .sum();
            samples.push(val * 0.2);
        }
        let (key, camelot) = detect_audio_key_from_samples(&samples, sr);
        assert_eq!(key, "A Minor");
        assert_eq!(camelot, "8A");
    }
}
