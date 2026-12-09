// song-editor-prompt-routing.test.ts
//
// Purpose: Exercises SongEditor prompt reconciliation, stage Escape, and Navigator key isolation.

import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { Window } from "happy-dom";
import type { KeyboardHandlerHost } from "../editor/core/keyboard-handler";
import type { PromptEditorRefs } from "../editor/core/prompt-manager";
import type { PaneOwner } from "../editor/navigator/ownership";
import type { DetachedPane } from "../editor/navigator/navigator-runtime";
import type { SongEditor } from "../editor/song-editor";

const loadModules = async () => ({
	...(await import("../editor/song-editor")),
	...(await import("../editor/song-document")),
	...(await import("../editor/core/application-router")),
	...(await import("../editor/core/keyboard-handler")),
	...(await import("../editor/core/prompt-manager")),
	...(await import("../editor/navigator/navigator-runtime")),
	...(await import("../editor/navigator/navigator-detached-host")),
	...(await import("../editor/navigator/navigator-shell")),
	...(await import("../editor/navigator/navigator-route-host")),
	...(await import("../editor/navigator/route-catalog")),
	...(await import("../editor/navigator/native-panes")),
	...(await import("../editor/components/command-palette")),
});

let modules: Awaited<ReturnType<typeof loadModules>>;
let ownsDom = false;
beforeAll(async () => {
	ownsDom = !GlobalRegistrator.isRegistered;
	if (ownsDom) GlobalRegistrator.register();
	modules = await loadModules();
});
afterAll(async () => {
	if (ownsDom) await GlobalRegistrator.unregister();
});

interface PromptWiring {
	_lastPrompt: string | null;
	_lastPromptOwner: PaneOwner | null;
	_pendingPromptChange: { requested: string | null } | null;
	_onDetachedPaneClosed(owner: PaneOwner): void;
	_onDocPromptChange(): void;
	_closeNavigatorMode(): Promise<boolean>;
	_createCommandPalette(): InstanceType<typeof modules.CommandPalette>;
}

function setup(beforeNavigatorOpen: () => Promise<void> = async () => {}) {
	const removeListeners: (() => void)[] = [];
	const createFixture = <T>(create: () => T): T => {
		const targets = [window, document] as const;
		const registrations = targets.map((target) => {
			const add = target.addEventListener;
			const descriptor = Object.getOwnPropertyDescriptor(target, "addEventListener");
			Object.defineProperty(target, "addEventListener", {
				configurable: true,
				value(
					type: string,
					listener: EventListener,
					options?: boolean | AddEventListenerOptions,
				) {
					add.call(target, type, listener, options);
					removeListeners.push(() => target.removeEventListener(type, listener, options));
				},
			});
			return () => {
				if (descriptor) Object.defineProperty(target, "addEventListener", descriptor);
				else Reflect.deleteProperty(target, "addEventListener");
			};
		});
		try {
			return create();
		} finally {
			for (const restore of registrations) restore();
		}
	};
	const doc = createFixture(() => new modules.SongDocument());
	const mainLayer = document.createElement("div");
	mainLayer.tabIndex = 0;
	const promptContainer = document.createElement("div");
	promptContainer.className = "promptContainer";
	mainLayer.append(promptContainer);
	document.body.append(mainLayer);
	const editor = Object.create(modules.SongEditor.prototype) as SongEditor & PromptWiring;
	const refocusStage = () => mainLayer.focus();
	const songTitleInputBox = document.createElement("input");
	mainLayer.append(songTitleInputBox);
	const manager = createFixture(
		() =>
			new modules.PromptManager(
				{ doc, mainLayer, promptContainer, refocusStage, onLayoutChanged: () => {} },
				{} as PromptEditorRefs,
			),
	);
	const shell = new modules.NavigatorShell(
		"Navigator",
		() => {},
		() => {
			void editor._closeNavigatorMode();
		},
	);
	shell.setDockController(manager.dockController);
	promptContainer.append(shell.container);
	const legacy = new modules.LegacyPromptPaneFactory(
		manager,
		() => editor._closeNavigatorMode(),
		async () => {},
	);
	const native = new modules.NativePaneFactory(
		doc,
		{} as PromptEditorRefs,
		() => editor._closeNavigatorMode(),
		async () => {},
	);
	const runtime = new modules.NavigatorRuntime(shell, (route) =>
		native.supports(route) ? native.create(route) : legacy.create(route),
		(owner) => editor._onDetachedPaneClosed(owner),
	);
	const routes: string[] = [];
	const openerEffects: string[] = [];
	const shortcuts: string[] = [];
	const router = new modules.ApplicationRouter({
		openGlobal: ({ scope }) => manager.open(scope),
		navigator: {
			canOpen: (route) => {
				const result = modules.getNavigatorRouteAvailability(route.paneId, doc.getCurrentInstrumentObj());
				return result.available ? undefined : result.error;
			},
			open: async (route, observation) => {
				routes.push(route.paneId);
				await beforeNavigatorOpen();
				return runtime.open(route, observation);
			},
			onAttachedOpen: (route) => {
				openerEffects.push(`publish:${route.paneId}`);
				editor._lastPromptOwner = runtime.attachedOwner;
				editor._lastPrompt = doc.prompt = route.paneId;
			},
			focus: () => {
				openerEffects.push("focus");
				shell.focus();
			},
		},
	});
	const fields = {
		doc,
		mainLayer,
		refocusStage,
		songTitleInputBox,
		panSliderInputBox: null,
		pwmSliderInputBox: null,
		detuneSliderInputBox: null,
		instrumentVolumeSliderInputBox: null,
		tempoStepper: null,
		loopEditor: { setLoopAt: () => {} },
		barScrollBar: { animatePlayhead: () => {} },
		togglePlay: () => shortcuts.push("play"),
		renderInstrumentBar: () => {},
		_promptManager: manager,
		_navigatorShell: shell,
		_navigatorRuntime: runtime,
		_applicationRouter: router,
		_lastPrompt: null,
		_lastPromptOwner: null,
		_pendingPromptChange: null,
		_promptContainer: promptContainer,
		setCtrlHeld: () => {},
		setShiftHeld: () => {},
		muteEditor: {},
		patternEditor: {
			setTrackerMode: (active: boolean) => shortcuts.push(`tracker:${active}`),
			handleTrackerKey: (event: KeyboardEvent) => {
				shortcuts.push(`tracker-key:${event.key}`);
				event.preventDefault();
				return true;
			},
		},
		openCommandPalette: () => shortcuts.push("palette"),
		keyboardLayout: { handleKeyEvent: () => {} },
		envelopeEditor: {
			rerenderExtraSettings: () => {},
			pitchStartBoxes: [],
			pitchEndBoxes: [],
			perEnvelopeLowerBoundBoxes: [],
			perEnvelopeUpperBoundBoxes: [],
			randomStepsBoxes: [],
			LFOStepsBoxes: [],
		},
	};
	for (const [name, value] of Object.entries(fields)) {
		Object.defineProperty(editor, name, { value, writable: true });
	}
	const watcher = () => editor._onDocPromptChange();
	doc.notifier.watch(watcher);
	const keyboard = new modules.KeyboardHandler(editor as KeyboardHandlerHost);
	Object.defineProperty(editor, "_keyboardHandler", { value: keyboard });
	mainLayer.addEventListener("keydown", keyboard.handleKeyDown);
	const handleGlobalKeyDown = (event: KeyboardEvent) => editor.handleGlobalKeyDown(event);
	document.addEventListener("keydown", handleGlobalKeyDown);
	removeListeners.push(() => document.removeEventListener("keydown", handleGlobalKeyDown));
	return {
		editor,
		doc,
		mainLayer,
		promptContainer,
		songTitleInputBox,
		shell,
		routes,
		openerEffects,
		router,
		runtime,
		manager,
		shortcuts,
		async dispose() {
			try {
				doc.notifier.unwatch(watcher);
				await runtime.closeNavigator();
				while (manager.standalonePrompt !== null) manager.close(manager.standalonePrompt);
				manager.dockController.dispose();
				shell.dispose();
				mainLayer.remove();
			} finally {
				for (const remove of removeListeners) remove();
			}
		},
	};
}

