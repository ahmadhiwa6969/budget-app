import React from 'react';
import { useDataStatus } from '../data';
import { StatusScreen } from '../StatusScreen';

/** Like the tabs layout: renders its children only once the budget repository is loaded. */
export function DataGate({ children }: { children: React.ReactNode }) {
  const data = useDataStatus();
  if (data.error)
    return (
      <StatusScreen
        title="Couldn't load your budget."
        body={data.error}
        actions={[{ label: 'Retry', onPress: data.retry }]}
      />
    );
  return data.ready ? <>{children}</> : null;
}
