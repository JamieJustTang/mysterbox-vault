# MysterBox 2.1.2

## Fixes

- Desktop `.vlt2` unlock now delegates Argon2id and AES-256-GCM decryption to the Rust core, avoiding WebKit WebAssembly restrictions.
- The macOS DMG is rebuilt explicitly from the current release binary.
- Agent CLI documentation includes a complete pairing, lease, metadata search, scoped full-card read, conversion, and end-to-end validation example.
- Desktop vault search is available in the main dashboard layout.

## Security behavior

- Agents must receive task-scoped user permission before reading secret fields.
- Card creation from a direct user instruction does not require an additional read-secret prompt.
- Agent policies remain local and are stored with restrictive file permissions.
