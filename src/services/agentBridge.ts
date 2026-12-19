import { VaultData } from '../types';

function isTauri(): boolean {
  return typeof (window as any).__TAURI_INTERNALS__ !== 'undefined';
}

async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw new Error('Agent broker is available in the desktop app only.');
  const { invoke: tauriInvoke } = await import('@tauri-apps/api/core');
  return tauriInvoke<T>(command, args);
}

export interface PendingPairing {
  request_id: string;
  agent_id: string;
  display_name: string;
  public_key: string;
  requested_permissions: string[];
}

export function publishVaultState(
  vault: VaultData,
  masterPassword: string,
  vaultPath: string | null,
  vaultFormat: 'v1' | 'v2' | null,
): Promise<void> {
  return invoke('agent_set_vault_state', {
    vaultJson: JSON.stringify(vault),
    masterPassword,
    vaultPath,
    vaultFormat,
  });
}

export function clearVaultState(): Promise<void> {
  return invoke('agent_clear_vault_state');
}

export function pendingPairings(): Promise<PendingPairing[]> {
  return invoke('agent_pending_pairings');
}

export function approvePairing(requestId: string, permissions: string[]): Promise<void> {
  return invoke('agent_approve_pairing', { requestId, permissions });
}

export function rejectPairing(requestId: string): Promise<void> {
  return invoke('agent_reject_pairing', { requestId });
}