function press(target: HTMLElement, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
	const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
	target.dispatchEvent(event);
	return event;
}

function escape(target: HTMLElement, isComposing = false): void {
	press(target, "Escape", { isComposing });
}

function movePointerToStage(stage: HTMLElement): void {
	// Happy DOM has no layout hit testing.
	const hitTest = document.elementFromPoint;
	document.elementFromPoint = () => stage;
	try {
		stage.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
	} finally {
		document.elementFromPoint = hitTest;
	}
}

async function flushPromptChanges(doc: SongEditor["doc"]): Promise<void> {
	doc.notifier.notifyWatchers();
	await new Promise<void>((resolve) => setTimeout(resolve, 5));
	doc.notifier.notifyWatchers();
}

const browserRoute = { paneId: "instrumentBrowser" };

function openBrowserFromPalette(palette: InstanceType<typeof modules.CommandPalette>): void {
	palette.open();
	const input = palette.container.querySelector("input")!;
	input.value = "instruments";
	input.dispatchEvent(new Event("input", { bubbles: true }));
	press(input, "Enter");
}

function openerFocus(type: "focus" | "blur"): void {
	// Happy DOM does not model switching top-level browser windows.
	window.dispatchEvent(new FocusEvent(type));
}


async function detachInstrumentBrowser(
	{ router, runtime }: Pick<ReturnType<typeof setup>, "router" | "runtime">,
	host: InstanceType<typeof modules.NavigatorShell>,
	focus: () => void,
): Promise<DetachedPane> {
	await router.routePrompt(browserRoute.paneId);
	const detached = await runtime.detach(
		(owner, _host, close) => ({ identity: owner.identity, focus, close }),
		host,
	);
	if (detached === null) throw new Error("Instrument Browser did not detach");
	return detached;
}

async function popOutInstrumentBrowser(
	fixture: ReturnType<typeof setup>,
	requestFocus: (activate: () => void) => void,
) {
	const popup = new Window();
	let focused = false;
	popup.document.hasFocus = () => focused;
	const activate = () => {
		focused = true;
		popup.dispatchEvent(new popup.FocusEvent("focus"));
	};
	popup.focus = () => requestFocus(activate);
	await fixture.router.routePrompt(browserRoute.paneId);
	const open = window.open;
	window.open = (() => popup) as unknown as typeof window.open;
	try {
		fixture.editor.popoutCurrentPrompt();
	} finally {
		window.open = open;
	}
	await flushPromptChanges(fixture.doc);
	const detached = fixture.runtime.findDetached(browserRoute);
	if (detached === null) throw new Error("Instrument Browser did not detach");
	return { popup, detached, activate };
}

const scopes = [
	["stringSustain", ".sustainPrompt"],
	["sampleLoadingStatus", ".sampleLoadingStatusPrompt"],
] as const;

