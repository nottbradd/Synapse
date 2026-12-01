# Asset provenance

The 0.6.0 release uses original additive oscillator synthesis in `src/interaction/note.ts` and `audio.ts`. Its fundamental pitches, harmonic weights, envelopes and bounded identity variation were authored for Synapse. It contains no sampled notification, extracted waveform or third-party recording. The synthesis source and its output are covered by the project's GPL-3.0-only license.

The previous private 0.5.1 build included a recording derived from Codex's notification. No redistribution license for that recording has been established. It is removed from the current source and build. Historical copies and old binary artifacts are excluded from the public repository and release. The source-code license is not permission to redistribute that recording.

The Synapse Switchback uses a stepped charcoal S and two vertically linked oxblood nodes. `src-tauri/icons/source.svg` holds the approved 33-cell master and the dedicated 16 px and 24 px drawings. The in-app mark and the 512 px `icon.png` use transparent padding. The Windows size-specific PNGs and `icon.ico` add a warm-white rim for contrast on shell surfaces. To regenerate them, run `python scripts/build-icons.py` with Pillow installed. The artwork and derivatives share the project license.

UI icons are Lucide (ISC). Geist and Manrope are bundled under the SIL Open Font License 1.1, with their original notices in `src/assets/fonts` and `public/licenses`. See the adjacent font README for upstream URLs. KaTeX's font and code notices are included in the dependency notice bundle.

Screenshots and release footage use temporary synthetic study notes. The navigation prototype is an illustrative reference only and is not shipped or presented as application footage.
