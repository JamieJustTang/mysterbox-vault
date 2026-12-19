# MysterBox 2.1.1

## Fixes

- Bundles Plus Jakarta Sans and Material Symbols Outlined locally so the UI and icons work offline and do not request Google Fonts.
- Accepts both camelCase and snake_case agent request field names at the Unix-socket Broker boundary.
- Keeps the vlt2 Broker conversion and persisted agent policy behavior from 2.1.0.

## Verification

The release was checked with `npm run lint`, `npm run build`, `npm run test:vlt2`, `cargo check`, and the agent skill validator.

The macOS DMG is an unsigned local build. macOS may ask the user to approve the application in Privacy & Security on first launch.
