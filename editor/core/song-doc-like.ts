// SongDocLike
//
// Purpose: Narrow DOM-free document contract consumed by editor change classes
//
// This module:
// - Decouples editor/changes/* from the DOM-bound SongDocument class
// - Lets headless harnesses and alternative frontends share change classes cleanly
// - Breaks the static type-import cycle between editor/changes/* and editor/song-document.ts

import type { Instrument, Pattern, Song, Synth } from "../../synth";
import type { Change } from "./change";
import type { ChangeNotifier } from "./change-notifier";

export interface SelectionBounds {
	x0: number;
	x1: number;
	y0: number;
	y1: number;
	start: number;
	end: number;
}

export interface SongSelectionLike {
	boxSelectionX0: number;
	boxSelectionX1: number;
	boxSelectionY0: number;
	boxSelectionY1: number;
	patternSelectionStart: number;
	patternSelectionEnd: number;
	patternSelectionActive: boolean;
	scrollToSelectedPattern(): void;
	resetBoxSelection(): void;
	toJSON(): SelectionBounds;
	fromJSON(json: SelectionBounds): void;
}

export interface SongPrefsLike {
	readonly notesOutsideScale: boolean;
	readonly defaultScale: number;
}

export interface SongDocLike {
	song: Song;
	synth: Synth;
	readonly notifier: ChangeNotifier;
	readonly selection: SongSelectionLike;
	readonly prefs: SongPrefsLike;
	channel: number;
	muteEditorChannel: number;
	bar: number;
	recalcChannelNames: boolean;
	recentPatternInstruments: number[][];
	viewedInstrument: number[];
	barScrollPos: number;
	channelScrollPos: number;
	getCurrentPattern(barOffset?: number): Pattern | null;
	getCurrentInstrument(barOffset?: number): number;
	getCurrentInstrumentObj(): Instrument;
	record(change: Change, replace?: boolean, newSong?: boolean): void;
	setDocumentTitle?(title: string): void;
}
