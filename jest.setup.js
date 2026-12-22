// The library's own mock: insets are 0 unless a test provides some, and no provider is needed.
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);
