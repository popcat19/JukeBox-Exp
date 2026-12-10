// Purpose: Coordinates one attached navigator pane and independent detached panes.

import type {
	DetachedFocusObservation,
	HostLease,
	NavigatorOpenGuard,
	NavigatorOpenOutcome,
	PaneHost,
	PaneRoute,
} from "./contracts";
import { type OwnershipToken, type PaneOwner, PaneOwnership } from "./ownership";
import { canonicalRouteIdentity, type PaneIdentity } from "./route-identity";

export type PaneFactory = (route: PaneRoute) => PaneOwner;
export interface DetachedPane {
	readonly identity: PaneIdentity;
	focus(observation?: DetachedFocusObservation): void;
	close(): Promise<boolean>;
}
interface DetachedRecord {
	readonly pane: DetachedPane;
	readonly ownership: PaneOwnership;
	readonly token: OwnershipToken;
	readonly lease: HostLease;
}

export class NavigatorRuntime {
	private ownership = new PaneOwnership();
	private readonly detached = new Map<PaneIdentity, DetachedRecord>();
	private token: (OwnershipToken & Pick<PaneRoute, "paneId">) | null = null;
	private lease: HostLease | null = null;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly host: PaneHost,
		private readonly factory: PaneFactory,
		private readonly onDetachedClose?: (owner: PaneOwner) => void,
	) {}

	get attachedPaneId(): string | null {
		return this.token?.paneId ?? null;
	}

	get attachedOwner(): PaneOwner | null {
		return this.token === null ? null : this.ownership.currentOwner(this.token);
	}

	open(
		route: PaneRoute,
		observation?: DetachedFocusObservation,
		guard?: NavigatorOpenGuard,
	): Promise<NavigatorOpenOutcome> {
		return this.serialize(() => guard?.(route) ?? this.openImpl(route, observation));
	}

	openThen(route: PaneRoute, afterOpen: () => void): Promise<boolean> {
		return this.serialize(async () => {
			const outcome = await this.openImpl(route);
			if (outcome === "attached") afterOpen();
			return outcome !== "denied";
		});
	}

	private async openImpl(
		route: PaneRoute,
		observation?: DetachedFocusObservation,
	): Promise<NavigatorOpenOutcome> {
		const paneId = route.paneId;
		const identity = canonicalRouteIdentity(route);
		const detached = this.detached.get(identity);
		if (detached) {
			detached.pane.focus(observation);
			return "focused-detached";
		}
		if (this.token?.identity === identity) {
			const owner = this.ownership.currentOwner(this.token);
			if (owner === null) throw new Error("attached pane lacks owner");
			this.ownership.open(owner);
			this.token = { ...this.token, paneId };
			return "attached";
		}
		if (
			this.token !== null &&
			(this.lease === null ||
				!(await this.ownership.requestReplace(this.token, this.lease, identity)))
		)
			return "denied";
		const next = this.factory(route);
		if (next.identity !== identity) throw new Error("pane factory returned wrong identity");
		if (this.token === null) {
			this.token = { ...this.ownership.open(next), paneId };
			this.lease = this.ownership.mount(this.token, this.host);
			if (this.lease === null) {
				this.ownership.dispose(this.token);
				this.token = null;
				throw new Error("pane mount failed");
			}
			return "attached";
		}
		if (this.lease === null) throw new Error("attached pane lacks host lease");
		const replacement = this.ownership.replaceApproved(this.token, this.lease, next);
		if (replacement === null) {
			next.lifecycle.dispose();
			return "denied";
		}
		this.token = { ...replacement, paneId };
		this.lease = this.ownership.mount(replacement, this.host);
		if (this.lease === null) {
			this.ownership.dispose(replacement);
			this.token = null;
			throw new Error("replacement pane mount failed");
		}
		return "attached";
	}

	detach(
		create: (
			owner: PaneOwner,
			host: PaneHost,
			close: () => Promise<boolean>,
			forceClose: () => Promise<void>,
		) => DetachedPane,
		host: PaneHost,
		onTransfer?: (owner: PaneOwner) => void,
	): Promise<DetachedPane | null> {
		return this.serialize(() => {
			if (this.token === null || this.lease === null) return null;
			const token = this.token;
			const owner = this.ownership.currentOwner(token);
			if (owner === null) return null;
			const oldLease = this.lease;
			const detachedLease = this.ownership.transferHost(token, oldLease, host);
			let pane: DetachedPane;
			try {
				pane = create(
					owner,
					host,
					() => this.closeDetached(token.identity, detachedLease),
					() => this.forceCloseDetached(token.identity, detachedLease),
				);
				owner.bindCloseAuthority?.(() => pane.close());
			} catch (error) {
				this.lease = this.ownership.transferHost(token, detachedLease, this.host);
				if (owner.restoreAttachedCloseAuthority) owner.restoreAttachedCloseAuthority();
				else owner.bindCloseAuthority?.(() => this.closeNavigator());
				throw error;
			}
			this.detached.set(token.identity, {
				pane,
				ownership: this.ownership,
				token,
				lease: detachedLease,
			});
			this.ownership = new PaneOwnership();
			this.token = null;
			this.lease = null;
			onTransfer?.(owner);
			return pane;
		});
	}

	closeNavigator(): Promise<boolean> {
		return this.serialize(async () => {
			if (this.token === null || this.lease === null) return true;
			const closed = await this.ownership.close(this.token, this.lease);
			if (closed) {
				this.token = null;
				this.lease = null;
			}
			return closed;
		});
	}

	findDetached(route: PaneRoute): DetachedPane | null {
		return this.detached.get(canonicalRouteIdentity(route))?.pane ?? null;
	}
	private async closeDetached(identity: PaneIdentity, lease: HostLease): Promise<boolean> {
		const record = this.detached.get(identity);
		if (record?.lease !== lease) return true;
		const owner = record.ownership.currentOwner(record.token);
		const closed = await record.ownership.close(record.token, lease);
		if (closed) this.completeDetachedClose(identity, owner);
		return closed;
	}

	private forceCloseDetached(identity: PaneIdentity, lease: HostLease): Promise<void> {
		return this.serialize(() => {
			const record = this.detached.get(identity);
			if (record?.lease !== lease) return;
			const owner = record.ownership.currentOwner(record.token);
			if (record.ownership.dispose(record.token, lease))
				this.completeDetachedClose(identity, owner);
		});
	}

	private completeDetachedClose(identity: PaneIdentity, owner: PaneOwner | null): void {
		this.detached.delete(identity);
		if (owner !== null) this.onDetachedClose?.(owner);
	}

	private serialize<T>(operation: () => T | Promise<T>): Promise<T> {
		const result = this.queue.then(operation, operation);
		this.queue = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}
}
