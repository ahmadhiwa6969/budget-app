import { RECEIPT_MAX_BYTES } from '../../src/domain/receipts';
import { jpeg, phoneCamera } from '../support/phoneCamera';
import { phoneFiles } from '../support/phoneFiles';

let mockPhone = phoneFiles();
let mockCamera = phoneCamera(() => mockPhone);
jest.mock('../../src/platform/nativeFiles', () => ({
  loadFileSystem: async () => mockPhone.fs,
  loadImagePicker: async () => ({ ...mockCamera.picker, getPendingResultAsync: async () => null }),
  loadImageManipulator: async () => mockCamera.manipulator,
}));

import { CAMERA_FAILED, deletePhotoTemps, holdPhotoSweeps, pendingPhoto, type PhotoSource, PHOTO_UNREADABLE, pickPhoto, type PickResult } from '../../src/platform/pickPhoto';
import { PHOTO_TOO_BIG } from '../../src/data/receiptStore';

const opened = jest.fn();
const pick = (source: PhotoSource = 'library') => pickPhoto(source, opened);
const photoOf = (r: PickResult) => {
  if (r.state !== 'picked') throw new Error(`not picked: ${r.state}`);
  return r.photo;
};

beforeEach(() => {
  mockPhone = phoneFiles();
  mockCamera = phoneCamera(() => mockPhone);
  opened.mockClear();
});

test('a photo of 200 megapixels is made small while it is read, and loses its details', async () => {
  const photo = photoOf(await pick());
  expect([photo.width, photo.height]).toEqual([1600, 1200]);
  expect(photo.bytes).toEqual(jpeg(300_000)); // the same without the details
  // Without these limits the resizer first reads the whole photo into memory: 800 MB.
  expect(mockCamera.state.saves).toEqual([{ maxWidth: 1600, maxHeight: 1600, compress: 0.7, format: 'jpeg' }]);
  // Any other quality makes the picker read the whole photo into memory, and copy its details.
  expect(mockCamera.picker.launchImageLibraryAsync).toHaveBeenCalledWith({ mediaTypes: ['images'], quality: 1 });
  expect(mockCamera.state.released).toBe(2);
  photo.discard();
});

test('the copy of the whole photo is deleted at once, the small one when it is no longer shown', async () => {
  const photo = photoOf(await pick());
  expect(mockPhone.names()).toEqual([photo.uri.slice(7)]);
  photo.discard();
  expect(mockPhone.names()).toEqual([]);
  photo.discard(); // twice does no harm
});

test('one that stays too large gets a lower quality, then a smaller size, always under the limit', async () => {
  mockCamera.state.bytesFor = (max) => (max === 1600 ? RECEIPT_MAX_BYTES + 1 : 1_000_000);
  const photo = photoOf(await pick());
  expect(photo.bytes.length).toBeLessThanOrEqual(RECEIPT_MAX_BYTES);
  expect(mockCamera.state.saves.map((s) => [s.maxWidth, s.compress])).toEqual([[1600, 0.7], [1600, 0.5], [1200, 0.5]]);
  expect(mockPhone.names()).toHaveLength(1);
  photo.discard();
  expect(mockCamera.state.released).toBe(6);
});

test('one that is too large at every size is refused, and leaves nothing', async () => {
  mockCamera.state.bytesFor = () => RECEIPT_MAX_BYTES + 1;
  await expect(pick()).rejects.toThrow(PHOTO_TOO_BIG);
  expect(mockPhone.names()).toEqual([]);
});

test('one that can’t be read has plain words, without a path, and leaves nothing', async () => {
  mockCamera.state.renderError = new Error('Loading bitmap failed: /data/user/0/x.jpeg');
  await expect(pick()).rejects.toThrow(PHOTO_UNREADABLE);
  expect(mockPhone.names()).toEqual([]);
  expect(mockCamera.state.released).toBe(1);
});

