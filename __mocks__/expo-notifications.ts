// Jest's stand-in for expo-notifications (a root __mocks__ entry for a node module applies to every
// test). The real package needs its native module and warns about Expo Go on import. Tests that
// check src/platform/notifications.ts itself replace this with their own jest.doMock.
export const AndroidImportance = { DEFAULT: 3, HIGH: 4 };
export const SchedulableTriggerInputTypes = { DATE: 'date' };
export const setNotificationHandler = jest.fn();
export const setNotificationChannelAsync = jest.fn(async () => null);
export const getPermissionsAsync = jest.fn(async () => ({ status: 'undetermined', canAskAgain: true, granted: false }));
export const requestPermissionsAsync = jest.fn(async () => ({ status: 'denied', canAskAgain: false, granted: false }));
export const cancelAllScheduledNotificationsAsync = jest.fn(async () => {});
export const dismissAllNotificationsAsync = jest.fn(async () => {});
export const scheduleNotificationAsync = jest.fn(async () => 'notification-id');
export const getLastNotificationResponse = jest.fn(() => null);
export const clearLastNotificationResponse = jest.fn();
export const addNotificationResponseReceivedListener = jest.fn(() => ({ remove: jest.fn() }));
