# Choosing the sound model

Moondog finds the listener's own files by how they sound (`src/integrations/sound-analysis`).
These measurements chose its model and settings on 2026-12-26.

## Quality

The test is 743 English captions of 544 openly licensed songs from the Song Describer dataset.
**Found** is how often the captioned song is among the first 10 results.
**Same artist** is how often a song's nearest neighbor is by the same artist, a rough stand-in for likeness.
Excerpts come from a two-minute clip of each song, and their vectors are averaged.

| Model | Excerpts | Found | Same artist |
|---|---|---|---|
| CLAP2-XXS | 1 × 10 s | 41.7% | 39.9% |
| CLAP2-XXS | 2 × 10 s | 45.9% | 46.8% |
| **CLAP2-XXS** | **3 × 10 s** | **49.4%** | **50.9%** |
| CLAP2-XXS | 3 × 5 s | 46.8% | 50.0% |
| CLAP2-XS | 3 × 10 s | 47.9% | 50.2% |
| CLAP2-S | 1 × 10 s | 41.0% | 42.1% |
| CLAP2-S | 3 × 10 s | 49.1% | 53.2% |
| CLAP2-S | 3 × 5 s | 48.2% | 50.6% |
| MuQ-MuLan | 1 × 10 s | 41.6% | 50.6% |

With three 10-second excerpts, the differences between the three CLAP2 sizes are within the margin of error.
Three excerpts beat one clearly, for every size.
MuQ-MuLan was measured with one excerpt only. There it led CLAP2-S on likeness, and it reads Chinese, which CLAP2 does not.
Its weights are for non-commercial use only.

## Speed and size

Milliseconds for one 10-second excerpt in ONNX Runtime's WebAssembly build, on a 4-core cloud machine:

| Model | 1 thread | 2 | 3 | 4 | Whole download |
|---|---|---|---|---|---|
| **CLAP2-XXS** | 537 | 297 | 239 | 186 | 125 MB |
| CLAP2-XS | 960 | 461 | 371 | 296 | 209 MB |
| CLAP2-S | 1919 | 1036 | 730 | 557 | 431 MB |

The engine uses a quarter of the computer's cores, at most four.

- An 8-bit CLAP2-XXS took 327 ms on one thread and 162 ms on three, with the same quality. LAION doesn't publish one, so Moondog would have to host it or make it on each computer.
- Giving the model three excerpts at once was no faster.

On an Apple M6 Mac, in the packaged app, CLAP2-XXS took about 0.6 s a song for an album of 8, decoding included, or about 10 minutes for 1,000 songs. CLAP2-S took 1.5 s a song.
The process that listened peaked at 495 MB of memory, against 705 MB with CLAP2-S. The model's thread ends after a quiet minute, which gives its memory back.

## Limits of a description

- CLAP2 knows only English, so a description in another script is refused and the host writes it again. A description in another language that uses Latin letters is not caught.
- A search always answers with the closest songs, even if none fits. When they are at least half of the songs heard, the answer says so (`small_library`).
