import axios from 'axios';
import { logger } from '../common';
import {
  getUsdcUsdtPeg,
  isPegInBand,
  resetUsdcUsdtPegCache,
} from './usdc-usdt-peg';

describe('usdc-usdt-peg', () => {
  let get: jest.SpyInstance;

  beforeEach(() => {
    resetUsdcUsdtPegCache();
    jest.spyOn(logger, 'warn').mockImplementation();
    get = jest.spyOn(axios, 'get');
  });

  afterEach(() => jest.restoreAllMocks());

  it('accepts only values near 1.0', () => {
    expect(isPegInBand(1.0011)).toBe(true);
    expect(isPegInBand(0.98)).toBe(false);
    expect(isPegInBand(1.02)).toBe(false);
    expect(isPegInBand(NaN)).toBe(false);
  });

  it('uses the Binance book mid and caches it', async () => {
    get.mockResolvedValue({ data: { bidPrice: '1.0010', askPrice: '1.0012' } });
    const peg = await getUsdcUsdtPeg();
    expect(peg).toEqual(expect.objectContaining({ source: 'binance' }));
    expect(peg?.rate).toBeCloseTo(1.0011, 6);
    await getUsdcUsdtPeg();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('falls back to Fawaz when Binance fails', async () => {
    get
      .mockRejectedValueOnce(new Error('451'))
      .mockResolvedValueOnce({ data: { usdc: { usdt: 1.0012 } } });
    const peg = await getUsdcUsdtPeg();
    expect(peg).toEqual(
      expect.objectContaining({ source: 'fawaz-exchange-api', rate: 1.0012 }),
    );
  });

  it('returns null when every value is out of band', async () => {
    get
      .mockResolvedValueOnce({ data: { bidPrice: '0.95', askPrice: '0.96' } })
      .mockResolvedValueOnce({ data: { usdc: { usdt: 0.95 } } });
    expect(await getUsdcUsdtPeg()).toBeNull();
  });

  it('serves bounded stale-if-error peg with failure backoff when providers fail after expiry', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-11-09T12:00:00.000Z'));
      get.mockResolvedValueOnce({
        data: { bidPrice: '1.0010', askPrice: '1.0012' },
      });

      const initial = await getUsdcUsdtPeg();
      expect(initial?.fetchedAt).toBe(
        new Date('2026-11-09T12:00:00.000Z').getTime(),
      );

      jest.advanceTimersByTime(3 * 60 * 1000);
      get.mockRejectedValue(new Error('network error'));

      const stale1 = await getUsdcUsdtPeg();
      expect(stale1).toEqual(initial);
      const callsAfterFirstFailure = get.mock.calls.length;

      jest.advanceTimersByTime(5 * 1000);
      const stale2 = await getUsdcUsdtPeg();
      expect(stale2).toEqual(initial);
      expect(get.mock.calls.length).toBe(callsAfterFirstFailure);

      jest.advanceTimersByTime(11 * 1000);
      const stale3 = await getUsdcUsdtPeg();
      expect(stale3).toEqual(initial);
      expect(get.mock.calls.length).toBeGreaterThan(callsAfterFirstFailure);
    } finally {
      jest.useRealTimers();
    }
  });

  it('returns null once the stale peg exceeds the max age', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-11-09T12:00:00.000Z'));
      get.mockResolvedValueOnce({
        data: { bidPrice: '1.0010', askPrice: '1.0012' },
      });

      const initial = await getUsdcUsdtPeg();
      expect(initial).not.toBeNull();

      jest.advanceTimersByTime(5 * 60 * 1000 + 1);
      get.mockRejectedValue(new Error('network error'));

      expect(await getUsdcUsdtPeg()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});
