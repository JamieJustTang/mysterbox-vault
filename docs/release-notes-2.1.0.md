# MysterBox 2.1.0

## Highlights

- Adds the vlt2 envelope with Argon2id key derivation and AES-256-GCM authenticated encryption.
- Preserves legacy `.vlt` files and creates a sibling `.vlt2` on the first save.
- Adds a macOS Unix-socket Broker and signed agent CLI with pairing, short leases, policy persistence, and full `VaultCard` access.
- Adds `vault convert` with atomic writes and three encrypted backups.
- Stores explicitly downloaded favicon assets inside the encrypted vault and removes remote favicon loading.
- Ships the `skills/mysterbox-agent` skill and end-to-end CLI documentation.

## Verification

The release was checked with `npm run lint`, `npm run build`, `npm run test:vlt2`, `cargo check`, the skill validator, and `npm run test:e2e`.

The macOS DMG is an unsigned local build. macOS may ask the user to approve the application in Privacy & Security on first launch.
