// application-router.test.ts
//
// Purpose: Verifies global and navigator routes share one immutable application boundary.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
	ApplicationRouter,
	type GlobalApplicationRoute,
} from "../editor/core/application-router";
import type { NavigatorOpenOutcome, PaneRoute } from "../editor/navigator/contracts";
import { canonicalRouteIdentity } from "../editor/navigator/route-identity";

function mutableContext(): { channel: number; filters: number[] } {
	return { channel: 2, filters: [1, 3] };
}

describe("application router", () => {
	test("keeps explicit global routes immutable", async () => {
		const opened: GlobalApplicationRoute[] = [];
		const router = new ApplicationRouter({ openGlobal: (route) => { opened.push(route); return true; } });
		const context = mutableContext();
		await router.route({ presentation: "global", scope: "status", context });
		context.channel = 9;
		context.filters.push(5);
		expect(opened).toEqual([
			{ presentation: "global", scope: "status", context: { channel: 2, filters: [1, 3] } },
		]);
		expect(Object.isFrozen(opened[0])).toBeTrue();
		expect(Object.isFrozen(opened[0].context as object)).toBeTrue();
		expect(Object.isFrozen((opened[0].context as { filters: number[] }).filters)).toBeTrue();
	});

	test("opens and focuses navigator command routes with immutable context", async () => {
		const opened: PaneRoute[] = [];
		let focusCount = 0;
		const router = new ApplicationRouter({
			openGlobal: () => undefined,
			navigator: {
				open: (route) => { opened.push(route); return Promise.resolve("attached"); },
				focus: () => { focusCount++; },
			},
		});
		const context = mutableContext();
		await router.route({
			presentation: "navigator",
			commandId: "open-channel-settings",
			route: { paneId: "channel-settings", category: "song", context },
		});
		context.channel = 7;
		expect(opened).toEqual([
			{
				paneId: "channel-settings",
				category: "song",
				context: { channel: 2, filters: [1, 3] },
			},
		]);
		expect(focusCount).toBe(1);
		expect(Object.isFrozen(opened[0])).toBeTrue();
	});

	test("commits navigator route state after replacement cleanup", async () => {
		let promptState: string | null = "export";
		const committed: PaneRoute[] = [];
		const router = new ApplicationRouter({
			openGlobal: () => undefined,
			navigator: {
				open: () => {
					promptState = null;
					return Promise.resolve("attached");
				},
				onAttachedOpen: (route) => {
					promptState = route.paneId;
					committed.push(route);
				},
				focus: () => {},
			},
		});
		await router.routePrompt("instrumentBrowser");
		expect(promptState).toBe("instrumentBrowser");
		expect(committed).toEqual([{ paneId: "instrumentBrowser" }]);
	});

	test("routes Navigator prompts while informational controls keep standalone fallback", async () => {
		const opened: PaneRoute[] = [];
		const globals: GlobalApplicationRoute[] = [];
		let focusCount = 0;
		const router = new ApplicationRouter({
			openGlobal: (route) => { globals.push(route); return true; },
			navigator: {
				open: (route) => { opened.push(route); return Promise.resolve("attached"); },
				focus: () => { focusCount++; },
			},
		});
		const manager = readFileSync("editor/core/prompt-manager.ts", "utf8");
		const standaloneScopes = new Set(["stringSustain", "sampleLoadingStatus"]);
		const namedScopes = Array.from(manager.matchAll(/case "([^"]+)":/g), (match) => match[1]);
		const scopes = [...namedScopes, "tipPromptScope"];
		for (const scope of scopes) await router.routePrompt(scope, { channel: 4 });
		const expectedNavigator = scopes.filter((scope) => !standaloneScopes.has(scope));
		expect(opened.map((route) => route.paneId)).toEqual(expectedNavigator);
		expect(opened[0].context).toEqual({ channel: 4 });
		expect(focusCount).toBe(expectedNavigator.length);
		expect(globals).toEqual(scopes.filter((scope) => standaloneScopes.has(scope)).map((scope) => ({
			presentation: "global", scope, context: { channel: 4 },
		})));
		expect(manager).not.toContain('case "instrumentTags":');
		expect(manager).not.toContain('case "instrumentBrowser":');
		expect(manager).not.toContain('case "addExternal":');
		expect(manager).not.toContain('case "channelVolumeVisualizer":');
		expect(manager).toContain('case "export":');
	});

	test("routes aggregate import and export scopes unchanged without Help context", async () => {
		const opened: PaneRoute[] = [];
		const router = new ApplicationRouter({
			openGlobal: () => undefined,
			navigator: {
				open: (route) => {
					opened.push(route);
					return Promise.resolve("attached");
				},
				focus: () => {},
			},
		});
		for (const scope of ["importExportSong", "importExportInstrument"]) {
			await router.routePrompt(scope);
		}
		expect(opened).toEqual([
			{ paneId: "importExportSong" },
			{ paneId: "importExportInstrument" },
		]);
	});

	test("legacy import and export actions converge while standalone prompt cases remain", () => {
		const songIdentity = canonicalRouteIdentity({ paneId: "importExportSong" });
		for (const scope of ["import", "export"]) {
			expect(canonicalRouteIdentity({ paneId: scope })).toBe(songIdentity);
		}
		const instrumentIdentity = canonicalRouteIdentity({ paneId: "importExportInstrument" });
		for (const scope of ["importInstrument", "exportInstrument"]) {
			expect(canonicalRouteIdentity({ paneId: scope })).toBe(instrumentIdentity);
		}
		const manager = readFileSync("editor/core/prompt-manager.ts", "utf8");
		for (const scope of ["import", "export", "importInstrument", "exportInstrument"]) {
			expect(manager).toContain(`case "${scope}":`);
		}
	});

	test("routes named editor tips through the canonical Help pane", async () => {
		const opened: PaneRoute[] = [];
		const router = new ApplicationRouter({
			openGlobal: () => undefined,
			navigator: {
				open: (route) => { opened.push(route); return Promise.resolve("attached"); },
				focus: () => {},
			},
		});
		for (const scope of ["algorithm", "pitchRange", "modChannel"]) {
			await router.routePrompt(scope);
		}
		expect(opened).toEqual([
			{
				paneId: "tipPromptScope",
				context: { tipName: "algorithm", sourceScope: "algorithm" },
			},
			{
				paneId: "tipPromptScope",
				context: { tipName: "pitchRange", sourceScope: "pitchRange" },
			},
			{
				paneId: "tipPromptScope",
				context: { tipName: "modChannel", sourceScope: "modChannel" },
			},
		]);
	});

	test("Help content visibly names known and unknown source scopes", async () => {
		const ownsDom = typeof document === "undefined";
		if (ownsDom) GlobalRegistrator.register();
		try {
			const { TipPrompt } = await import("../editor/prompts/tip-prompt");
			const known = new TipPrompt({} as never, "scale", "scale");
			expect(known.container.querySelector(".prompt-tip-source")?.textContent).toBe(
				"Help source: Scale",
			);
			const unknown = new TipPrompt({} as never, "unknownScope", "unknownScope");
			expect(unknown.container.querySelector(".prompt-tip-source")?.textContent).toBe(
				"Help source: unknownScope",
			);
			expect(unknown.container.textContent).toContain("This is a tip about unknownScope.");
		} finally {
			if (ownsDom) GlobalRegistrator.unregister();
		}
	});

	test("key, menu, label, and context funnels converge on routePrompt", () => {
		const songEditor = readFileSync("editor/song-editor.ts", "utf8");
		const keyboard = readFileSync("editor/core/keyboard-handler.ts", "utf8");
		const menu = readFileSync("editor/core/menu-handler.ts", "utf8");
		const events = readFileSync("editor/core/event-listener-setup.ts", "utf8");
		expect(songEditor).toContain("void this._applicationRouter.routePrompt(promptName);");
		expect(readFileSync("editor/core/application-router.ts", "utf8")).not.toContain("navigatorScopes");
		expect(songEditor).toContain('this._openPrompt("instrumentBrowser")');
		expect(keyboard).toContain('host.openPrompt("import")');
		expect(menu).toContain('this._host.openPrompt("import")');
		expect(events).toContain('host.openPrompt("channelVolumeVisualizer")');
	});

	test("production wiring imports files without replacing the active Navigator route", () => {
		const songEditor = readFileSync("editor/song-editor.ts", "utf8");
		const adapter = readFileSync("editor/navigator/navigator-route-host.ts", "utf8");
		const manager = readFileSync("editor/core/prompt-manager.ts", "utf8");
		expect(songEditor).toContain("new NavigatorRuntime(");
		expect(songEditor).toContain("this._promptContainer.append(this._navigatorShell.container);");
		expect(songEditor).toContain(
			"this._navigatorRuntime.open(route, observation, guard)",
		);
		expect(songEditor).toContain(
			"this._publishAttachedPrompt(route.paneId, this._navigatorRuntime.attachedOwner);",
		);
		expect(songEditor).toContain("this._promptManager.handleImportFile(file, rafWin);");
		expect(songEditor).not.toContain('_navigatorRuntime.openThen({ paneId: "import" }');
		expect(manager).toContain("const prompt = new ImportPrompt(this._host.doc);");
		expect(manager).toContain("prompt.handleExternalFile(file, rafWin, finish, isCurrent, finish);");
		expect(adapter).not.toContain("ImportFileTransientSink");
		expect(adapter).not.toContain("deliverImportFile");
		expect(songEditor).not.toContain("new ImportPrompt");
		expect(songEditor).not.toContain("context: { file");
	});

	test("public file import bypasses Navigator routing", async () => {
		const ownsDom = typeof document === "undefined";
		if (ownsDom) GlobalRegistrator.register();
		try {
			const { SongEditor } = await import("../editor/song-editor");
			let deliveries = 0;
			const host = {
				_promptManager: { handleImportFile: () => { deliveries++; } },
			};
			SongEditor.prototype.handleImportFile.call(
				host as never,
				new File(["song"], "song.json"),
			);
			expect(deliveries).toBe(1);
		} finally {
			if (ownsDom) GlobalRegistrator.unregister();
		}
	});

	test("denied Navigator open skips focus side effects", async () => {
		let focusCount = 0;
		const router = new ApplicationRouter({
			openGlobal: () => undefined,
			navigator: {
				open: () => Promise.resolve("denied"),
				focus: () => { focusCount++; },
			},
		});
		expect(await router.routePrompt("importInstrument")).toBeFalse();
		expect(focusCount).toBe(0);
	});

	test("document prompt changes wait for canonical open state", async () => {
		const ownsDom = typeof document === "undefined";
		if (ownsDom) GlobalRegistrator.register();
		try {
			const { SongEditor } = await import("../editor/song-editor");
			const { SongDocument } = await import("../editor/song-document");
			type PromptChangeHost = {
				doc: SongDocument;
				_lastPrompt: string | null;
				_pendingPromptChange: { requested: string | null } | null;
				_queuedPromptChange: { requested: string | null; generation: number } | null;
				_completedDocPromptOpen: null;
				_closedPromptGeneration: number;
				_handledPromptGeneration: number;
				_directPromptCloses: number;
				_onDocPromptChange(): void;
				_applicationRouter: { routeNavigatorPrompt(scope: string): Promise<NavigatorOpenOutcome> };
				_closeNavigatorMode(): Promise<boolean>;
			};
			type Attempt = {
				scope: string;
				resolve(outcome: NavigatorOpenOutcome): void;
				reject(error: Error): void;
			};
			const attempts: Attempt[] = [];
			const doc = new SongDocument();
			doc.prompt = "theme";
			const host = Object.assign(Object.create(SongEditor.prototype) as PromptChangeHost, {
				doc,
				_lastPrompt: "export",
				_pendingPromptChange: null,
				_queuedPromptChange: null,
				_completedDocPromptOpen: null,
				_closedPromptGeneration: 0,
				_handledPromptGeneration: 0,
				_directPromptCloses: 0,
				_applicationRouter: {
					routeNavigatorPrompt: (scope: string) => {
						let resolve!: (outcome: NavigatorOpenOutcome) => void;
						let reject!: (error: Error) => void;
						const result = new Promise<NavigatorOpenOutcome>((accept, deny) => {
							resolve = accept;
							reject = deny;
						});
						attempts.push({ scope, resolve, reject });
						return result.then((outcome) => {
							if (outcome === "attached") host._lastPrompt = scope;
							return outcome;
						});
					},
				},
				_closeNavigatorMode: () => Promise.resolve(false),
			} satisfies Omit<PromptChangeHost, "_onDocPromptChange">);

			host._onDocPromptChange();
			host._onDocPromptChange();
			host.doc.prompt = "drumsetSettings";
			host._onDocPromptChange();
			expect(attempts.map(({ scope }) => scope)).toEqual(["theme"]);
			expect(host._lastPrompt).toBe("export");

			attempts[0].resolve("attached");
			await Promise.resolve();
			await Promise.resolve();
			expect(attempts.map(({ scope }) => scope)).toEqual(["theme", "drumsetSettings"]);
			expect(host._lastPrompt).toBe("theme");

			attempts[1].resolve("denied");
			await Promise.resolve();
			await Promise.resolve();
			expect(host.doc.prompt).toBe("theme");
			expect(host._lastPrompt).toBe("theme");

			host.doc.prompt = "palette";
			host._onDocPromptChange();
			attempts[2].reject(new Error("route failed"));
			await Promise.resolve();
			await Promise.resolve();
			expect(host.doc.prompt).toBe("theme");
			expect(host._lastPrompt).toBe("theme");

			host.doc.prompt = null;
			host._onDocPromptChange();
			await Promise.resolve();
			expect(String(host.doc.prompt)).toBe("theme");
			expect(host._lastPrompt).toBe("theme");
		} finally {
			if (ownsDom) GlobalRegistrator.unregister();
		}
	});

	test("unavailable Navigator routes resolve false before construction", async () => {
		let opens = 0;
		let focusCount = 0;
		const router = new ApplicationRouter({
			openGlobal: () => undefined,
			navigator: {
				canOpen: () => "Unavailable for focused instrument.",
				open: () => { opens++; return Promise.resolve("attached"); },
				focus: () => { focusCount++; },
			},
		});
		const attempt = router.routePrompt("drumsetSettings");
		expect(await attempt).toBeFalse();
		expect(opens).toBe(0);
		expect(focusCount).toBe(0);
	});

	test("rejects invalid routes synchronously before invoking targets", () => {
		let opens = 0;
		const router = new ApplicationRouter({
			openGlobal: () => { opens++; return true; },
			navigator: { open: () => { opens++; return Promise.resolve("attached"); }, focus: () => {} },
		});
		expect(() => router.route({ presentation: "global", scope: "" })).toThrow(
			"non-empty string",
		);
		expect(() =>
			router.route({
				presentation: "navigator",
				commandId: "open-bad",
				route: { paneId: "bad", context: { callback: () => {} } as never },
			}),
		).toThrow("JSON values");
		expect(opens).toBe(0);
	});
});
