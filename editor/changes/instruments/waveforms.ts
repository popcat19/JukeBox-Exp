// Changes - Instruments - Waveforms
//
// Purpose: Implements undoable changes for spectrum and harmonics waveforms
//
// This module:
// - Handles spectrum and harmonics wave generation and updates

import type { HarmonicsWave, Instrument, SpectrumWave } from "../../../synth";
import { Change } from "../../core/change";
import type { SongDocLike } from "../../core/song-doc-like";

export class ChangeSpectrum extends Change {
	constructor(doc: SongDocLike, instrument: Instrument, spectrumWave: SpectrumWave) {
		super();
		spectrumWave.markCustomWaveDirty();
		instrument.preset = instrument.type;
		doc.notifier.changed();
		this._didSomething();
	}
}

export class ChangeHarmonics extends Change {
	constructor(doc: SongDocLike, instrument: Instrument, harmonicsWave: HarmonicsWave) {
		super();
		harmonicsWave.markCustomWaveDirty();
		instrument.preset = instrument.type;
		doc.notifier.changed();
		this._didSomething();
	}
}
