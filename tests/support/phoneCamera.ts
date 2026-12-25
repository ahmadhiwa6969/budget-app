import type { phoneFiles } from './phoneFiles';

const segment = (marker: number, body: string) => {
  const b = Buffer.from(body, 'latin1');
  return Buffer.concat([Buffer.from([0xff, marker, (b.length + 2) >> 8, (b.length + 2) & 255]), b]);
};
/** A whole JPEG as far as its segments go, of `size` bytes at least. With `details` it says where it was taken. */
export function jpeg(size = 0, { details = false } = {}): Uint8Array {
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      ...(details ? [segment(0xe1, 'Exif\0\0GPS 36.19N 44.01E'), segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0')] : []),
      segment(0xdb, 'table'),
      segment(0xda, 'scan'),
      Buffer.alloc(size, 7),
      Buffer.from([0xff, 0xd9]),
    ]),
  );
}

/**
 * Stand-ins for expo-image-picker and expo-image-manipulator 58 on Android, as in their sources (ImagePickerModule.kt, MediaHandler.kt,
 * ImageManipulatorModule.kt): the picker leaves a copy of the whole photo in the cache, the resizer writes a new file at each save.
 */
export function phoneCamera(phone: () => ReturnType<typeof phoneFiles>) {
  let n = 0;
  const put = (folder: string, bytes: Uint8Array) => {
    const path = `/cache/${folder}/${++n}.jpeg`;
    phone().put(path, '');
    phone().disk.set(path, { bytes: Buffer.from(bytes), at: Date.now() });
    return `file://${path}`;
  };
  const photo = { width: 16320, height: 12240 };
  const state = {
    photo,
    /** The size of the file at each quality; a larger picture makes a larger file. */
    bytesFor: (_max: number, _quality: number) => 300_000,
    saves: [] as { maxWidth?: number; maxHeight?: number; compress?: number; format?: string }[],
    released: 0,
    manipulated: 0,
    renderError: null as Error | null,
  };
  const cancelled = { canceled: true, assets: null };
  const picked = async () => ({ canceled: false, assets: [{ uri: put('ImagePicker', jpeg(5_000_000, { details: true })), ...state.photo }] });
  const picker = {
    requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
    launchCameraAsync: jest.fn(async (_options?: object): Promise<any> => picked()),
    launchImageLibraryAsync: jest.fn(async (_options?: object): Promise<any> => picked()),
  };
  const manipulator = {
    SaveFormat: { JPEG: 'jpeg' },
    ImageManipulator: {
      manipulate(uri: string, { maxWidth, maxHeight }: { maxWidth?: number; maxHeight?: number } = {}) {
        state.manipulated++;
        const release = () => void state.released++;
        const scale = Math.min(1, (maxWidth ?? Infinity) / state.photo.width, (maxHeight ?? Infinity) / state.photo.height);
        const [width, height] = [Math.round(state.photo.width * scale), Math.round(state.photo.height * scale)];
        return {
          async renderAsync() {
            if (state.renderError) throw state.renderError;
            if (!phone().disk.has(uri.slice(7))) throw new Error(`Loading failed: ${uri}`);
            return {
              release,
              async saveAsync({ compress = 1, format }: { compress?: number; format?: string }) {
                state.saves.push({ maxWidth, maxHeight, compress, format });
                return { uri: put('ImageManipulator', jpeg(state.bytesFor(maxWidth!, compress), { details: true })), width, height };
              },
            };
          },
          release,
        };
      },
    },
  };
  return { picker, manipulator, state, cancelled, put };
}
