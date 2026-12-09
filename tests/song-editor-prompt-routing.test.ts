// song-editor-prompt-routing.test.ts
//
// Purpose: Exercises SongEditor prompt reconciliation, stage Escape, and Navigator key isolation.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { KeyboardHandlerHost } from "../editor/core/keyboard-handler";
import type { PromptEditorRefs } from "../editor/core/prompt-manager";
import type { SongEditor } from "../editor/song-editor";

const loadModules = async () => ({
	...(await import("../editor/song-editor")),
	...(await import("../editor/song-document")),
	...(await import("../editor/core/application-router")),
	...(await import("../editor/core/keyboard-handler")),
	...(await import("../editor/core/prompt-manager")),
	...(await import("../editor/navigator/navigator-runtime")),
	...(await import("../editor/navigator/navigator-shell")),
	...(await import("../editor/navigator/navigator-route-host")),
	...(await import("../editor/navigator/native-panes")),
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
	_onDocPromptChange(): void;
	_closeNavigatorMode(): Promise<boolean>;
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
	);
	const routes: string[] = [];
	const shortcuts: string[] = [];
	const router = new modules.ApplicationRouter({
		openGlobal: ({ scope }) => manager.open(scope),
		navigator: {
			open: async (route) => {
				routes.push(route.paneId);
				await beforeNavigatorOpen();
				return runtime.open(route);
			},
			onOpened: (route) => {
				editor._lastPrompt = doc.prompt = route.paneId;
			},
			focus: () => shell.focus(),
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
		router,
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

const scopes = [
	["stringSustain", ".sustainPrompt"],
	["sampleLoadingStatus", ".sampleLoadingStatusPrompt"],
] as const;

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
