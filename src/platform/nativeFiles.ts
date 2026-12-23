/** The phone's modules for files, loaded on demand so that the web bundle never holds them. Jest can't run `import()`: tests replace this file. */
export const loadFileSystem = () => import('expo-file-system');
export const loadSharing = () => import('expo-sharing');
