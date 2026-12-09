import axios from 'axios';
import { logger } from 'src/common';
import {
  FawazExchangeApi,
  getFawazFeedAgeDays,
  resetFawazCache,
} from './fawaz-exchange-api.source';

jest.mock('axios');
const mockedGet = axios.get as jest.Mock;

// Feeds in tests that run on the real clock must be dated today to pass the freshness check.
const TODAY = new Date().toISOString().slice(0, 10);

describe('FawazExchangeApi', () => {
  let source: FawazExchangeApi;
  let logData: jest.SpyInstance;

  beforeEach(() => {
    resetFawazCache();
    mockedGet.mockReset();
    source = new FawazExchangeApi();
    logData = jest.spyOn(source, 'logData').mockResolvedValue(true);
    jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('deduplicates concurrent and repeated stablecoin feed requests across fiats', async () => {
    mockedGet.mockImplementation(async (url: string) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (url.endsWith('/usdt.json')) {
        return {
          data: {
            date: TODAY,
            usdt: { kes: 129.2, ghs: 15.8 },
          },
        };
      }
      return {
        data: {
          date: TODAY,
          usdc: { kes: 129.4, ghs: 15.9 },
        },
      };
    });

    const [kesRes, ghsRes] = await Promise.all([
      source.fetchData('KES'),
      source.fetchData('GHS'),
    ]);

    expect(kesRes.success).toBe(true);
    expect(ghsRes.success).toBe(true);
    expect(mockedGet).toHaveBeenCalledTimes(2);
    expect(logData).toHaveBeenCalledTimes(2);
  });

  it('rejects non-finite and non-positive feed values', async () => {
    mockedGet.mockImplementation(async (url: string) => {
      if (url.endsWith('/usdt.json')) {
        return {
          data: {
            date: TODAY,
            usdt: { kes: NaN },
          },
        };
      }
      return {
        data: {
          date: TODAY,
          usdc: { kes: -12 },
        },
      };
    });

    const res = await source.fetchData('KES');

    expect(res.success).toBe(false);
    expect(logData).not.toHaveBeenCalled();
  });

  it('refetches feeds after the 5-minute cache expires', async () => {
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date('2026-11-09T12:00:00.000Z'));
      let version = 1;
      mockedGet.mockImplementation(async (url: string) => {
        if (url.endsWith('/usdt.json')) {
          return {
            data: {
              date: '2026-11-09',
              usdt: { kes: 129 + version },
            },
          };
        }
        return {
          data: {
            date: '2026-11-09',
            usdc: { kes: 130 + version },
          },
        };
      });

      const first = await source.fetchData('KES');
      expect(first.success).toBe(true);
      expect(mockedGet).toHaveBeenCalledTimes(2);

      jest.advanceTimersByTime(4 * 60 * 1000);
      await source.fetchData('KES');
      expect(mockedGet).toHaveBeenCalledTimes(2);

      version = 2;
      jest.advanceTimersByTime(60 * 1000);
      const refreshed = await source.fetchData('KES');
      expect(refreshed.success).toBe(true);
      expect(mockedGet).toHaveBeenCalledTimes(4);
      expect(logData).toHaveBeenLastCalledWith([
        expect.objectContaining({ stablecoin: 'USDT', buyRate: 131 }),
        expect.objectContaining({ stablecoin: 'USDC', buyRate: 132 }),
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not cache failed feed fetches', async () => {
    mockedGet
      .mockRejectedValueOnce(new Error('network error'))
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce({
        data: { date: TODAY, usdt: { kes: 129.2 } },
      })
      .mockResolvedValueOnce({
        data: { date: TODAY, usdc: { kes: 129.4 } },
      });

    const failed = await source.fetchData('KES');
    expect(failed.success).toBe(false);
    expect(mockedGet).toHaveBeenCalledTimes(2);

    const recovered = await source.fetchData('KES');
    expect(recovered.success).toBe(true);
    expect(mockedGet).toHaveBeenCalledTimes(4);
    expect(logData).toHaveBeenCalledTimes(1);
  });
  describe('feed freshness', () => {
    const mockFeeds = (usdtDate: string, usdcDate: string) => {
      mockedGet.mockImplementation(async (url: string) => {
        if (url.endsWith('/usdt.json')) {
          return { data: { date: usdtDate, usdt: { kes: 129.2 } } };
        }
        return { data: { date: usdcDate, usdc: { kes: 129.4 } } };
      });
    };

    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-11-12T15:00:00.000Z'));
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('accepts a feed dated exactly two days ago', async () => {
      mockFeeds('2026-11-10', '2026-11-10');

      const res = await source.fetchData('KES');

      expect(res.success).toBe(true);
      expect(logData).toHaveBeenCalledTimes(1);
    });

    it('rejects feeds more than two days old instead of saving them as current', async () => {
      mockFeeds('2026-11-09', '2026-11-09');

      const res = await source.fetchData('KES');

      expect(res.success).toBe(false);
      expect(logData).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Skipping stale or undated'),
      );
    });

    it('keeps the fresh stablecoin when only one feed is stale', async () => {
      mockFeeds('2026-11-01', '2026-11-12');

      const res = await source.fetchData('KES');

      expect(res.success).toBe(true);
      expect(logData).toHaveBeenCalledWith([
        expect.objectContaining({ stablecoin: 'USDC', date: '2026-11-12' }),
      ]);
    });

    it('rejects malformed or far-future feed dates', async () => {
      mockFeeds('12/11/2026', '2026-11-20');

      const res = await source.fetchData('KES');

      expect(res.success).toBe(false);
      expect(logData).not.toHaveBeenCalled();
    });
  });

  describe('getFawazFeedAgeDays', () => {
    const now = Date.parse('2026-11-12T00:30:00.000Z');

    it('counts whole UTC days', () => {
      expect(getFawazFeedAgeDays('2026-11-12', now)).toBe(0);
      expect(getFawazFeedAgeDays('2026-11-10', now)).toBe(2);
      expect(getFawazFeedAgeDays('2026-11-13', now)).toBe(-1);
    });

    it('returns null for malformed dates', () => {
      expect(getFawazFeedAgeDays('', now)).toBeNull();
      expect(getFawazFeedAgeDays('2026-13-45', now)).toBeNull();
      expect(getFawazFeedAgeDays('latest', now)).toBeNull();
    });
  });
});
