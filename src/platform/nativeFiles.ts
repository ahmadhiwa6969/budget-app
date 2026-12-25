/** Modules for files and pictures, loaded on demand so that the web bundle, and the start of the app, never hold them. Jest can't run `import()`: tests replace this file. */
export const loadFileSystem = () => import('expo-file-system');
export const loadSharing = () => import('expo-sharing');
export const loadImagePicker = () => import('expo-image-picker');
/** Also for the web. */
export const loadImageManipulator = () => import('expo-image-manipulator');