describe("SongEditor legacy Navigator close actions", () => {
	const beatsRoute = { paneId: "beatsPerBar" };
	const commitBeats = (root: HTMLElement, beats: number): void => {
		root.querySelector("input")!.value = String(beats);
		Array.from(root.querySelectorAll("button")).find((button) => button.textContent === "Commit")!.click();
	};

	async function popOut(
		fixture: ReturnType<typeof setup>,
		scope: string,
		context?: import("../editor/navigator/contracts").SerializableValue,
	): Promise<Window> {
		const popup = new Window();
		// A directly constructed Happy DOM window has no browser opener.
		popup.close = () => {
			Object.defineProperty(popup, "closed", { value: true });
		};
		await fixture.router.routePrompt(scope, context);
		const originalOpen = window.open;
		window.open = (() => popup) as unknown as typeof window.open;
		try {
			fixture.editor.popoutCurrentPrompt();
		} finally {
			window.open = originalOpen;
		}
		await flushPromptChanges(fixture.doc);
		return popup;
	}

	function countRecords(doc: SongEditor["doc"]): () => number {
		let records = 0;
		const record = doc.record.bind(doc);
		doc.record = (...args) => {
			records++;
			record(...args);
		};
		return () => records;
	}

	test("attached Beats per Bar commits once and returns focus to the stage", async () => {
		const { doc, editor, manager, router, runtime, shell, mainLayer, dispose } = setup();
		try {
			await router.routePrompt(beatsRoute.paneId);
			await flushPromptChanges(doc);
			const root = manager.navigatorPrompt!.container;
			root.querySelector("input")!.focus();
			const before = doc.song.beatsPerBar;
			const after = before === 7 ? 6 : 7;
			const historyLength = window.history.length;
			const records = countRecords(doc);
			commitBeats(root, after);
			await flushPromptChanges(doc);
			expect(doc.song.beatsPerBar).toBe(after);
			expect(records()).toBe(1);
			expect(runtime.attachedPaneId).toBeNull();
			expect(shell.container.hidden).toBeTrue();
			expect(root.isConnected).toBeFalse();
			expect(doc.prompt).toBeNull();
			expect(editor._lastPrompt).toBeNull();
			expect(document.activeElement === mainLayer).toBeTrue();
			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
			expect(window.history.length).toBe(historyLength + 1);
			expect(window.history.state?.canUndo).toBeTrue();
		} finally {
			await dispose();
		}
	});

	test("restored Beats per Bar commits through attached close authority when detached binding fails", async () => {
		const fixture = setup();
		const { doc, editor, manager, router, runtime, shell, mainLayer, dispose } = fixture;
		const prototype = modules.NavigatorDetachedHost.prototype;
		const bind = prototype.bind;
		try {
			await router.routePrompt(beatsRoute.paneId);
			const root = manager.navigatorPrompt!.container;
			prototype.bind = () => { throw new Error("detached binding failed"); };
			const popup = await popOut(fixture, beatsRoute.paneId);
			expect(popup.closed).toBeTrue();
			expect(runtime.findDetached(beatsRoute)).toBeNull();
			expect(runtime.attachedPaneId).toBe(beatsRoute.paneId);
			expect(shell.container.querySelector("[data-navigator-scope]") === root).toBeTrue();
			root.querySelector("input")!.focus();
			const beats = doc.song.beatsPerBar === 7 ? 6 : 7;
			const records = countRecords(doc);
			commitBeats(root, beats);
			await flushPromptChanges(doc);
			expect(records()).toBe(1);
			expect(doc.song.beatsPerBar).toBe(beats);
			expect(runtime.attachedPaneId).toBeNull();
			expect(root.isConnected).toBeFalse();
			expect(doc.prompt).toBeNull();
			expect(editor._lastPrompt).toBeNull();
			expect(document.activeElement === mainLayer).toBeTrue();
		} finally {
			prototype.bind = bind;
			await dispose();
		}
	});

	for (const attached of [null, "addExternal"]) {
		test(`non-persisted Beats per Bar pagehide completes detached close with attached: ${attached}`, async () => {
			const fixture = setup();
			const { doc, editor, manager, router, runtime, shell, songTitleInputBox, dispose } = fixture;
			try {
				const popup = await popOut(fixture, beatsRoute.paneId);
				const root = manager.navigatorPrompt!.container;
				expect(root.isConnected).toBeTrue();
				if (attached !== null) await router.routePrompt(attached);
				const attachedRoot = shell.container.querySelector("[data-navigator-scope]");
				songTitleInputBox.focus();
				popup.dispatchEvent(new popup.PageTransitionEvent("pagehide"));
				await flushPromptChanges(doc);
				expect(runtime.findDetached(beatsRoute)).toBeNull();
				expect(root.isConnected).toBeFalse();
				expect(runtime.attachedPaneId).toBe(attached);
				expect(doc.prompt).toBe(attached);
				expect(editor._lastPrompt).toBe(attached);
				expect(document.activeElement === songTitleInputBox).toBeTrue();
				if (attached !== null) {
					expect(attachedRoot?.isConnected).toBeTrue();
					expect(shell.container.querySelector("[data-navigator-scope]") === attachedRoot).toBeTrue();
				} else {
					doc.prompt = beatsRoute.paneId;
					await flushPromptChanges(doc);
					expect(runtime.attachedPaneId).toBe(beatsRoute.paneId);
					expect(manager.navigatorPrompt!.container === root).toBeFalse();
				}
			} finally {
				await runtime.findDetached(beatsRoute)?.close();
				await dispose();
			}
		});
	}

	test("Escape inside detached Keyboard Shortcuts closes its own pane through the legacy callback", async () => {
		const fixture = setup();
		const { doc, router, runtime, shell, dispose } = fixture;
		const route = { paneId: "keyboardShortcuts" };
		try {
			const popup = await popOut(fixture, route.paneId);
			await router.routePrompt("addExternal");
			await flushPromptChanges(doc);
			const openerRoot = shell.container.querySelector("[data-navigator-scope]");
			escape(popup.document.querySelector<HTMLInputElement>("[data-navigator-scope] input")!);
			await flushPromptChanges(doc);
			expect(popup.closed).toBeTrue();
			expect(runtime.findDetached(route)).toBeNull();
			expect(runtime.attachedPaneId).toBe("addExternal");
			expect(shell.container.querySelector("[data-navigator-scope]") === openerRoot).toBeTrue();
			expect(doc.prompt).toBe("addExternal");
		} finally {
			await runtime.findDetached(route)?.close();
			await dispose();
		}
	});

	test("detached close preserves the independently rooted native pane with the same scope and different context", async () => {
		const fixture = setup();
		const { doc, editor, runtime, dispose } = fixture;
		const first = { paneId: "addExternal" };
		const second = { ...first, context: { variant: 1 } };
		try {
			const firstPopup = await popOut(fixture, first.paneId);
			const secondPopup = await popOut(fixture, second.paneId, second.context);
			const firstRoot = firstPopup.document.querySelector("[data-navigator-scope]");
			const secondRoot = secondPopup.document.querySelector("[data-navigator-scope]");
			expect(firstRoot?.isConnected).toBeTrue();
			expect(secondRoot?.isConnected).toBeTrue();
			expect(firstRoot === secondRoot).toBeFalse();
			expect(await runtime.findDetached(first)?.close()).toBeTrue();
			expect(firstPopup.closed).toBeTrue();
			expect(secondPopup.closed).toBeFalse();
			expect(secondRoot?.isConnected).toBeTrue();
			expect(secondPopup.document.querySelector("[data-navigator-scope]") === secondRoot).toBeTrue();
			expect(doc.prompt).toBe(second.paneId);
			expect(editor._lastPrompt).toBe(second.paneId);
		} finally {
			await runtime.findDetached(first)?.close();
			await runtime.findDetached(second)?.close();
			await dispose();
		}
	});

	for (const beforeWatcher of [true, false]) {
		test(`detached Beats per Bar reopens after route denial with pagehide ${beforeWatcher ? "before watcher" : "while pending"}`, async () => {
			const fixture = setup();
			const { doc, editor, manager, router, runtime, routes, openerEffects, songTitleInputBox, dispose } = fixture;
			const unavailable = "drumsetSettings";
			try {
				const popup = await popOut(fixture, beatsRoute.paneId);
				const root = manager.navigatorPrompt!.container;
				const detached = runtime.findDetached(beatsRoute)!;
				const closeObservations: (string | null | undefined)[][] = [];
				const onClosed = editor._onDetachedPaneClosed.bind(editor);
				editor._onDetachedPaneClosed = (owner) => {
					onClosed(owner);
					closeObservations.push([doc.prompt, editor._pendingPromptChange?.requested]);
				};
				songTitleInputBox.focus();
				routes.length = 0;
				openerEffects.length = 0;
				const routePrompt = spyOn(router, "routeNavigatorPrompt");
				doc.prompt = unavailable;
				popup.dispatchEvent(new popup.PageTransitionEvent("pagehide"));
				if (beforeWatcher) await Promise.resolve();
				await flushPromptChanges(doc);
				expect(closeObservations).toEqual([[unavailable, beforeWatcher ? undefined : unavailable]]);
				expect(runtime.findDetached(beatsRoute)).toBeNull();
				expect(root.isConnected).toBeFalse();
				expect(await detached.close()).toBeTrue();
				expect(closeObservations).toHaveLength(1);
				expect(openerEffects).toEqual([]);
				expect(document.activeElement === songTitleInputBox).toBeTrue();
				const afterDenial = {
					prompt: doc.prompt,
					lastPrompt: editor._lastPrompt,
					hasRollbackOwner: editor._lastPromptOwner !== null,
				};
				doc.prompt = beatsRoute.paneId;
				await flushPromptChanges(doc);
				expect({
					afterDenial,
					attached: runtime.attachedPaneId,
					routes,
					requests: routePrompt.mock.calls,
				}).toEqual({
					afterDenial: { prompt: null, lastPrompt: null, hasRollbackOwner: false },
					attached: beatsRoute.paneId,
					routes: [beatsRoute.paneId],
					requests: [[unavailable], [beatsRoute.paneId]],
				});
				expect(manager.navigatorPrompt!.container === root).toBeFalse();
			} finally {
				await runtime.findDetached(beatsRoute)?.close();
				await dispose();
			}
		});
	}

	for (const state of ["different scope", "new request", "pending request", "queued request", "queued close"] as const) {
		test(`detached close preserves ${state}`, async () => {
			const gate = Promise.withResolvers<void>();
			let blocked = false;
			const fixture = setup(() => blocked ? gate.promise : Promise.resolve());
			const { doc, editor, runtime, dispose } = fixture;
			try {
				await popOut(fixture, beatsRoute.paneId);
				if (state === "different scope") {
					await popOut(fixture, "keyboardShortcuts");
				} else {
					blocked = true;
					doc.prompt = "keyboardShortcuts";
					if (state !== "new request") doc.notifier.notifyWatchers();
					if (state === "queued request" || state === "queued close") {
						doc.prompt = state === "queued request" ? beatsRoute.paneId : null;
						doc.notifier.notifyWatchers();
					}
				}
				const mirror = doc.prompt;
				const owner = editor._lastPromptOwner;
				expect(await runtime.findDetached(beatsRoute)?.close()).toBeTrue();
				expect(doc.prompt).toBe(mirror);
				expect(editor._lastPromptOwner === (state === "different scope" ? owner : null)).toBeTrue();
				gate.resolve();
				await flushPromptChanges(doc);
				const attached = state === "queued close" || state === "different scope" ? null : mirror;
				expect(runtime.attachedPaneId).toBe(attached);
				expect(doc.prompt).toBe(state === "different scope" ? mirror : attached);
			} finally {
				gate.resolve();
				await flushPromptChanges(doc);
				await runtime.findDetached({ paneId: "keyboardShortcuts" })?.close();
				await runtime.findDetached(beatsRoute)?.close();
				await dispose();
			}
		});
	}

	for (const attached of ["addExternal", "keyboardShortcuts", null]) {
		test(`detached Beats per Bar commits and closes only itself with attached: ${attached}`, async () => {
			const fixture = setup();
			const { doc, editor, manager, router, runtime, shell, songTitleInputBox, dispose } = fixture;
			try {
				const popup = await popOut(fixture, beatsRoute.paneId);
				const prompt = manager.navigatorPrompt!;
				const root = prompt.container;
				expect(runtime.findDetached(beatsRoute)).not.toBeNull();
				expect(popup.document.querySelector("[data-navigator-scope]") === root).toBeTrue();
				if (attached !== null) await router.routePrompt(attached);
				await flushPromptChanges(doc);
				const attachedRoot = shell.container.querySelector("[data-navigator-scope]");
				const before = doc.song.beatsPerBar;
				const after = before === 7 ? 6 : 7;
				const historyLength = window.history.length;
				const records = countRecords(doc);
				songTitleInputBox.focus();
				commitBeats(root, after);
				await flushPromptChanges(doc);
				expect(doc.song.beatsPerBar).toBe(after);
				expect(records()).toBe(1);
				expect(runtime.attachedPaneId).toBe(attached);
				expect(runtime.findDetached(beatsRoute)).toBeNull();
				expect(popup.closed).toBeTrue();
				expect(root.isConnected).toBeFalse();
				expect(manager.navigatorPrompt === prompt).toBeFalse();
				expect(shell.container.querySelector("[data-navigator-scope]") === attachedRoot).toBeTrue();
				expect(doc.prompt).toBe(attached);
				expect(editor._lastPrompt).toBe(attached);
				expect(document.activeElement === songTitleInputBox).toBeTrue();
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
				expect(window.history.length).toBe(historyLength + 1);
				expect(window.history.state?.canUndo).toBeTrue();
				if (attached === null) {
					doc.prompt = beatsRoute.paneId;
					await flushPromptChanges(doc);
					expect(runtime.attachedPaneId).toBe(beatsRoute.paneId);
					expect(manager.navigatorPrompt!.container === root).toBeFalse();
				}
			} finally {
				await runtime.findDetached(beatsRoute)?.close();
				await dispose();
			}
		});
	}
});

