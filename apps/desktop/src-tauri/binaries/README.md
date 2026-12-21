The .NET sidecar is not stored here. `pnpm build:sidecar` publishes it to `sidecar/publish/`, and
`pnpm tauri:build` bundles that folder as the `sidecar/` resource (see `tauri.bundle.json`).
