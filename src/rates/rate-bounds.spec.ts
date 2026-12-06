import { logger } from '../common';
import { isRateInBounds, warnOutOfBounds } from './rate-bounds';

describe('isRateInBounds', () => {
  afterEach(() => jest.restoreAllMocks());

  it('rejects NGN rates outside 500-5000', () => {
    expect(isRateInBounds('NGN', 1383, 1377)).toBe(true);
    expect(isRateInBounds('NGN', 0.89, 0.88)).toBe(false);
    expect(isRateInBounds('NGN', 1383, 0.88)).toBe(false);
    expect(isRateInBounds('ngn', 6000, 1377)).toBe(false);
  });

  it('allows valid positive fiats without explicit range bounds', () => {
    expect(isRateInBounds('KES', 129, 128)).toBe(true);
  });

  it('rejects non-finite and non-positive values for all fiats', () => {
    for (const bad of [NaN, Infinity, -Infinity, 0, -1, null, undefined]) {
      expect(isRateInBounds('KES', bad as number, 128)).toBe(false);
      expect(isRateInBounds('KES', 129, bad as number)).toBe(false);
    }
  });

  it('logs allowed > 0 when warning on fiats without configured range bounds', () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation();
    warnOutOfBounds('save', 'KES', 'USDT', 'test', 0, -5);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('allowed > 0'));
  });
});
