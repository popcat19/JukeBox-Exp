// pattern-editor.test.ts
//
// Purpose: Verifies note placement, wheel resizing, and hit testing preserve pattern order.

import { afterEach, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { PatternEditor } from "../editor/components/pattern-editor";
import { frameScheduler } from "../editor/core/frame-scheduler";
import { SongDocument } from "../editor/song-document";
import { makeNotePin, Note } from "../synth/notes";
import { Config } from "../synth/synth-config";
import { roundTripSong } from "./test-helpers";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

const fixtureCleanup: (() => void)[] = [];

afterEach(async () => {
	await nextFrame();
	for (const cleanup of fixtureCleanup.splice(0)) cleanup();
	frameScheduler.dispose();
});

function setup(channelKind: "pitch" | "noise" | "mod", interactive = false) {
	window.history.replaceState(null, "", location.pathname);
	const doc = new SongDocument();
	doc.bar = 0;
	doc.channel = channelKind === "pitch" ? 0 : doc.song.pitchChannelCount + (channelKind === "mod" ? doc.song.noiseChannelCount : 0);
	doc.prefs.enableNotePreview = false;
	doc.prefs.notesOutsideScale = true;
	doc.song.channels[doc.channel].bars[0] = 1;
	const pattern = doc.getCurrentPattern()!;
	pattern.notes = [];
	const editor = new PatternEditor(doc, interactive, 0);
	fixtureCleanup.push(() => {
		doc["_history"].resetOnChange();
		if (interactive) {
			document.removeEventListener("mousemove", editor["_whenMouseMoved"]);
			document.removeEventListener("mouseup", editor["_whenCursorReleased"]);
		}
	});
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
	return { pattern, click, tap, press, release, doc, editor, pitchCount };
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

function setupWheel(channelKind: "pitch" | "mod") {
	const fixture = setup(channelKind, true);
	const { editor, pitchCount } = fixture;
	const hover = async (part: number, pitch: number) => {
		document.dispatchEvent(
			new MouseEvent("mousemove", {
				clientX: part * 4,
				clientY: (pitchCount - pitch - 0.5) * 20,
			}),
		);
		await nextFrame();
		return editor["_cursor"].curNote;
	};
	const wheel = (deltaY: number) => {
		const event = new WheelEvent("wheel", { deltaY, cancelable: true });
		editor._svg.dispatchEvent(event);
		expect(event.defaultPrevented).toBeTrue();
	};
	return { ...fixture, hover, wheel };
}

function nextFrame(): Promise<void> {
	return new Promise(resolve => window.requestAnimationFrame(() => resolve()));
}

function noteOrder(notes: readonly Note[]) {
	return notes.map(note => [note.start, note.end, note.pitches[0]]);
}

describe("PatternEditor wheel resizing", () => {
	for (const [edge, part, deltaY, start, end] of [
		["head", 25, -1, 18, 48],
		["head", 25, 1, 30, 48],
		["tail", 43, -1, 24, 54],
		["tail", 43, 1, 24, 42],
		["tail at a midpoint tie", 36, -1, 24, 54],
	] as const) {
		test(`wheel ${deltaY < 0 ? "up" : "down"} moves only the ${edge}`, async () => {
			const { pattern, hover, wheel } = setupWheel("pitch");
			const note = new Note(2, 24, 48, 6);
			pattern.notes.push(note);
			expect(await hover(part, 2)).toBe(note);
			wheel(deltaY);
			expect(noteOrder(pattern.notes)).toEqual([[start, end, 2]]);
		});
	}

	test("wheel respects both bar edges and the minimum note length", async () => {
		const { pattern, hover, wheel, doc } = setupWheel("pitch");
		const barEnd = doc.song.beatsPerBar * Config.partsPerBeat;
		const first = new Note(2, 0, 12, 6);
		const minimum = new Note(2, 24, 30, 6);
		const last = new Note(2, barEnd - 12, barEnd, 6);
		pattern.notes.push(first, minimum, last);
		const before = noteOrder(pattern.notes);
		for (const [part, note, deltaY] of [
			[1, first, -1],
			[25, minimum, 1],
			[barEnd - 1, last, -1],
		] as const) {
			expect(await hover(part, 2)).toBe(note);
			wheel(deltaY);
			expect(noteOrder(pattern.notes)).toEqual(before);
		}
		expect(doc.checkLastChange()).toBeNull();
	});

	test("wheel-down at the head cannot lengthen a short off-grid note or trim its neighbor", async () => {
		const { pattern, hover, wheel, doc } = setupWheel("pitch");
		const neighbor = new Note(2, 20, 24, 6);
		const target = new Note(2, 24, 28, 6);
		pattern.notes.push(neighbor, target);
		expect(await hover(25, 2)).toBe(target);
		const historyLength = window.history.length;
		const hash = window.location.hash;
		wheel(1);
		await nextFrame();
		expect(noteOrder(pattern.notes)).toEqual([[20, 24, 2], [24, 28, 2]]);
		expect(doc.checkLastChange()).toBeNull();
		expect(window.history.length).toBe(historyLength);
		expect(window.location.hash).toBe(hash);
	});

	test("wheel-down at the head clamps an off-grid note to one division", async () => {
		const { pattern, hover, wheel } = setupWheel("pitch");
		const target = new Note(2, 24, 31, 6);
		pattern.notes.push(target);
		expect(await hover(25, 2)).toBe(target);
		wheel(1);
		expect(noteOrder(pattern.notes)).toEqual([[25, 31, 2]]);
	});

	test("wheel-down preserves the lane and retained pin values of a bent mod note", async () => {
		const { pattern, hover, wheel, doc } = setupWheel("mod");
		const target = new Note(2, 24, 36, 3);
		target.pins = [makeNotePin(0, 0, 3), makeNotePin(1, 3, 5), makeNotePin(1, 12, 7)];
		const otherLane = new Note(3, 24, 36, 6);
		pattern.notes.push(target, otherLane);
		expect(await hover(25, 2)).toBe(target);
		wheel(1);
		const expected = [[24, 36, 3], [30, 36, 2]];
		expect(noteOrder(pattern.notes)).toEqual(expected);
		expect(target.pins).toEqual([makeNotePin(0, 0, 5), makeNotePin(1, 6, 7)]);
		const restored = roundTripSong(doc.song).getPattern(doc.channel, doc.bar)!;
		expect(noteOrder(restored.notes)).toEqual(expected);
		expect(restored.notes[1].pins).toEqual(target.pins);
	});

	test("wheel-up tail collision preserves the lane of a bent mod neighbor", async () => {
		const { pattern, hover, wheel } = setupWheel("mod");
		const target = new Note(2, 24, 48, 6);
		const trimmed = new Note(2, 48, 64, 3);
		trimmed.pins = [makeNotePin(0, 0, 3), makeNotePin(1, 3, 5), makeNotePin(1, 16, 7)];
		const otherLane = new Note(3, 49, 66, 6);
		pattern.notes.push(target, trimmed, otherLane);
		expect(await hover(43, 2)).toBe(target);
		wheel(-1);
		expect(noteOrder(pattern.notes)).toEqual([[24, 54, 2], [49, 66, 3], [54, 64, 2]]);
		expect(trimmed.pins).toEqual([makeNotePin(0, 0, 5), makeNotePin(1, 10, 7)]);
	});

	for (const [caseName, otherStart, otherPitch] of [
		["start inversion", 40, 3],
		["equal starts", 42, 1],
	] as const) {
		test(`mod head resize reorders notes with ${caseName}`, async () => {
			const { pattern, hover, wheel, doc } = setupWheel("mod");
			const target = new Note(2, 36, 60, 6);
			const otherLane = new Note(otherPitch, otherStart, 66, 6);
			pattern.notes.push(target, otherLane);
			expect(await hover(39, 2)).toBe(target);
			const observed: number[][][] = [];
			doc.notifier.watch(() => observed.push(noteOrder(pattern.notes)));
			wheel(1);
			const expected = [[otherStart, 66, otherPitch], [42, 60, 2]];
			expect(noteOrder(pattern.notes)).toEqual(expected);
			expect(observed).toEqual([expected]);
			expect(await hover(otherStart + 1, otherPitch)).toBe(otherLane);
			const restored = roundTripSong(doc.song).getPattern(doc.channel, doc.bar)!;
			expect(noteOrder(restored.notes)).toEqual(expected);
		});
	}

	test("mod tail resize removes a covered note and reorders a truncated neighbor", async () => {
		const { pattern, hover, wheel, doc } = setupWheel("mod");
		const target = new Note(2, 24, 48, 6);
		const covered = new Note(2, 48, 49, 6);
		const shifted = new Note(2, 49, 64, 6);
		const otherLane = new Note(1, 51, 66, 6);
		pattern.notes.push(target, covered, shifted, otherLane);
		const before = noteOrder(pattern.notes);
		const channel = doc.channel;
		const bar = doc.bar;
		// Use the session-storage history mode; Happy DOM does not restore hash history reliably.
		window.history.replaceState({ ...window.history.state, bar, channel }, "");
		doc.toggleDisplayBrowserUrl();
		const undoIndex = Number(sessionStorage.getItem("currentUndoIndex"));
		expect(await hover(43, 2)).toBe(target);
		wheel(-1);
		const expected = [[24, 54, 2], [51, 66, 1], [54, 64, 2]];
		expect(noteOrder(pattern.notes)).toEqual(expected);
		expect(noteOrder(roundTripSong(doc.song).getPattern(channel, bar)!.notes)).toEqual(expected);
		await nextFrame();
		expect(Number(sessionStorage.getItem("currentUndoIndex"))).toBe(undoIndex + 1);
		expect(doc["_history"].getHash()).toBe(doc.song.toBase64String());
		doc.undo();
		await new Promise(resolve => setTimeout(resolve, 0));
		expect(noteOrder(doc.getCurrentPattern()!.notes)).toEqual(before);
		doc.redo();
		await new Promise(resolve => setTimeout(resolve, 0));
		expect(noteOrder(doc.getCurrentPattern()!.notes)).toEqual(expected);
	});
});
