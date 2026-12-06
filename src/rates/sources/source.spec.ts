import { Sequelize } from 'sequelize-typescript';
import { Rate } from 'src/database/models';
import { logger } from 'src/common';
import { Source } from './source';

class TestSource extends Source<'test'> {
  static sourceName = 'test' as const;
  async fetchData() {
    return { success: true, message: 'ok' };
  }
  async runQueued<T>(fn: () => Promise<T>): Promise<T> {
    return this.queuedRequest(fn);
  }
}

class OtherTestSource extends Source<'other'> {
  static sourceName = 'other' as const;
  async fetchData() {
    return { success: true, message: 'ok' };
  }
  async runQueued<T>(fn: () => Promise<T>): Promise<T> {
    return this.queuedRequest(fn);
  }
}

describe('Source.logData', () => {
  let sequelize: Sequelize;
  const source = new TestSource();

  beforeAll(async () => {
    sequelize = new Sequelize({
      dialect: 'sqlite',
      storage: ':memory:',
      logging: false,
      models: [Rate],
    });
    await sequelize.sync();
  });

  afterAll(async () => {
    await sequelize.close();
  });

  beforeEach(async () => {
    await Rate.destroy({ where: {}, force: true });
  });

  const record = {
    fiat: 'NGN',
    stablecoin: 'usdt',
    buyRate: 1381,
    sellRate: 1377,
    source: 'test' as const,
  };

  it('creates then updates a single row per fiat/stablecoin/source', async () => {
    expect(await source.logData([record])).toBe(true);
    expect(await source.logData([{ ...record, buyRate: 1382 }])).toBe(true);

    const rows = await Rate.findAll();
    expect(rows).toHaveLength(1);
    expect(rows[0].stablecoin).toBe('USDT');
    expect(rows[0].buyRate).toBe(1382);
  });

  it('normalizes lowercase fiat to uppercase before saving', async () => {
    expect(await source.logData([{ ...record, fiat: 'ngn' }])).toBe(true);
    const rows = await Rate.findAll();
    expect(rows).toHaveLength(1);
    expect(rows[0].fiat).toBe('NGN');
  });

  it('rejects non-positive and non-finite rates without saving rows', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation();
    const okZero = await source.logData([
      { ...record, fiat: 'KES', buyRate: 0, sellRate: 0 },
    ]);
    const okInf = await source.logData([
      { ...record, fiat: 'KES', buyRate: Infinity, sellRate: 129 },
    ]);

    expect(okZero).toBe(false);
    expect(okInf).toBe(false);
    expect(await Rate.findAll()).toHaveLength(0);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('refreshes updatedAt even when the rates are unchanged', async () => {
    await source.logData([record]);
    const before = (await Rate.findOne())!.updatedAt.getTime();

    await new Promise((resolve) => setTimeout(resolve, 20));
    await source.logData([record]);

    const after = (await Rate.findOne())!.updatedAt.getTime();
    expect(after).toBeGreaterThan(before);
  });

  it('returns false and logs when a record cannot be saved', async () => {
    const error = jest.spyOn(logger, 'error').mockImplementation();
    jest.spyOn(Rate, 'findOne').mockRejectedValueOnce(new Error('db down'));

    expect(await source.logData([record])).toBe(false);
    expect(error).toHaveBeenCalled();

    jest.restoreAllMocks();
  });

  it('isolates RequestQueue per source subclass so distinct sources run concurrently', async () => {
    const first = new TestSource();
    const second = new OtherTestSource();
    const events: string[] = [];

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = first.runQueued(async () => {
      events.push('first:start');
      await firstGate;
      events.push('first:end');
    });

    const p2 = second.runQueued(async () => {
      events.push('second:done');
    });

    await p2;
    expect(events).toEqual(['first:start', 'second:done']);

    releaseFirst();
    await p1;
    expect(events).toEqual(['first:start', 'second:done', 'first:end']);
  });
});
