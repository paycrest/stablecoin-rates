import axios from 'axios';
import { calculateMedian, logger } from 'src/common';
import { Binance } from './binance.source';

jest.mock('axios');
const mockedPost = axios.post as jest.Mock;

describe('Binance', () => {
  let source: Binance;
  let logData: jest.SpyInstance;

  beforeEach(() => {
    mockedPost.mockReset();
    source = new Binance();
    jest
      .spyOn(source as any, 'queuedRequest')
      .mockImplementation((fn: any) => fn());
    logData = jest.spyOn(source, 'logData').mockResolvedValue(true);
    jest.spyOn(logger, 'warn').mockImplementation();
    jest.spyOn(logger, 'error').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('filters out non-finite and non-positive ad prices before computing medians', async () => {
    mockedPost.mockImplementation(async (_url: string, body: any) => {
      if (body.asset === 'USDT' && body.tradeType === 'BUY') {
        return {
          data: {
            data: [
              { adv: { price: 'NaN' } },
              { adv: { price: '-5' } },
              { adv: { price: '0' } },
              { adv: { price: 'Infinity' } },
              { adv: { price: '130' } },
              { adv: { price: '132' } },
            ],
          },
        };
      }
      if (body.asset === 'USDT' && body.tradeType === 'SELL') {
        return {
          data: {
            data: [
              { adv: { price: '128' } },
              { adv: { price: '129' } },
              { adv: { price: '130' } },
            ],
          },
        };
      }
      return { data: { data: [] } };
    });

    const res = await source.fetchData('KES');

    expect(res.success).toBe(true);
    expect(logData).toHaveBeenCalledWith([
      {
        fiat: 'KES',
        stablecoin: 'USDT',
        buyRate: 131,
        sellRate: 129,
        source: 'binance',
      },
    ]);
  });

  it('calculateMedian does not mutate input arrays and returns NaN when empty', () => {
    const input = [30, 10, 20, -5, NaN];
    const snapshot = [...input];
    expect(calculateMedian(input)).toBe(20);
    expect(input).toEqual(snapshot);
    expect(calculateMedian([])).toBeNaN();
    expect(calculateMedian([0, -1, Infinity])).toBeNaN();
  });
});
