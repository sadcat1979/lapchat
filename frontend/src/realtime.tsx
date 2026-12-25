import { createContext, useContext, type ReactNode } from 'react';
import { RealtimeClient, buildSocketUrl } from './socket';

interface RealtimeValue {
  client: RealtimeClient;
  online: boolean;
}

const RealtimeContext = createContext<RealtimeValue | null>(null);

export function RealtimeProvider({ value, children }: { value: RealtimeValue; children: ReactNode }) {
  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeValue {
  const value = useContext(RealtimeContext);
  if (!value) throw new Error('useRealtime must be used within RealtimeProvider');
  return value;
}

export function createRealtimeClient(): RealtimeClient {
  return new RealtimeClient(buildSocketUrl());
}
