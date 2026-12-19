import React, { useEffect, useRef } from 'react';
import { VaultProvider, useVault } from './context/VaultContext';
import { UnlockScreen } from './components/UnlockScreen';
import { Dashboard } from './components/Dashboard';
import { approvePairing, pendingPairings, rejectPairing } from './services/agentBridge';

const AppContent: React.FC = () => {
  const { isLocked } = useVault();
  const handledPairings = useRef(new Set<string>());

  useEffect(() => {
    if (isLocked) return;
    let disposed = false;
    const check = async () => {
      try {
        const pending = await pendingPairings();
        for (const request of pending) {
          if (disposed || handledPairings.current.has(request.request_id)) continue;
          handledPairings.current.add(request.request_id);
          const permissions = request.requested_permissions.length ? request.requested_permissions : ['read_full_card'];
          const approved = window.confirm(
            `Agent "${request.display_name}" requests local MysterBox access.\n\nPermissions: ${permissions.join(', ')}\n\nApprove this pairing?`
          );
          if (approved) await approvePairing(request.request_id, permissions);
          else await rejectPairing(request.request_id);
        }
      } catch {
        // The bridge is intentionally silent in browser builds.
      }
    };
    check();
    const timer = window.setInterval(check, 2000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [isLocked]);

  return (
    <>
      {isLocked ? <UnlockScreen /> : <Dashboard />}
    </>
  );
};

export default function App() {
  return (
    <VaultProvider>
      <AppContent />
    </VaultProvider>
  );
}
