# fmp4 — non-DASH fallback (F-DL-4)
`split.py in.mp4 outdir` → `video.m4s` / `audio.m4s` via `ffmpeg -c copy -movflags +frag_keyframe+empty_moov+default_base_moof+global_sidx`
(audio `-frag_duration 2000000`), then computes `segment_base` (init = `0-<end of moov>`, index = sidx box range),
codecs (from avcC), bandwidth, frame rate (ffprobe); `check_sidx()` verifies every sidx reference lands on a `moof`.
Test media is generated with ffmpeg lavfi (`testsrc2` + `sine`), see report.