describe("SongEditor detached Navigator routing", () => {
	for (const [attached, returnTiming] of [
		["addExternal", "early return"], ["addExternal", "early blur"], [null, "late blur"],
	] as const) {
		test(`palette return restores stage with attached: ${attached}, ${returnTiming}`, async () => {
			const fixture = setup();
			const { editor, doc, mainLayer, router, runtime, shell, routes, openerEffects, dispose } = fixture;
			const palette = editor._createCommandPalette();
			mainLayer.append(palette.container);
			try {
				await popOutInstrumentBrowser(fixture, (activate) => {
					if (returnTiming !== "late blur") openerFocus("blur");
					activate();
					if (returnTiming === "early return") openerFocus("focus");
				});
				if (attached === null) await editor._closeNavigatorMode();
				else await router.routePrompt(attached);
				const pane = shell.container.querySelector("[data-navigator-scope]");
				openerEffects.length = 0;
				routes.length = 0;
				const stageFocuses: Event[] = [];
				mainLayer.addEventListener("focus", (event) => stageFocuses.push(event));
				openBrowserFromPalette(palette);
				await flushPromptChanges(doc);
				expect(palette.isOpen).toBeFalse();
				if (returnTiming !== "early return") {
					expect(stageFocuses).toHaveLength(0);
					if (returnTiming === "late blur") openerFocus("blur");
					openerFocus("focus");
				}
				expect(document.activeElement === mainLayer).toBeTrue();
				expect(stageFocuses).toHaveLength(1);
				expect(runtime.attachedPaneId).toBe(attached);
				expect(shell.container.querySelector("[data-navigator-scope]") === pane).toBeTrue();
				expect(openerEffects).toEqual([]);
				const event = press(document.activeElement as HTMLElement, "o", { keyCode: 79, ctrlKey: true });
				expect(event.defaultPrevented).toBeTrue();
				expect(routes).toEqual([browserRoute.paneId, "import"]);
			} finally {
				palette.close();
				await runtime.findDetached(browserRoute)?.close();
				await dispose();
			}
		});
	}

	for (const activation of ["no-op", "later same popup", "wrong popup", "exit"] as const) {
		test(`palette return is not armed after ${activation}`, async () => {
			const fixture = setup();
			const { editor, doc, mainLayer, runtime, dispose } = fixture;
			const palette = editor._createCommandPalette();
			mainLayer.append(palette.container);
			const other = new Window();
			try {
				const { activate, detached } = await popOutInstrumentBrowser(fixture, (confirm) => {
					if (activation === "exit") confirm();
					if (activation === "wrong popup") other.document.body.focus();
				});
				await editor._closeNavigatorMode();
				openBrowserFromPalette(palette);
				await flushPromptChanges(doc);
				expect(palette.isOpen).toBeFalse();
				if (activation === "exit") await detached.close();
				openerFocus("blur");
				if (activation === "later same popup") activate();
				openerFocus("focus");
				expect(document.activeElement === document.body).toBeTrue();
			} finally {
				await other.happyDOM.close();
				palette.close();
				await runtime.findDetached(browserRoute)?.close();
				await dispose();
			}
		});
	}

	for (const interaction of [
		"new palette", "pointer", "key", "focus without blur", "focusin",
		"focused title", "focused attached control", "focused standalone control",
	] as const) {
		test(`detached recovery does not outlive ${interaction}`, async () => {
			const fixture = setup();
			const { editor, doc, mainLayer, songTitleInputBox, router, runtime, shell, manager, dispose } = fixture;
			const palette = editor._createCommandPalette();
			mainLayer.append(palette.container);
			try {
				await popOutInstrumentBrowser(fixture, (activate) => activate());
				await editor._closeNavigatorMode();
				let control: HTMLElement = songTitleInputBox;
				if (interaction === "focused attached control") {
					await router.routePrompt("addExternal");
					control = shell.container.querySelector<HTMLElement>("[data-navigator-scope] input")!;
				} else if (interaction === "focused standalone control") {
					await router.routePrompt("stringSustain");
					control = manager.standalonePrompt!.container.querySelector("button")!;
				}
				openBrowserFromPalette(palette);
				await flushPromptChanges(doc);
				expect(palette.isOpen).toBeFalse();
				if (interaction === "new palette") {
					palette.open();
					escape(document.activeElement as HTMLElement);
					mainLayer.blur();
				} else if (interaction === "pointer") {
					document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
				} else if (interaction === "key") {
					press(document.body, "Tab");
				} else if (interaction === "focus without blur") {
					openerFocus("focus");
					expect(document.activeElement === document.body).toBeTrue();
				} else {
					if (interaction !== "focusin") openerFocus("blur");
					if (interaction === "focused title") songTitleInputBox.value = "selected title";
					control.focus();
					if (interaction === "focused title") songTitleInputBox.setSelectionRange(1, 6);
					if (interaction !== "focusin") openerFocus("focus");
					expect(document.activeElement === control).toBeTrue();
					if (interaction === "focused title") {
						expect([songTitleInputBox.selectionStart, songTitleInputBox.selectionEnd]).toEqual([1, 6]);
					}
					control.blur();
				}
				openerFocus("blur");
				openerFocus("focus");
				expect(document.activeElement === document.body).toBeTrue();
			} finally {
				palette.close();
				await runtime.findDetached(browserRoute)?.close();
				await dispose();
			}
		});
	}

	test("a canceled in-flight detached command cannot close or arm recovery for a newer palette", async () => {
		let gate: Promise<void> | undefined;
		const fixture = setup(async () => { await gate; });
		const { editor, doc, mainLayer, runtime, dispose } = fixture;
		const palette = editor._createCommandPalette();
		mainLayer.append(palette.container);
		const pending = Promise.withResolvers<void>();
		try {
			await popOutInstrumentBrowser(fixture, (activate) => {
				openerFocus("blur");
				activate();
			});
			await editor._closeNavigatorMode();
			gate = pending.promise;
			openBrowserFromPalette(palette);
			escape(document.activeElement as HTMLElement);
			palette.open();
			const input = document.activeElement as HTMLInputElement;
			input.value = "goToBar 1";
			pending.resolve();
			await flushPromptChanges(doc);
			expect(palette.isOpen).toBeTrue();
			expect(document.activeElement === input).toBeTrue();
			expect(input.value).toBe("goToBar 1");
			escape(input);
			mainLayer.blur();
			openerFocus("focus");
			expect(document.activeElement === document.body).toBeTrue();
		} finally {
			pending.resolve();
			palette.close();
			await runtime.findDetached(browserRoute)?.close();
			await dispose();
		}
	});

	for (const attached of ["addExternal", null] as const) {
		for (const source of ["direct", "route", "document", "palette"] as const) {
			test(`${source} reopen focuses only detached Instrument Browser with attached: ${attached}`, async () => {
				const { editor, doc, songTitleInputBox, mainLayer, shell, router, runtime, openerEffects, routes, dispose } = setup();
				const detachedHost = new modules.NavigatorShell("Detached");
				let detachedFocuses = 0;
				let stageRefocuses = 0;
				const palette = new modules.CommandPalette({
					getBarCount: () => doc.song.barCount,
					openNavigator: (route) => router.routeNavigatorPrompt(route.paneId, route.context),
					goToBar: () => {},
					selectBars: () => {},
				}, () => {
					stageRefocuses++;
					mainLayer.focus();
				});
				mainLayer.append(palette.container);
				try {
					await detachInstrumentBrowser({ router, runtime }, detachedHost, () => {
						detachedFocuses++;
					});
					// Explicit attached close establishes a null mirror without changing detach behavior.
					if (attached === null) await editor._closeNavigatorMode();
					else await router.routePrompt(attached);
					await flushPromptChanges(doc);
					const attachedRoot = shell.container.querySelector("[data-navigator-scope]");
					const detachedRoot = detachedHost.container.querySelector("[data-navigator-scope]");
					expect(attachedRoot?.getAttribute("data-navigator-scope") ?? null).toBe(attached);
					expect(detachedRoot?.getAttribute("data-navigator-scope")).toBe(browserRoute.paneId);
					openerEffects.length = 0;
					routes.length = 0;
					songTitleInputBox.focus();
					if (source === "direct") editor.openPresetSelector();
					else if (source === "route") expect(await router.routePrompt(browserRoute.paneId)).toBeTrue();
					else if (source === "document") doc.prompt = browserRoute.paneId;
					else {
						openBrowserFromPalette(palette);
					}
					await flushPromptChanges(doc);
					expect(detachedFocuses).toBe(1);
					expect(openerEffects).toEqual([]);
					expect(routes).toEqual([browserRoute.paneId]);
					expect(doc.prompt).toBe(attached);
					expect(editor._lastPrompt).toBe(attached);
					expect(shell.container.querySelector("[data-navigator-scope]") === attachedRoot).toBeTrue();
					expect(detachedHost.container.querySelector("[data-navigator-scope]") === detachedRoot).toBeTrue();
					expect(shell.container.hidden).toBe(attached === null);
					expect(palette.isOpen).toBeFalse();
					expect(stageRefocuses).toBe(0);
					if (source !== "palette") expect(document.activeElement === songTitleInputBox).toBeTrue();
					else expect(document.activeElement === songTitleInputBox).toBeFalse();
				} finally {
					await runtime.findDetached(browserRoute)?.close();
					detachedHost.dispose();
					await dispose();
				}
			});
		}
	}

	for (const queueReopen of [false, true]) {
		test(`detached document activation clears the stale mirror before Add Samples reopen (queued: ${queueReopen})`, async () => {
			const gate = Promise.withResolvers<void>();
			let blocked = false;
			const fixture = setup(() => (blocked ? gate.promise : Promise.resolve()));
			const { doc, editor, router, runtime, shell, routes, openerEffects, dispose } = fixture;
			const browserHost = new modules.NavigatorShell("Detached browser");
			const samplesHost = new modules.NavigatorShell("Detached samples");
			const samplesRoute = { paneId: "addExternal" };
			let detachedFocuses = 0;
			try {
				await detachInstrumentBrowser(fixture, browserHost, () => {
					detachedFocuses++;
				});
				await router.routePrompt(samplesRoute.paneId);
				await runtime.detach(
					(owner, _host, close) => ({ identity: owner.identity, focus: () => {}, close }),
					samplesHost,
				);
				await flushPromptChanges(doc);
				expect(shell.container.hidden).toBeTrue();
				expect(doc.prompt).toBe(samplesRoute.paneId);
				expect(editor._lastPrompt).toBe(samplesRoute.paneId);
				routes.length = 0;
				openerEffects.length = 0;

				blocked = queueReopen;
				doc.prompt = browserRoute.paneId;
				doc.notifier.notifyWatchers();
				if (!queueReopen) {
					await flushPromptChanges(doc);
					expect(detachedFocuses).toBe(1);
					expect(openerEffects).toEqual([]);
					expect(doc.prompt).toBeNull();
					expect(editor._lastPrompt).toBeNull();
				}
				expect(await runtime.findDetached(samplesRoute)?.close()).toBeTrue();
				doc.prompt = samplesRoute.paneId;
				doc.notifier.notifyWatchers();
				gate.resolve();
				await flushPromptChanges(doc);
				expect(detachedFocuses).toBe(1);
				expect(routes).toEqual([browserRoute.paneId, samplesRoute.paneId]);
				expect(openerEffects).toEqual([`publish:${samplesRoute.paneId}`, "focus"]);
				expect(shell.container.querySelector("[data-navigator-scope]")?.getAttribute("data-navigator-scope")).toBe(samplesRoute.paneId);
				expect(doc.prompt).toBe(samplesRoute.paneId);
			} finally {
				gate.resolve();
				await flushPromptChanges(doc);
				await runtime.findDetached(browserRoute)?.close();
				await runtime.findDetached(samplesRoute)?.close();
				browserHost.dispose();
				samplesHost.dispose();
				await dispose();
			}
		});
	}

	test("a different context opens independently and same attached identity still focuses and publishes", async () => {
		const fixture = setup();
		const { doc, editor, router, runtime, shell, openerEffects, songTitleInputBox, dispose } = fixture;
		const host = new modules.NavigatorShell("Detached");
		let detachedFocuses = 0;
		try {
			await detachInstrumentBrowser(fixture, host, () => { detachedFocuses++; });
			const detachedRoot = host.container.querySelector("[data-navigator-scope]");
			const context = { instrument: 0 };
			expect(await router.routePrompt(browserRoute.paneId, context)).toBeTrue();
			const attachedRoot = shell.container.querySelector("[data-navigator-scope]");
			expect(attachedRoot?.getAttribute("data-navigator-scope")).toBe(browserRoute.paneId);
			expect(attachedRoot === detachedRoot).toBeFalse();
			openerEffects.length = 0;
			songTitleInputBox.focus();
			expect(await router.routePrompt(browserRoute.paneId, context)).toBeTrue();
			expect(openerEffects).toEqual([`publish:${browserRoute.paneId}`, "focus"]);
			expect(shell.container.querySelector("[data-navigator-scope]") === attachedRoot).toBeTrue();
			expect(detachedFocuses).toBe(0);
			expect(doc.prompt).toBe(browserRoute.paneId);
			expect(editor._lastPrompt).toBe(browserRoute.paneId);
		} finally {
			await runtime.findDetached(browserRoute)?.close();
			host.dispose();
			await dispose();
		}
	});

	test("detached activation bypasses dirty attached veto, but replacement consults it", async () => {
		const fixture = setup();
		const { doc, router, runtime, shell, openerEffects, dispose } = fixture;
		const host = new modules.NavigatorShell("Detached");
		let detachedFocuses = 0;
		let vetoChecks = 0;
		const originalConfirm = window.confirm;
		try {
			await detachInstrumentBrowser(fixture, host, () => { detachedFocuses++; });
			await router.routePrompt("addExternal");
			await flushPromptChanges(doc);
			const attachedRoot = shell.container.querySelector("[data-navigator-scope]")!;
			const buttons = Array.from(attachedRoot.querySelectorAll("button"));
			buttons.find((button) => button.textContent === "Add multiple")!.click();
			attachedRoot.querySelector("textarea")!.value = "https://example.com/unsaved.wav";
			buttons.find((button) => button.textContent === "Add URLs")!.click();
			window.confirm = () => {
				vetoChecks++;
				return false;
			};
			openerEffects.length = 0;
			await router.routePrompt(browserRoute.paneId);
			expect(detachedFocuses).toBe(1);
			expect(vetoChecks).toBe(0);
			doc.prompt = "keyboardShortcuts";
			await flushPromptChanges(doc);
			expect(vetoChecks).toBe(1);
			expect(openerEffects).toEqual([]);
			expect(doc.prompt).toBe("addExternal");
			expect(shell.container.querySelector("[data-navigator-scope]") === attachedRoot).toBeTrue();
		} finally {
			window.confirm = () => true;
			try {
				await runtime.findDetached(browserRoute)?.close();
				host.dispose();
				await dispose();
			} finally {
				window.confirm = originalConfirm;
			}
		}
	});

	for (const queued of ["keyboardShortcuts", null]) {
		test(`detached document activation preserves queued attached intent: ${queued}`, async () => {
			const gate = Promise.withResolvers<void>();
			let blocked = false;
			const fixture = setup(() => blocked ? gate.promise : Promise.resolve());
			const { doc, editor, router, runtime, shell, routes, openerEffects, dispose } = fixture;
			const host = new modules.NavigatorShell("Detached");
			let detachedFocuses = 0;
			try {
				await detachInstrumentBrowser(fixture, host, () => { detachedFocuses++; });
				await router.routePrompt("addExternal");
				await flushPromptChanges(doc);
				routes.length = 0;
				openerEffects.length = 0;
				blocked = true;
				doc.prompt = browserRoute.paneId;
				doc.notifier.notifyWatchers();
				expect(routes).toEqual([browserRoute.paneId]);
				doc.prompt = queued;
				doc.notifier.notifyWatchers();
				gate.resolve();
				await flushPromptChanges(doc);
				expect(detachedFocuses).toBe(1);
				expect(openerEffects).toEqual(queued === null ? [] : [`publish:${queued}`, "focus"]);
				expect(routes).toEqual(queued === null ? [browserRoute.paneId] : [browserRoute.paneId, queued]);
				expect(doc.prompt).toBe(queued);
				expect(editor._lastPrompt).toBe(queued);
				expect(shell.container.hidden).toBe(queued === null);
			} finally {
				gate.resolve();
				await flushPromptChanges(doc);
				await runtime.findDetached(browserRoute)?.close();
				host.dispose();
				await dispose();
			}
		});
	}
});

