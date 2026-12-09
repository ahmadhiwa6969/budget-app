// Web is online-only (Supabase repository): no device database, and no expo-sqlite in the bundle.
import type { DeviceDbDriver } from './deviceDb';

const unavailable = async (): Promise<never> => {
  throw new Error('The device database is not available on web.');
};

export const openDeviceDatabase = unavailable;
export const deleteDeviceDatabase = unavailable;
export const deviceDbDriver: DeviceDbDriver = { open: unavailable, destroy: unavailable };
