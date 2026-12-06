import { Rate } from 'src/database/models';
import { logger } from 'src/common';
import { isRateInBounds, warnOutOfBounds } from '../rate-bounds';
import { isSourceDisabled } from '../source-policy';
import type { Stablecoin } from '../dto/get-rates.dto';
import type { ServiceResponse } from '../../common/interfaces';

// Request queue to prevent rate limiting, isolated per source
class RequestQueue {
  private static instances = new Map<string, RequestQueue>();
  private queue: Array<() => Promise<any>> = [];
  private processing = false;
  private lastRequestTime = 0;
  private minDelayBetweenRequests = 2000; // 2 seconds between requests

  static getInstance(key = 'default'): RequestQueue {
    let instance = RequestQueue.instances.get(key);
    if (!instance) {
      instance = new RequestQueue();
      RequestQueue.instances.set(key, instance);
    }
    return instance;
  }

  async addRequest<T>(requestFn: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      this.queue.push(async () => {
        try {
          const result = await requestFn();
          resolve(result);
        } catch (error) {
          reject(error);
        }
      });
      this.processQueue();
    });
  }

  private async processQueue() {
    if (this.processing || this.queue.length === 0) {
      return;
    }

    this.processing = true;

    while (this.queue.length > 0) {
      const now = Date.now();
      const timeSinceLastRequest = now - this.lastRequestTime;

      // Wait if we need to delay
      if (timeSinceLastRequest < this.minDelayBetweenRequests) {
        const delayNeeded = this.minDelayBetweenRequests - timeSinceLastRequest;
        await new Promise((resolve) => setTimeout(resolve, delayNeeded));
      }

      const request = this.queue.shift();
      if (request) {
        try {
          await request();
        } catch (error) {
          console.error('Request queue error:', error);
        }
        this.lastRequestTime = Date.now();
      }
    }

    this.processing = false;
  }
}

/**
 * Abstract base class representing a data source for fetching and logging market rates.
 *
 * @template S - A string literal type representing the unique source name.
 */
export abstract class Source<S extends string> {
  /**
   * Unique name of the source.
   */
  static sourceName: string;

  /**
   * List of supported stablecoins for the source.
   */
  static stablecoins: Stablecoin[];

  abstract fetchData(fiat: string): Promise<ServiceResponse>;

  protected async queuedRequest<R>(requestFn: () => Promise<R>): Promise<R> {
    const queue = RequestQueue.getInstance(this.constructor.name);
    return queue.addRequest(requestFn);
  }

  /**
   * Logs the provided market rate data to the database.
   *
   * The method iterates over the array of data objects, normalizes currency codes to uppercase,
   * and then attempts to find an existing record in the database for the given fiat, stablecoin, and source.
   * If an existing record is found, it is updated; otherwise, a new record is created.
   *
   * @param data - An array of objects containing market rate information including fiat currency,
   * stablecoin, buy rate, sell rate, and source.
   * @returns A promise that resolves to true if logging was successful, otherwise false.
   */
  async logData(
    data: {
      fiat: string;
      stablecoin: string;
      buyRate: number;
      sellRate: number;
      source: S;
    }[],
  ): Promise<boolean> {
    let allSaved = true;

    for (const record of data) {
      const normalized = {
        ...record,
        fiat: record.fiat.toUpperCase(),
        stablecoin: record.stablecoin.toUpperCase(),
      };
      const { fiat, stablecoin, source, buyRate, sellRate } = normalized;

      if (isSourceDisabled(fiat, source)) {
        logger.warn(`save: ${source} is disabled for ${fiat}; not saving`);
        continue;
      }

      if (!isRateInBounds(fiat, buyRate, sellRate)) {
        warnOutOfBounds('save', fiat, stablecoin, source, buyRate, sellRate);
        allSaved = false;
        continue;
      }

      try {
        const rateRecord = await Rate.findOne({
          where: { fiat, stablecoin, source },
        });
        if (!rateRecord) {
          await Rate.create(normalized);
        } else {
          rateRecord.set(normalized);
          // Sequelize skips the UPDATE (and so leaves updatedAt alone) when the
          // values are unchanged. updatedAt is what the API uses to judge
          // freshness, so a successful fetch must always refresh it.
          rateRecord.changed('updatedAt', true);
          await rateRecord.save();
        }
      } catch (error) {
        allSaved = false;
        logger.error(
          `Failed to save ${stablecoin}/${fiat} rate from ${source}:`,
          error,
        );
      }
    }

    return allSaved;
  }
}
