# Navigator Context

Purpose: Defines navigator contracts, persistent shell, runtime, and identity ownership rules.

## Files

- `add-samples-pane.ts` - Standalone add-samples pane wrapper with dirty-leave ownership
- `channel-volume-visualizer-pane.ts` - Standalone visualizer pane wrapper with hidden-work suspension
- `command-registry.ts` - Shared typed command metadata, ranking, argument validation, and executors
- `instrument-browser-pane.ts` - Standalone instrument browser pane wrapper
- `import-export-pane.ts` - Native stacked song and instrument import/export surface ownership
- `contracts.ts` - Pane lifecycle, decisions, commands, and retained-state contracts
- `route-identity.ts` - Canonical finite-JSON pane route identity
- `route-catalog.ts` - Authoritative dashboard groups, route labels, composition metadata, and Other tools derivation
- `route-hints.ts` - Deterministic fixed-width base-26 route hint generation
- `ownership.ts` - Generation-safe ownership for one live pane
- `navigator-runtime.ts` - Serialized attached and detached pane coordination, commit-time route guards, and committed transfer notification
- `navigator-route-host.ts` - Transitional adapter owning one flattened legacy Prompt root per live pane
- `native-panes.ts` - Native pane domain routing
- `navigator-detached-host.ts` - Same-origin detached window host and close coordination
- `prompt-pane-owner.ts` - Shared attached prompt-root flattening and native prompt lifecycle adapter
- `navigator-shell.ts` - Searchable flat PMD route workspace and attached pane host
- `index.ts` - Navigator contract barrel
