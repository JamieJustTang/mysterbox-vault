# AgentVaultCard

`get-card` returns the complete logical card after the lease grants `read_full_card`.

The object includes the normal `VaultCard` fields, `schemaVersion`, and an optional local icon with `mimeType`, `dataBase64`, `sha256`, and `sourceHost`.

The master password, derived key, lease signing key, and broker internals are never part of the response.
