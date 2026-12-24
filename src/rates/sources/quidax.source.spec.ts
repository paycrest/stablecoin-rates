import axios from 'axios';
import { logger } from 'src/common';
import { Quidax } from './quidax.source';

jest.mock('axios');
const mockedGet = axios.get as jest.Mock;

const OPENAPI = (market: string) =>
  `https://openapi.quidax.io/exchange-open-api/api/v1/markets/tickers/${market}`;
const APP = (market: string) =>
  `https://app.quidax.io/api/v1/markets/tickers/${market}`;

// Real ticker captured from app.quidax.io on 2026-11-09. Monierate listed the
// same quotes for Quidax-backed provider "Doux" as buy 1383.01 / sell 1377.48.
const TICKER = { buy: '1377.48', sell: '1383.01' };

// Real responses captured on 2026-12-22. app.quidax.io's usdtngn book was
// one-sided (sell "0.0"); openapi.quidax.io served a live two-sided book with
// numeric buy/sell.
const APP_ONE_SIDED = {
  status: 200,
  data: {
    status: 'success',
    message: 'Successful',
    data: {
      at: 1797927332,
      ticker: {
        buy: '1447.51',
        sell: '0.0',
        low: '1452.48',
        high: '1512.54',
        open: '1505.69',
        last: '1503.54',
        vol: '37.99',
      },
      market: 'usdtngn',
    },
  },
};
const OPENAPI_LIVE = {
  status: 200,
  data: {
    status: 'success',
    message: 'Successful',
    data: {
      usdtngn: {
        ticker: {
          high: '1494',
          vol: '1129368.04432699',
          last: 1469.45,
          low: '1461.52',
          buy: 1461.91,
          sell: 1469.45,
          open: '1493',
        },
        at: 1797927330000,
      },
    },
  },
};

const openApiBody = (ticker: unknown, market = 'usdtngn') => ({
  status: 200,
  data: {
    status: 'success',
    data: { [market]: { ticker, at: 1797927330000 } },
  },
});

