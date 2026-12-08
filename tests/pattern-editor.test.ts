// pattern-editor.test.ts
//
// Purpose: Verifies note placement and hit testing preserve chronological pattern order.

import { describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { PatternEditor } from "../editor/components/pattern-editor";
import { SongDocument } from "../editor/song-document";
import { Note } from "../synth/notes";
import { Config } from "../synth/synth-config";
import { roundTripSong } from "./test-helpers";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

function setup(channelKind: "pitch" | "noise" | "mod") {
	const doc = new SongDocument();
	doc.bar = 0;
	doc.channel = channelKind === "pitch" ? 0 : doc.song.pitchChannelCount + (channelKind === "mod" ? doc.song.noiseChannelCount : 0);
	doc.prefs.enableNotePreview = false;
	doc.prefs.notesOutsideScale = true;
	doc.song.channels[doc.channel].bars[0] = 1;
	const pattern = doc.getCurrentPattern()!;
	pattern.notes = [];
	const editor = new PatternEditor(doc, false, 0);
	const width = doc.song.beatsPerBar * Config.partsPerBeat * 4;
	const pitchCount = channelKind === "mod" ? Config.modCount : 12;
	const height = pitchCount * 20;
	Object.defineProperties(editor.container, {
		clientWidth: { value: width },
		clientHeight: { value: height },
	});
	editor._svg.getBoundingClientRect = () => new DOMRect(0, 0, width, height);
	Object.assign(editor, {
		_pattern: pattern,
		_editorWidth: width,
		_editorHeight: height,
		_partWidth: 4,
		_pitchCount: pitchCount,
		_pitchHeight: 20,
		_pitchBorder: 0,
		_copiedPins: editor["_copiedPinChannels"][doc.channel],
	});
	const press = (part: number, pitch: number) => {
		const event = new MouseEvent("mousedown", {
			clientX: part * 4,
			clientY: (pitchCount - pitch - 0.5) * 20,
		});
		editor["_whenMousePressed"](event);
	};
	const release = () => editor["_whenCursorReleased"](null);
	const click = (part: number, pitch: number) => {
		press(part, pitch);
		release();
	};
	const tap = (part: number, pitch: number) => {
		const touch = new Touch({
			identifier: 0,
			target: editor._svg,
			clientX: part * 4,
			clientY: (pitchCount - pitch - 0.5) * 20,
		});
		editor["_whenTouchPressed"](new TouchEvent("touchstart", { touches: [touch] }));
		release();
	};
	return { pattern, click, tap, press, release, doc };
}

describe("PatternEditor placement", () => {
	for (const kind of ["pitch", "noise"] as const) {
		test(`${kind}: gap placement keeps notes ordered and subsequent click deletes the intended note`, () => {
			const { pattern, click, doc } = setup(kind);
			const first = new Note(2, 0, 12, 6);
			const last = new Note(2, 48, 60, 6);
			pattern.notes.push(first, last);
			click(25, 2);
			expect(pattern.notes.map(note => note.start)).toEqual([0, 24, 48]);
			const restored = roundTripSong(doc.song).getPattern(doc.channel, doc.bar)!;
			expect(restored.notes.map(note => [note.start, note.end])).toEqual(
				pattern.notes.map(note => [note.start, note.end]),
			);
			click(25, 2);
			expect(pattern.notes).toEqual([first, last]);
		});
	}

	test("touch placement after an existing note preserves chronological order", () => {
		const { pattern, tap } = setup("pitch");
		pattern.notes.push(new Note(2, 0, 12, 6));
		tap(25, 2);
		expect(pattern.notes.map(note => note.start)).toEqual([0, 24]);
	});

	test("mod: placement order uses the preview start, not the cursor time or another lane's extent", () => {
		const { pattern, press, release } = setup("mod");
		const first = new Note(2, 0, 12, 6);
		const otherLane = new Note(1, 27, 48, 6);
		const last = new Note(2, 48, 60, 6);
		pattern.notes.push(first, otherLane, last);
		press(29, 2);
		expect(pattern.notes.map(note => note.start)).toEqual([0, 24, 27, 48]);
		release();
	});
});
