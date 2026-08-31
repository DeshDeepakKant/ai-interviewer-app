# Voice provider: Gnani.ai (Vachana)

The spec's "Gyani AI" is **Gnani.ai**, whose speech API is branded **Vachana** (docs at
https://docs.gnani.ai, keys from https://app.gnani.ai). This file records what its documentation says, what the
adapter (`backend/app/voice/gyani.py`) does about it, and what is still unknown. The rest of the app sees only
`SpeechProvider`.

Read on 2026-12-20 from the public docs, and the pages on errors and limits again on 2026-12-29. `make test-live`
passed against the real API on 2026-12-29: a synthesised sentence was transcribed back, silence gave an empty
transcript, and a made-up key was refused so that the next key took over. Everything else here is what the docs
say.

## Authentication

- One header: `X-API-Key-ID: <key>`. Older pages also mention `X-Organization-ID` and `X-API-User-ID`; the
  current pages say they are no longer used.
- Optional `X-API-Request-ID` to correlate requests. We don't send it.

## Speech to text

`POST https://api.vachana.ai/stt/v3`, multipart form:

| Field | Value |
|---|---|
| `audio_file` | The recording. **The format is read from the file name's extension**, so we always send `answer.wav`. |
| `language_code` | `en-IN` (also `hi-IN`, `bn-IN`, `gu-IN`, `kn-IN`, `ml-IN`, `mr-IN`, `pa-IN`, `ta-IN`, `te-IN`) |
| `model` | Optional. Omitted means the default (`prisma-v2.5`); `prisma-v3.0` adds key terms (≤200), a topic (≤1,600 chars) and previous text. |
| `format` | Optional: `verbatim` or `transcribe`. |

- Formats: WAV, MP3, OGG, FLAC, AAC, M4A. **Browser recordings (WebM/Opus) are not on the list**, so the API
  converts every recording with ffmpeg to 16 kHz mono 16-bit WAV first (`app/voice/audio.py`).
- Length: 0.1 to 30 seconds per request; any sample rate (resampled to 16 kHz mono). Longer answers are cut
  into clips of at most 28 s at the quietest moment near each limit, transcribed in order and joined.
- Success: `200 {"success": true, "request_id", "transcript", "model", "processing_time"}`. No speech gives
  `success: true` with an empty transcript. v3.0 may add `truncated: true`.
- **There is no confidence field.** `Transcript.confidence` is `None` for this provider, and the report's
  "low transcription confidence" signal never fires with it.
- A batch API (`/stt/v3/batch/jobs`) takes longer files and WebM/MP4, but took about 32 s for a 6 s sample
  in the docs' example: too slow for a live interview. Not used.

## Text to speech

`POST https://api.vachana.ai/api/v1/tts/inference`, JSON:

```json
{"text": "…", "voice": "Kaveri", "model": "timbre-v2.5", "language": "en-IN",
 "audio_config": {"container": "mp3", "sample_rate": 24000, "bitrate": "128k"}}
```

- Returns the audio bytes directly (we ask for MP3).
- Text up to 2,048 characters; longer text fails with a 500. Our endpoint accepts at most 2,000.
- Voices: Kaveri, Trupti, Devika (female), Pranav, Shlok, Girish (male). Set with `VOICE_NAME`.

## Limits and cost

- **1 request per second per key and account**; some accounts allow only one request in flight. With each key,
  the adapter sends one request at a time, at least a second apart, per API process.
- 5,000 free credits on sign-up. Then STT ₹20 per audio hour, TTS ₹18 per 10,000 characters (before GST).
  A 30-minute interview with 10 spoken answers of a minute each and every question read aloud costs well
  under ₹5.
- The maximum upload size is not documented. Our own limits: 10 MB and 5 minutes per recording.

## Errors

| Status | Body | Adapter |
|---|---|---|
| 400 / 500 (STT) | `{"success": false, "error": {"type", "message"}}` | fail; 500 is retried |
| 400 / 500 (TTS) | `{"success": false, "message", "status_code"}` | fail; 500 is retried |
| 401 / 403 / 429 | `{"detail": {"error_code", "message", "status_code"}}` | 429 retried; 401/403: next key |
| 402 | out of credits; the body is not documented | next key |
| 422 | `{"detail": [ … ]}` | fail |
| 503 / 504 | `{"error", "code", "message"}` | retried |

Retries: up to three, after 1, 2 and 4 s, for 429, 500, 503, 504 and connection errors. There is no
`Retry-After` header. Error bodies are never logged or shown, since they may quote the request; the user sees
"The speech service did not respond. You can type your answer instead."

## Several keys

`VOICE_PROVIDER_API_KEY` takes one key, or several separated by commas. They are used in turn, and when one
fails the next takes over:

- **401, 402, 403** (wrong key, no credit, no access to this service): the next key, at once. The refused key
  is then skipped for 10 minutes, but only for that service. When all keys are refused the request fails;
  later requests still try one key each, so that new credit is noticed.
- **429, 500, 503, 504 and connection errors**: the next key, after the usual wait. More keys do not mean more
  attempts.
- **Anything else**, such as 400 or 422: the request itself is wrong, so no other key is tried.

The log names a refused key by its position ("key 3 of 7"), never by its value. `make test-live` shows which
keys work for text to speech.

Several keys are backups, not extra speed. Gnani's docs say that limits apply "to each API key and to your
account as a whole", and the adapter cannot tell which keys share an account: it paces each key by itself, and
leaves the rest to the retries. How strictly the account limit is enforced is unverified.

## Privacy: open question

The docs' page on data retention was empty when read. We don't know whether Gnani stores recordings, uses
them for training, or where they are processed. **Ask Gnani before real candidates use voice.** Until then,
set `VOICE_PROVIDER=off` for real interviews. The demo deployment has it on.

On our side, recordings exist only during the request: they are written to a temporary folder for ffmpeg,
which is deleted before the response is sent, and are never stored in the database or logs. Only the edited
transcript is kept, as the answer.

## Sources

docs.gnani.ai: `/api/STT/speech-to-text.md`, `/api/STT/limits.md`, `/api/TTS/tts-inference.md`,
`/api/TTS/available-voices.md`, `/api/TTS/limits.md`, `/resources/limits-and-billing.md`,
`/api/introduction/errors.md`.
