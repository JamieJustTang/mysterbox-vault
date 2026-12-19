---
name: mysterbox-agent
description: Use the local MysterBox CLI to search and operate an unlocked password vault through an approved short-lived agent lease.
metadata:
  short-description: Call MysterBox safely from an agent
---

# MysterBox agent workflow

Use this skill when a task needs credentials, secure notes, TOTP codes, or vault entries from the local MysterBox application.

## Connection

The CLI talks to the unlocked MysterBox desktop application over its local Unix socket. Do not read `.vlt` or `.vlt2` files directly and do not ask the user for the master password.

Start with:

```bash
mysterbox agent status --json
```

If the result is `VAULT_LOCKED`, ask the user to open and unlock MysterBox. If pairing is required, run `mysterbox agent pair --json` and wait for the user to approve the named agent and requested permissions in the MysterBox window.

Create a short-lived lease before reading entries:

```bash
mysterbox agent lease --permission read_full_card --ttl 300 --max-uses 20 --json
```

For a legacy vault conversion, request the separate export permission and pass the currently opened `.vlt` path. The Broker uses the already unlocked vault and never asks the agent for the master password:

```bash
mysterbox agent lease --permission export --ttl 300 --max-uses 1 --json
mysterbox vault convert /path/to/vault.vlt --output /path/to/vault.vlt2 --lease "$MYSTERBOX_LEASE" --json
```

## Reading entries

Search metadata before requesting a full card:

```bash
mysterbox vault search --query "example" --lease "$MYSTERBOX_LEASE" --json
mysterbox vault get-card --id <card-id> --lease "$MYSTERBOX_LEASE" --json
```

Before calling `get-card`, ask the user for explicit, task-scoped permission. State which account or category is needed, which fields will be used, and why. Examples include “the GitHub account password for this login task” or “TOTP codes for accounts tagged `Agent管理`”. Do not request the entire vault when one card or one field category is sufficient. Metadata search may identify candidates, but it does not authorize reading secret fields.

The full card may contain passwords, TOTP seeds, notes, custom fields, attachments, and a local icon. Keep these values in memory only for the current action. Never place them in logs, shell history, temporary files, or user-visible messages unless the user explicitly asks for a specific value.

## Mutations

Mutations require their own approved permission. Creating a card may proceed from the user's direct creation instruction without a separate read-secret prompt. Validate the card ID and revision before updating. Treat a revision conflict as a failed operation and fetch the current card again.

An agent may manage tags when the user asks it to organize cards. Prefer a dedicated tag such as `Agent管理` for agent-created or agent-maintained entries. Confirm the tag name and scope before applying it, keep existing tags, and never use tags as a reason to read secret fields. Tag creation and card updates still require the approved mutation lease.

## Failure handling

- `VAULT_LOCKED` means the desktop vault is unavailable.
- `PAIRING_REQUIRED` means user approval is pending.
- `LEASE_EXPIRED` or `LEASE_REVOKED` means create a new lease after approval.
- Never retry a denied permission by widening the request automatically.
- A successful conversion writes a sibling `.vlt2` atomically and preserves the original `.vlt`.

## Installation

From the repository root, install this project skill into the local Codex skill directory:

```bash
./scripts/install-skill.sh
```

The project copy under `skills/mysterbox-agent` is the source of truth.