describe("SongEditor standalone prompt routing", () => {
	for (const queued of ["tipPromptScope", null]) {
		test(`standalone consumption preserves queued Navigator intent: ${queued}`, async () => {
			const pending = Promise.withResolvers<void>();
			const { editor, doc, routes, shell, promptContainer, dispose } = setup(
				() => pending.promise,
			);
			try {
				doc.prompt = "keyboardShortcuts";
				doc.notifier.notifyWatchers();
				expect(routes).toEqual(["keyboardShortcuts"]);
				doc.prompt = queued;
				editor._onDocPromptChange(); // Render reconciliation queues the second intent.
				doc.prompt = "sampleLoadingStatus";
				editor._onDocPromptChange();
				doc.notifier.notifyWatchers();
				expect(promptContainer.querySelectorAll(".sampleLoadingStatusPrompt")).toHaveLength(
					1,
				);
				pending.resolve();
				await flushPromptChanges(doc);
				expect(doc.prompt).toBe(queued);
				expect(shell.container.hidden).toBe(queued === null);
				expect(routes).toEqual(
					queued === null ? ["keyboardShortcuts"] : ["keyboardShortcuts", queued],
				);
			} finally {
				pending.resolve();
				await flushPromptChanges(doc);
				await dispose();
			}
		});
	}

	test("legacy Navigator hands focus back without reparenting or blocking stage shortcuts", async () => {
		const { doc, mainLayer, shell, router, manager, shortcuts, dispose } = setup();
		try {
			await router.routePrompt("keyboardShortcuts");
			manager.dockController.snap(shell, "left");
			await flushPromptChanges(doc);
			const pane = shell.container.querySelector<HTMLElement>("[data-navigator-scope]")!;
			const search = pane.querySelector("input")!;
			const paneHost = pane.parentElement;
			expect(document.activeElement === search).toBeTrue();
			movePointerToStage(mainLayer);
			expect(document.activeElement === mainLayer).toBeTrue();
			pane.dispatchEvent(new MouseEvent("mouseenter"));
			search.focus();
			expect(pane.parentElement === paneHost).toBeTrue();
			// A track click focuses the stage even if the prompt is still marked focused.
			mainLayer.focus();
			press(mainLayer, "/", { keyCode: 191, ctrlKey: true });
			press(mainLayer, "F2");
			expect(shortcuts).toEqual(["palette", "tracker:true"]);
			pane.dispatchEvent(new MouseEvent("mouseleave", { relatedTarget: mainLayer }));
			expect(document.activeElement === mainLayer).toBeTrue();
			expect(pane.parentElement === paneHost).toBeTrue();
		} finally {
			await dispose();
		}
	});

	const navigatorCases = [
		["keyboardShortcuts", true],
		["addExternal", true],
		["addExternal", false],
	] as const;
	for (const [scope, standalone] of navigatorCases) {
		test(`Navigator title isolates stage shortcuts with ${scope}, standalone: ${standalone}`, async () => {
			const { editor, doc, mainLayer, shell, router, manager, shortcuts, dispose } = setup();
			const channelChanges: number[] = [];
			// Observe stage dispatch without writing song history.
			doc.selection.setChannelBar = (channel) => channelChanges.push(channel);
			doc.selection.insertBars = () => shortcuts.push("insert-bars");
			doc.selection.deleteBars = () => shortcuts.push("delete-bars");
			doc.selection.nextDigit = (digit) => shortcuts.push(`pattern:${digit}`);
			doc.prefs.pressControlForShortcuts = false;
			const stageEditKeys = [
				["Enter", 13],
				["Backspace", 8],
				["0", 48],
			] as const;
			const paneKeys = [...stageEditKeys, ["ArrowDown", 40], [" ", 32]] as const;
			const pressKeys = (target: HTMLElement, keys: readonly (readonly [string, number])[]) =>
				keys.map(([key, keyCode]) => press(target, key, { keyCode }).defaultPrevented);
			const nextChannel = (doc.channel + 1) % doc.song.getChannelCount();
			const enterNavigation = (target: HTMLElement) =>
				press(target, ";", { keyCode: 186, ctrlKey: true });
			const navigate = (target: HTMLElement) => press(target, "j", { keyCode: 74 });
			try {
				if (standalone) editor.openPrompt("sampleLoadingStatus");
				expect(await router.routePrompt(scope)).toBeTrue();
				manager.dockController.snap(shell, "left");
				await flushPromptChanges(doc);
				const title = shell.container.querySelector<HTMLElement>("#navigator-active-title")!;
				title.focus();
				expect(document.activeElement === title).toBeTrue();
				expect(mainLayer.contains(title)).toBeTrue();
				expect(editor.promptShouldReceiveKeys()).toBeFalse();
				const slash = (target: HTMLElement, ctrlKey: boolean) =>
					press(target, "/", { keyCode: 191, ctrlKey });
				slash(title, false);
				slash(title, true);
				press(title, "F2", { keyCode: 113 });
				expect(shortcuts).toEqual([]);
				enterNavigation(title);
				navigate(title);
				expect(channelChanges).toEqual([]);
				expect(document.activeElement === title).toBeTrue();

				mainLayer.focus();
				expect(document.activeElement === mainLayer).toBeTrue();
				navigate(mainLayer);
				expect(channelChanges).toEqual([]);
				enterNavigation(mainLayer);
				navigate(mainLayer);
				expect(channelChanges).toEqual([nextChannel]);

				title.focus();
				navigate(title);
				expect(channelChanges).toEqual([nextChannel]);
				mainLayer.focus();
				navigate(mainLayer);
				expect(channelChanges).toEqual([nextChannel, nextChannel]);
				slash(mainLayer, false);
				slash(mainLayer, true);
				press(mainLayer, "F2", { keyCode: 113 });
				expect(shortcuts).toEqual(["palette", "palette", "tracker:true"]);

				title.focus();
				navigate(title);
				const unhandledTrackerKeys = pressKeys(title, paneKeys);
				expect(shortcuts).toEqual(["palette", "palette", "tracker:true"]);
				expect(unhandledTrackerKeys).toEqual([false, false, false, false, false]);
				expect(channelChanges).toEqual([nextChannel, nextChannel]);
				expect(document.activeElement === title).toBeTrue();
				mainLayer.focus();
				navigate(mainLayer);
				expect(pressKeys(mainLayer, stageEditKeys)).toEqual([true, true, true]);
				expect(shortcuts).toEqual([
					"palette",
					"palette",
					"tracker:true",
					"tracker-key:j",
					"tracker-key:Enter",
					"tracker-key:Backspace",
					"tracker-key:0",
				]);
				expect(channelChanges).toEqual([nextChannel, nextChannel]);

				title.focus();
				escape(title);
				await flushPromptChanges(doc);
				expect(shell.container.hidden).toBeTrue();
				expect(manager.standalonePrompt?.name).toBe(
					standalone ? "sampleLoadingStatus" : undefined,
				);
			} finally {
				await dispose();
			}
		});
	}

	test("closing a legacy pane before pointer movement clears only that pane's focus hold", async () => {
		const { editor, doc, mainLayer, promptContainer, router, dispose } = setup();
		try {
			editor.openPrompt("sampleLoadingStatus");
			const standalone = promptContainer.querySelector(".sampleLoadingStatusPrompt");
			movePointerToStage(mainLayer);
			await router.routePrompt("keyboardShortcuts");
			await flushPromptChanges(doc);
			mainLayer.focus();
			escape(mainLayer);
			await flushPromptChanges(doc);
			expect(doc.prompt).toBeNull();
			expect(document.activeElement === mainLayer).toBeTrue();
			expect(editor.promptShouldReceiveKeys()).toBeFalse();
			const barCount = doc.song.barCount;
			press(mainLayer, "Enter", { keyCode: 13 });
			expect(doc.song.barCount).toBe(barCount + 1);
			expect(
				promptContainer.querySelector(".sampleLoadingStatusPrompt") === standalone,
			).toBeTrue();
		} finally {
			await dispose();
		}
	});
	for (const [scope, selector] of scopes) {
		test(`${scope} direct open stays standalone through notification and stage Escape`, async () => {
			const { editor, doc, mainLayer, promptContainer, songTitleInputBox, routes, dispose } =
				setup();
			try {
				editor.openPrompt(scope);
				const root = promptContainer.querySelector(selector);
				await flushPromptChanges(doc);
				expect(promptContainer.querySelectorAll(selector)).toHaveLength(1);
				expect(promptContainer.querySelectorAll(selector)[0] === root).toBeTrue();
				expect(routes).toEqual([]);
				expect(doc.prompt).toBeNull();

				mainLayer.focus();
				escape(mainLayer, true);
				expect(promptContainer.querySelector(selector) === root).toBeTrue();
				movePointerToStage(mainLayer);
				songTitleInputBox.focus();
				escape(songTitleInputBox);
				expect(document.activeElement === mainLayer).toBeTrue();
				expect(promptContainer.querySelector(selector) === root).toBeTrue();
				mainLayer.addEventListener("keydown", (event) => event.preventDefault(), {
					capture: true,
					once: true,
				});
				escape(mainLayer);
				expect(promptContainer.querySelector(selector) === root).toBeTrue();
				escape(mainLayer);
				await flushPromptChanges(doc);
				expect(promptContainer.querySelector(selector) === null).toBeTrue();
				expect(routes).toEqual([]);

				editor.openPrompt("unknownTipScope");
				await flushPromptChanges(doc);
				expect(routes).toEqual(["tipPromptScope"]);
				expect(promptContainer.querySelector(".prompt-tip-source")?.textContent).toContain(
					"unknownTipScope",
				);
			} finally {
				await dispose();
			}
		});

		test(`${scope} document open and both dismissals leave a docked legacy pane intact`, async () => {
			const {
				editor,
				doc,
				mainLayer,
				promptContainer,
				shell,
				routes,
				router,
				manager,
				dispose,
			} = setup();
			try {
				expect(await router.routePrompt("keyboardShortcuts")).toBeTrue();
				const pane = shell.container.querySelector("[data-navigator-scope]");
				expect(pane?.getAttribute("data-navigator-scope")).toBe("keyboardShortcuts");
				manager.dockController.snap(shell, "left");
				expect(manager.dockController.getSide(shell)).toBe("left");
				for (const dismiss of [
					escape,
					(root: HTMLElement) =>
						root.querySelector<HTMLButtonElement>(".cancelButton")!.click(),
				]) {
					doc.prompt = scope;
					await flushPromptChanges(doc);
					const roots = promptContainer.querySelectorAll<HTMLElement>(selector);
					expect(roots).toHaveLength(1);
					expect(doc.prompt).toBe("keyboardShortcuts");
					roots[0].focus();
					escape(roots[0], true);
					expect(promptContainer.querySelector(selector) === roots[0]).toBeTrue();
					dismiss(roots[0]);
					await flushPromptChanges(doc);
					expect(promptContainer.querySelector(selector) === null).toBeTrue();
					expect(
						shell.container.querySelector("[data-navigator-scope]") === pane,
					).toBeTrue();
					expect(manager.dockController.getSide(shell)).toBe("left");
					expect(doc.prompt).toBe("keyboardShortcuts");
					expect(routes).toEqual(["keyboardShortcuts"]);
				}
				editor.openPrompt(scope);
				const standalone = promptContainer.querySelector(selector);
				mainLayer.focus();
				escape(mainLayer);
				await flushPromptChanges(doc);
				expect(shell.container.querySelector("[data-navigator-scope]") === null).toBeTrue();
				expect(promptContainer.querySelectorAll(selector)).toHaveLength(1);
				expect(promptContainer.querySelectorAll(selector)[0] === standalone).toBeTrue();
				expect(doc.prompt).toBeNull();
			} finally {
				await dispose();
			}
		});
	}
});
