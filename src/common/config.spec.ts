import { config, DEFAULT_RATE_MAX_AGE_MINUTES, setupConfig } from './config';
import { calculateMedian } from './index';

describe('config RATE_MAX_AGE_MINUTES', () => {
  const original = { ...process.env };

  beforeEach(() => {
    process.env.DATABASE_URL = 'sqlite::memory:';
    delete process.env.RATE_MAX_AGE_MINUTES;
  });

  afterEach(() => {
    process.env = { ...original };
  });

  it('defaults to 30 minutes', async () => {
    expect(await setupConfig()).toBeUndefined();
    expect(config.RATE_MAX_AGE_MINUTES).toBe(DEFAULT_RATE_MAX_AGE_MINUTES);
    expect(DEFAULT_RATE_MAX_AGE_MINUTES).toBe(30);
  });

  it('parses a numeric override', async () => {
    process.env.RATE_MAX_AGE_MINUTES = '45';
    expect(await setupConfig()).toBeUndefined();
    expect(config.RATE_MAX_AGE_MINUTES).toBe(45);
  });

  it('rejects invalid values', async () => {
    process.env.RATE_MAX_AGE_MINUTES = 'abc';
    expect(await setupConfig()).toBeDefined();
    process.env.RATE_MAX_AGE_MINUTES = '0';
    expect(await setupConfig()).toBeDefined();
  });
});

describe('calculateMedian', () => {
  it('does not mutate input arrays and ignores non-finite or non-positive values', () => {
    const input = [30, 10, 20, -5, NaN];
    const snapshot = [...input];
    expect(calculateMedian(input)).toBe(20);
    expect(input).toEqual(snapshot);
    expect(calculateMedian([])).toBeNaN();
    expect(calculateMedian([0, -1, Infinity])).toBeNaN();
  });
});
