import axios from 'axios';
import { logger } from 'src/common';
import { FawazExchangeApi, resetFawazCache } from './fawaz-exchange-api.source';

jest.mock('axios');
const mockedGet = axios.get as jest.Mock;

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
            date: '2026-11-09',
            usdt: { kes: 129.2, ghs: 15.8 },
          },
        };
      }
      return {
        data: {
          date: '2026-11-09',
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
            date: '2026-11-09',
            usdt: { kes: NaN },
          },
        };
      }
      return {
        data: {
          date: '2026-11-09',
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
        data: { date: '2026-11-09', usdt: { kes: 129.2 } },
      })
      .mockResolvedValueOnce({
        data: { date: '2026-11-09', usdc: { kes: 129.4 } },
      });

    const failed = await source.fetchData('KES');
    expect(failed.success).toBe(false);
    expect(mockedGet).toHaveBeenCalledTimes(2);

    const recovered = await source.fetchData('KES');
    expect(recovered.success).toBe(true);
    expect(mockedGet).toHaveBeenCalledTimes(4);
    expect(logData).toHaveBeenCalledTimes(1);
  });
});
