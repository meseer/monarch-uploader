import { STORAGE } from '../../../src/core/config';
import { getUploadKeys, storeUploadKeys } from '../../../src/services/fistfulUploads/uploadKeys';
import { createFakeFistful } from '../../helpers/fakeFistful';
import { UPLOAD_KEYS } from '../../helpers/uploadKeys';

describe('the upload keys', () => {
  let stored;
  beforeEach(() => {
    stored = {};
    createFakeFistful().use(stored);
    storeUploadKeys(UPLOAD_KEYS);
  });

  it('are there until sending is turned off', () => {
    expect(getUploadKeys()).toEqual(UPLOAD_KEYS);
    storeUploadKeys(null);
    expect(getUploadKeys()).toBeNull();
  });

  it.each(['no JSON', '{}', '{"uploads":{"household":"h","generation":1,"publicKey":"00","tagSecret":"00"}}'])(
    'are none when what is stored is %s',
    (value) => {
      stored[STORAGE.FISTFUL_UPLOADS] = value;
      expect(getUploadKeys()).toBeNull();
    },
  );
});