describe('Quidax', () => {
  describe('toRates', () => {
    it('maps the order-book bid/ask onto the buyRate > sellRate convention', () => {
      // buyRate is what a user pays to buy USDT (the ask), sellRate is what
      // they receive selling it (the bid), matching Monierate and Binance P2P.
      expect(Quidax.toRates(TICKER)).toEqual({
        buyRate: 1383.01,
        sellRate: 1377.48,
      });
    });

    it('accepts numeric buy/sell values from openapi.quidax.io', () => {
      expect(Quidax.toRates({ buy: 1461.91, sell: 1469.45 })).toEqual({
        buyRate: 1469.45,
        sellRate: 1461.91,
      });
    });

    it('rejects crossed or invalid tickers', () => {
      expect(Quidax.toRates({ buy: '1400', sell: '1380' })).toBeNull();
      expect(Quidax.toRates({ buy: 'abc', sell: '1380' })).toBeNull();
      expect(Quidax.toRates({ buy: '0', sell: '0' })).toBeNull();
      expect(Quidax.toRates({ buy: 'Infinity', sell: 'Infinity' })).toBeNull();
      expect(Quidax.toRates({ buy: '-Infinity', sell: 'Infinity' })).toBeNull();
    });

    it('rejects zero, negative, missing or non-numeric bid/ask', () => {
      // The one-sided app.quidax.io NGN book.
      expect(Quidax.toRates({ buy: '1447.51', sell: '0.0' })).toBeNull();
      expect(Quidax.toRates({ buy: 0, sell: 1469.45 })).toBeNull();
      expect(Quidax.toRates({ buy: -1461.91, sell: 1469.45 })).toBeNull();
      expect(Quidax.toRates({ buy: 1461.91, sell: -1469.45 })).toBeNull();
      expect(Quidax.toRates({ sell: 1469.45 })).toBeNull();
      expect(Quidax.toRates({ buy: 1461.91 })).toBeNull();
      expect(Quidax.toRates({ buy: null, sell: null })).toBeNull();
      expect(Quidax.toRates({ buy: '', sell: '1469.45' })).toBeNull();
      expect(Quidax.toRates({ buy: '1461.91abc', sell: '1469.45' })).toBeNull();
      expect(Quidax.toRates({ buy: true, sell: 1469.45 })).toBeNull();
      expect(Quidax.toRates({ buy: Infinity, sell: Infinity })).toBeNull();
      expect(Quidax.toRates({ buy: 'Infinity', sell: 'Infinity' })).toBeNull();
      expect(Quidax.toRates(undefined as any)).toBeNull();
    });
  });

  describe('extractTicker', () => {
    it('reads both the data.<market>.ticker and data.ticker shapes', () => {
      expect(Quidax.extractTicker(OPENAPI_LIVE.data.data, 'usdtngn')).toEqual(
        OPENAPI_LIVE.data.data.usdtngn.ticker,
      );
      expect(Quidax.extractTicker({ ticker: TICKER }, 'usdtngn')).toEqual(
        TICKER,
      );
    });

    it('returns null when no ticker is present', () => {
      expect(Quidax.extractTicker({}, 'usdtmxn')).toBeNull();
      expect(Quidax.extractTicker(undefined, 'usdtngn')).toBeNull();
      expect(
        Quidax.extractTicker({ usdtngn: { ticker: 'bad' } }, 'usdtngn'),
      ).toBeNull();
    });
  });

  describe('fetchData', () => {
    let source: Quidax;
    let logData: jest.SpyInstance;
    let warn: jest.SpyInstance;

    beforeEach(() => {
      mockedGet.mockReset();
      source = new Quidax();
      jest
        .spyOn(source as any, 'queuedRequest')
        .mockImplementation((fn: any) => fn());
      logData = jest.spyOn(source, 'logData').mockResolvedValue(true);
      warn = jest.spyOn(logger, 'warn').mockImplementation();
      jest.spyOn(logger, 'error').mockImplementation();
    });

    afterEach(() => jest.restoreAllMocks());

    it('saves the ticker in buy > sell order', async () => {
      mockedGet.mockResolvedValue({
        status: 200,
        data: {
          status: 'success',
          data: { at: 1794219610, ticker: TICKER, market: 'usdtngn' },
        },
      });

      const response = await source.fetchData('NGN');

      expect(response.success).toBe(true);
      expect(mockedGet).toHaveBeenCalledTimes(1);
      expect(mockedGet.mock.calls[0][0]).toBe(OPENAPI('usdtngn'));
      expect(logData).toHaveBeenCalledWith([
        {
          fiat: 'NGN',
          stablecoin: 'USDT',
          buyRate: 1383.01,
          sellRate: 1377.48,
          source: 'quidax',
        },
      ]);
    });

    it('saves the openapi.quidax.io data.<market>.ticker with numeric prices', async () => {
      mockedGet.mockResolvedValue(OPENAPI_LIVE);

      const response = await source.fetchData('NGN');

      expect(response.success).toBe(true);
      expect(mockedGet).toHaveBeenCalledTimes(1);
      expect(mockedGet.mock.calls[0][0]).toBe(OPENAPI('usdtngn'));
      expect(logData).toHaveBeenCalledWith([
        {
          fiat: 'NGN',
          stablecoin: 'USDT',
          buyRate: 1469.45,
          sellRate: 1461.91,
          source: 'quidax',
        },
      ]);
    });

    it('saves openapi.quidax.io prices sent as strings', async () => {
      mockedGet.mockResolvedValue(
        openApiBody({ buy: '1461.91', sell: '1469.45' }),
      );

      const response = await source.fetchData('NGN');

      expect(response.success).toBe(true);
      expect(logData).toHaveBeenCalledWith([
        expect.objectContaining({ buyRate: 1469.45, sellRate: 1461.91 }),
      ]);
    });

    it('falls back to app.quidax.io when openapi.quidax.io fails', async () => {
      mockedGet
        .mockRejectedValueOnce(new Error('timeout of 10000ms exceeded'))
        .mockResolvedValueOnce({
          status: 200,
          data: { status: 'success', data: { ticker: TICKER } },
        });

      const response = await source.fetchData('NGN');

      expect(response.success).toBe(true);
      expect(mockedGet.mock.calls.map((c) => c[0])).toEqual([
        OPENAPI('usdtngn'),
        APP('usdtngn'),
      ]);
      expect(logData).toHaveBeenCalledWith([
        expect.objectContaining({ buyRate: 1383.01, sellRate: 1377.48 }),
      ]);
    });

    it('falls back to app.quidax.io when openapi.quidax.io has no ticker or a one-sided book', async () => {
      for (const primary of [
        { status: 200, data: { status: 'success', data: {} } },
        openApiBody({ buy: 1461.91, sell: 0 }),
      ]) {
        mockedGet.mockReset();
        logData.mockClear();
        mockedGet.mockResolvedValueOnce(primary).mockResolvedValueOnce({
          status: 200,
          data: { status: 'success', data: { ticker: TICKER } },
        });

        const response = await source.fetchData('NGN');

        expect(response.success).toBe(true);
        expect(mockedGet.mock.calls[1][0]).toBe(APP('usdtngn'));
        expect(logData).toHaveBeenCalledTimes(1);
      }
    });

    it('saves nothing when both hosts return a zero-sided or missing book', async () => {
      mockedGet
        .mockResolvedValueOnce(APP_ONE_SIDED) // openapi returning app-like body
        .mockResolvedValueOnce(APP_ONE_SIDED);

      const response = await source.fetchData('NGN');

      expect(response.success).toBe(false);
      expect(mockedGet).toHaveBeenCalledTimes(2);
      expect(logData).not.toHaveBeenCalled();
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('sell=0.0');
    });

    it('saves nothing when the ask or bid is missing', async () => {
      mockedGet.mockResolvedValue(openApiBody({ buy: 1461.91 }));

      const response = await source.fetchData('NGN');

      expect(response.success).toBe(false);
      expect(logData).not.toHaveBeenCalled();
    });

    it('fails and logs diagnostics on a block page', async () => {
      mockedGet.mockResolvedValue({
        status: 403,
        statusText: 'Forbidden',
        headers: { 'content-type': 'text/html', server: 'cloudflare' },
        data: '<html><title>Attention Required! | Cloudflare</title></html>',
        config: { url: 'https://app.quidax.io/x' },
      });

      const response = await source.fetchData('NGN');

      expect(response.success).toBe(false);
      expect(logData).not.toHaveBeenCalled();
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('"status":403');
      expect(logged).toContain('Attention Required');
    });

    it('fails when saving fails', async () => {
      mockedGet.mockResolvedValue({
        status: 200,
        data: { status: 'success', data: { ticker: TICKER } },
      });
      logData.mockResolvedValue(false);

      const response = await source.fetchData('NGN');

      expect(response.success).toBe(false);
    });
  });
});