test('a small file that is cut off, as on a full disk, is not taken for a photo', async () => {
  const { manipulator, put } = mockCamera;
  const { manipulate } = manipulator.ImageManipulator;
  manipulator.ImageManipulator.manipulate = (uri, o) => ({
    ...manipulate(uri, o),
    renderAsync: async () => ({ release() {}, saveAsync: async () => ({ uri: put('ImageManipulator', jpeg(1000).slice(0, 500)), width: 1, height: 1 }) }),
  });
  await expect(pick()).rejects.toThrow(PHOTO_UNREADABLE);
  expect(mockPhone.names()).toEqual([]);
});

test('cancelling is no error and leaves nothing', async () => {
  mockCamera.picker.launchImageLibraryAsync.mockResolvedValue(mockCamera.cancelled);
  expect(await pick()).toEqual({ state: 'cancelled' });
  expect(mockCamera.state.manipulated).toBe(0);
});

describe('the camera', () => {
  test('is asked for only when a photo is to be taken; choosing asks for nothing', async () => {
    photoOf(await pick()).discard();
    expect(mockCamera.picker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    photoOf(await pick('camera')).discard();
    expect(mockCamera.picker.requestCameraPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(mockCamera.picker.launchCameraAsync).toHaveBeenCalledWith({ mediaTypes: ['images'], quality: 1 });
  });

  test.each([true, false])('refused: it doesn’t open, and the answer says whether it can be asked again (%p)', async (canAskAgain) => {
    mockCamera.picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: false, canAskAgain });
    expect(await pick('camera')).toEqual({ state: 'refused', canAskAgain });
    expect(mockCamera.picker.launchCameraAsync).not.toHaveBeenCalled();
    expect(opened).not.toHaveBeenCalled();
  });

  test('that can’t be opened has its own words', async () => {
    mockCamera.picker.launchCameraAsync.mockRejectedValue(new Error('Failed to resolve activity to handle the intent of type'));
    await expect(pick('camera')).rejects.toThrow(CAMERA_FAILED);
    expect(opened).toHaveBeenCalledTimes(1);
  });
});

test('what an app that was closed left behind is deleted, but no picture that is still shown', async () => {
  const photo = photoOf(await pick());
  mockCamera.put('ImagePicker', jpeg(10));
  mockCamera.put('ImageManipulator', jpeg(10));
  mockPhone.put('/cache/other.txt', 'x');
  await deletePhotoTemps();
  expect(mockPhone.names().sort()).toEqual(['/cache/other.txt', photo.uri.slice(7)].sort());
});

test('nothing is deleted under a photo that is being picked', async () => {
  let finish = (_: unknown) => {};
  mockCamera.picker.launchCameraAsync.mockReturnValue(new Promise((r) => (finish = r)));
  const run = pick('camera');
  await new Promise((r) => setTimeout(r, 5));
  const uri = mockCamera.put('ImagePicker', jpeg(10));
  await deletePhotoTemps();
  expect(mockPhone.names()).toHaveLength(1);
  finish({ canceled: false, assets: [{ uri }] });
  photoOf(await run).discard();
  expect(mockPhone.names()).toEqual([]);
});

test('nothing is deleted while the start is held, and all that is left behind at its end; an older hold ends nothing', async () => {
  const first = holdPhotoSweeps();
  const second = holdPhotoSweeps();
  mockCamera.put('ImagePicker', jpeg(10));
  await deletePhotoTemps();
  await first();
  expect(mockPhone.names()).toHaveLength(1);
  await second();
  expect(mockPhone.names()).toEqual([]);
});

test('a question about a pending picture that another start overtakes does not unprotect the camera', async () => {
  const pending = pendingPhoto();
  await holdPhotoSweeps()();
  await pending;
  let finish = (_: unknown) => {};
  mockCamera.picker.launchCameraAsync.mockReturnValue(new Promise((r) => (finish = r)));
  const run = pick('camera');
  await new Promise((r) => setTimeout(r, 5));
  const uri = mockCamera.put('ImagePicker', jpeg(10));
  await deletePhotoTemps();
  expect(mockPhone.names()).toHaveLength(1);
  finish({ canceled: false, assets: [{ uri }] });
  photoOf(await run).discard();
});
