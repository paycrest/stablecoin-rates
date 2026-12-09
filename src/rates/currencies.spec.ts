import { logger } from 'src/common';
import { CurrencyScheduler } from './currencies';
import type { Source } from './sources';

class ScheduledSource {
  fetchData = jest.fn().mockResolvedValue({});
}

class FawazExchangeApi {
  fetchData = jest.fn().mockResolvedValue({});
}

type ScheduledTask = {
  intervalMinutes: number;
  jitterSeconds: number;
  lastRun?: Date;
};

type SchedulerInternals = {
  tasks: ScheduledTask[];
  checkAndExecuteTasks(): Promise<void>;
};

describe('CurrencyScheduler', () => {
  let scheduler: SchedulerInternals;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    (CurrencyScheduler as unknown as { instance?: unknown }).instance =
      undefined;
    scheduler =
      CurrencyScheduler.getInstance() as unknown as SchedulerInternals;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('runs an initial task with 59 seconds of jitter on a later scheduler tick', async () => {
    const source = new ScheduledSource();
    jest.spyOn(Math, 'random').mockReturnValue(0.999999);

    CurrencyScheduler.getInstance().registerTask(
      'KES',
      source as unknown as Source<string>,
      '0 */5 * * * *',
    );

    expect(scheduler.tasks[0].jitterSeconds).toBe(59);

    jest.setSystemTime(new Date('2026-01-01T00:01:00.000Z'));
    await scheduler.checkAndExecuteTasks();

    expect(source.fetchData).toHaveBeenCalledWith('KES');
  });

  it('runs a 120-second-jitter task and preserves its subsequent interval', async () => {
    const source = new FawazExchangeApi();
    jest
      .spyOn(Math, 'random')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0.999999);

    CurrencyScheduler.getInstance().registerTask(
      'BRL',
      source as unknown as Source<string>,
    );

    expect(scheduler.tasks[0]).toMatchObject({
      intervalMinutes: 4,
      jitterSeconds: 120,
    });

    jest.setSystemTime(new Date('2026-01-01T00:02:00.000Z'));
    await scheduler.checkAndExecuteTasks();

    expect(source.fetchData).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date('2026-01-01T00:07:59.999Z'));
    await scheduler.checkAndExecuteTasks();
    expect(source.fetchData).toHaveBeenCalledTimes(1);

    jest.setSystemTime(new Date('2026-01-01T00:08:00.000Z'));
    await scheduler.checkAndExecuteTasks();
    expect(source.fetchData).toHaveBeenCalledTimes(2);
  });

  describe('fetch outcome logging', () => {
    const runOnce = async (response: unknown) => {
      const source = {
        fetchData: jest.fn().mockResolvedValue(response),
      };
      CurrencyScheduler.getInstance().registerTask(
        'NGN',
        source as unknown as Source<string>,
        '0 */5 * * * *',
      );
      jest.setSystemTime(new Date('2026-01-01T00:02:00.000Z'));
      await scheduler.checkAndExecuteTasks();
    };

    it('logs an error, not success, when fetchData reports failure', async () => {
      const error = jest.spyOn(logger, 'error').mockImplementation();
      const debug = jest.spyOn(logger, 'debug').mockImplementation();
      jest.spyOn(logger, 'log').mockImplementation();

      await runOnce({
        success: false,
        message: 'No data fetched for NGN: USDT/NGN=failed (blocked)',
      });

      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('Failed to fetch NGN from Object'),
      );
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('USDT/NGN=failed (blocked)'),
      );
      expect(
        debug.mock.calls.some((c) => String(c[0]).includes('Completed fetch')),
      ).toBe(false);
    });

    it('logs completion with the source message when fetchData succeeds', async () => {
      const error = jest.spyOn(logger, 'error').mockImplementation();
      const debug = jest.spyOn(logger, 'debug').mockImplementation();
      jest.spyOn(logger, 'log').mockImplementation();

      await runOnce({ success: true, message: 'fetched 2 rates' });

      expect(error).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledWith(
        'Completed fetch of NGN from Object: fetched 2 rates',
      );
    });
  });

  it('converts 5-part hour cron expressions to minutes', () => {
    const source = new ScheduledSource();
    CurrencyScheduler.getInstance().registerTask(
      'KES',
      source as unknown as Source<string>,
      '15 */5 * * *',
    );
    expect(scheduler.tasks[0].intervalMinutes).toBe(300);
  });

  it('executes distinct source groups concurrently so a slow source does not block fast sources', async () => {
    let releaseSlow!: () => void;
    const slowPromise = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });

    class SlowSource {
      fetchData = jest.fn().mockImplementation(async () => {
        await slowPromise;
        return { success: true };
      });
    }
    class FastSource {
      fetchData = jest.fn().mockResolvedValue({ success: true });
    }

    const slow = new SlowSource();
    const fast = new FastSource();

    jest.spyOn(Math, 'random').mockReturnValue(0);
    CurrencyScheduler.getInstance().registerTask(
      'NGN',
      slow as unknown as Source<string>,
      '0 */5 * * * *',
    );
    CurrencyScheduler.getInstance().registerTask(
      'NGN',
      fast as unknown as Source<string>,
      '0 */5 * * * *',
    );

    const runPromise = scheduler.checkAndExecuteTasks();
    await jest.advanceTimersByTimeAsync(500);

    expect(slow.fetchData).toHaveBeenCalledTimes(1);
    expect(fast.fetchData).toHaveBeenCalledTimes(1);

    releaseSlow();
    await runPromise;
  });

  it('stamps task.lastRun with the tick start time so slow fetches do not drift the schedule', async () => {
    jest.spyOn(logger, 'error').mockImplementation();
    jest.spyOn(logger, 'log').mockImplementation();
    jest.spyOn(Math, 'random').mockReturnValue(0);

    const slowSuccess = new ScheduledSource();
    slowSuccess.fetchData.mockImplementation(async () => {
      jest.advanceTimersByTime(20_000);
      return { success: true };
    });

    class FailingSource {
      fetchData = jest.fn().mockImplementation(async () => {
        jest.advanceTimersByTime(20_000);
        throw new Error('boom');
      });
    }
    const slowFailure = new FailingSource();

    CurrencyScheduler.getInstance().registerTask(
      'KES',
      slowSuccess as unknown as Source<string>,
      '0 */5 * * * *',
    );
    CurrencyScheduler.getInstance().registerTask(
      'NGN',
      slowFailure as unknown as Source<string>,
      '0 */5 * * * *',
    );

    const tickStart = new Date('2026-01-01T00:05:00.000Z');
    jest.setSystemTime(tickStart);

    const runPromise = scheduler.checkAndExecuteTasks();
    await jest.advanceTimersByTimeAsync(1000);
    await runPromise;

    expect(scheduler.tasks[0].lastRun).toEqual(tickStart);
    expect(scheduler.tasks[1].lastRun).toEqual(tickStart);

    // Next cycle should fire exactly 5 minutes after tickStart, not 5m20s
    jest.setSystemTime(new Date('2026-01-01T00:10:00.000Z'));
    const nextRun = scheduler.checkAndExecuteTasks();
    await jest.advanceTimersByTimeAsync(1000);
    await nextRun;
    expect(slowSuccess.fetchData).toHaveBeenCalledTimes(2);
  });
});
