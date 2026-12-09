// Purpose: Renders and controls the transient compact command palette.

import { HTML } from "imperative-html/dist/esm/elements-strict";
import {
	type CommandDefinition,
	type CommandExecutionContext,
	rankCommands,
	splitCommandLine,
} from "../navigator/command-registry";
import type { DetachedFocusObservation } from "../navigator/contracts";

const { div, input } = HTML;

export class CommandPalette {
	public readonly container: HTMLDivElement = div({ class: "command-palette", hidden: true });
	private readonly input: HTMLInputElement = input({
		class: "command-palette-input",
		type: "text",
		autocomplete: "off",
		spellcheck: "false",
		"aria-label": "Command",
	});
	private readonly results = div({ class: "command-palette-results", role: "listbox" });
	private readonly hint = div({ class: "command-palette-hint" });
	private readonly error = div({ class: "command-palette-error", role: "alert" });
	private ranked: readonly CommandDefinition[] = [];
	private selectedIndex = 0;
	private returnFocus: HTMLElement | null = null;
	private execution: object | null = null;
	private detachedReturn: AbortController | null = null;

	constructor(
		private readonly executionContext: CommandExecutionContext,
		private readonly afterClose: () => void,
		private readonly restoreAfterDetachedReturn?: () => void,
	) {
		this.container.append(this.input, this.results, this.hint, this.error);
		this.input.addEventListener("input", this.render);
		this.input.addEventListener("keydown", this.handleKeyDown);
	}

	get isOpen(): boolean {
		return !this.container.hidden;
	}

	open(): void {
		if (this.isOpen) return;
		this.cancelDetachedReturn();
		this.returnFocus =
			document.activeElement instanceof HTMLElement ? document.activeElement : null;
		this.container.hidden = false;
		this.input.value = "";
		this.error.textContent = "";
		this.selectedIndex = 0;
		this.render();
		this.input.focus({ preventScroll: true });
	}

	close(restoreFocus = true): void {
		if (!this.isOpen) return;
		this.execution = null;
		if (restoreFocus) this.cancelDetachedReturn();
		this.container.hidden = true;
		this.input.value = "";
		this.error.textContent = "";
		const previousFocus = this.returnFocus;
		this.returnFocus = null;
		if (restoreFocus) {
			previousFocus?.focus({ preventScroll: true });
			this.afterClose();
		} else if (document.activeElement === this.input) {
			this.input.blur();
		}
	}

	private cancelDetachedReturn(): void {
		this.detachedReturn?.abort();
		this.detachedReturn = null;
	}

	private trackDetachedReturn(): {
		observation: DetachedFocusObservation;
		finish(detached: boolean): void;
	} {
		const controller = new AbortController();
		this.detachedReturn = controller;
		const { signal } = controller;
		let started = false;
		let popupIsOpen: (() => boolean) | undefined;
		let blurred = false;
		let returned = false;
		let detachedClosed = false;
		const cancel = (): void => {
			if (this.detachedReturn === controller) this.cancelDetachedReturn();
		};
		const restore = (): void => {
			if (signal.aborted || !returned || !detachedClosed) return;
			const confirmed = popupIsOpen?.();
			cancel();
			if (confirmed) this.restoreAfterDetachedReturn?.();
		};
		window.addEventListener(
			"blur",
			() => {
				if (!started || blurred) cancel();
				else blurred = true;
			},
			{ signal },
		);
		window.addEventListener(
			"focus",
			() => {
				if (!blurred || returned) {
					cancel();
					return;
				}
				returned = true;
				restore();
			},
			{ signal },
		);
		const capture = { capture: true, signal };
		document.addEventListener("pointerdown", cancel, capture);
		document.addEventListener("focusin", cancel, capture);
		document.addEventListener(
			"keydown",
			(event) => {
				if (event.target !== this.input || detachedClosed) cancel();
			},
			capture,
		);
		return {
			observation: {
				signal,
				start: () => {
					started = true;
				},
				confirm: (isOpen) => {
					popupIsOpen = isOpen;
				},
				cancel,
			},
			finish: (detached) => {
				if (!detached || !popupIsOpen) cancel();
				else {
					detachedClosed = true;
					restore();
				}
			},
		};
	}

	private render = (): void => {
		this.ranked = rankCommands(this.input.value).slice(0, 7);
		this.selectedIndex = Math.min(this.selectedIndex, Math.max(0, this.ranked.length - 1));
		this.results.replaceChildren();
		for (let index = 0; index < this.ranked.length; index++) {
			const command = this.ranked[index];
			const row = div(
				{
					class: `command-palette-result${index === this.selectedIndex ? " selected" : ""}`,
					role: "option",
					"aria-selected": String(index === this.selectedIndex),
					onmousedown: (event: MouseEvent) => {
						event.preventDefault();
					},
					onclick: () => {
						this.selectedIndex = index;
						void this.executeSelected();
					},
				},
				command.label,
			);
			this.results.append(row);
		}
		const command = this.ranked[this.selectedIndex];
		this.hint.textContent =
			command?.arguments.kind === "none" ? "" : (command?.arguments.hint ?? "");
		this.error.textContent = "";
	};

	private handleKeyDown = (event: KeyboardEvent): void => {
		event.stopPropagation();
		if (event.key === "Escape") {
			event.preventDefault();
			this.close();
			return;
		}
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const offset = event.key === "ArrowDown" ? 1 : -1;
			this.selectedIndex = Math.max(
				0,
				Math.min(this.ranked.length - 1, this.selectedIndex + offset),
			);
			this.render();
			return;
		}
		if (event.key === "Enter") {
			event.preventDefault();
			void this.executeSelected();
		}
	};

	private async executeSelected(): Promise<void> {
		if (this.execution !== null) return;
		const command = this.ranked[this.selectedIndex];
		if (command === undefined) {
			this.error.textContent = "No matching command.";
			return;
		}
		const execution = {};
		this.execution = execution;
		// Popup activation can blur the opener before routing reports its outcome.
		const detachedReturn =
			command.presentation === "navigator" && this.restoreAfterDetachedReturn
				? this.trackDetachedReturn()
				: undefined;
		let detached = false;
		try {
			const result = await command.execute(
				this.executionContext,
				splitCommandLine(this.input.value).argumentText,
				undefined,
				detachedReturn?.observation,
			);
			if (this.execution !== execution) return;
			if (result.ok) {
				detached = result.outcome === "focused-detached";
				this.close(!detached);
			} else {
				this.error.textContent = result.error ?? "Command failed.";
			}
		} catch (error) {
			if (this.execution === execution) {
				this.error.textContent = error instanceof Error ? error.message : String(error);
			}
		} finally {
			if (this.execution === execution) this.execution = null;
			detachedReturn?.finish(detached);
		}
	}
}
