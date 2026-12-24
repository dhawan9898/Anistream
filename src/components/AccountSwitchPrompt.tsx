// AccountSwitchPrompt.tsx - Asked when a different account signs in on a device with a library.
import React, { useSyncExternalStore } from 'react';
import { ConfirmModal } from 'streamkit/ui/ConfirmModal.tsx';
import { cloud } from '../services/cloudAccount.ts';

export const AccountSwitchPrompt: React.FC = () => {
  const email = useSyncExternalStore(cloud.subscribe, () => cloud.getStatus().accountSwitch);
  return (
    <ConfirmModal
      open={!!email}
      title="A different account"
      message={`The history and My List on this device belong to another account. Add them to ${email}? If you keep them separate, they are saved on this device and come back when that account signs in again.`}
      confirmLabel="Add them"
      cancelLabel="Keep separate"
      // Back and a tap outside also land here: the choice that shares nothing and loses nothing.
      onCancel={() => void cloud.resolveAccountSwitch('separate')}
      onConfirm={() => void cloud.resolveAccountSwitch('add')}
    />
  );
};
