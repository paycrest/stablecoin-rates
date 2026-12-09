import { HttpStatus } from '@nestjs/common';
import axios from 'axios';
import type { Stablecoin } from '../dto/get-rates.dto';
import { Source } from './source';
import { logger } from 'src/common';
import type { ServiceResponse } from '../../common/interfaces';

interface FawazFeedEntry {
  date: string;
  rates: Record<string, unknown>;
  fetchedAt: number;
}

const FAWAZ_CACHE_TTL_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const feedCache = new Map<string, FawazFeedEntry>();
const feedInFlight = new Map<string, Promise<FawazFeedEntry | null>>();

/**
 * The Fawaz feed is published once a day, so a feed dated more than this many
 * UTC days ago means the upstream has stopped updating. `updatedAt` is
 * refreshed on every save, so without this check a stale rate would look current.
 */
export const FAWAZ_MAX_FEED_AGE_DAYS = 2;

/**
 * Returns how many whole UTC days old a Fawaz feed date (YYYY-MM-DD) is,
 * or null if the date is malformed.
 */
export function getFawazFeedAgeDays(
  date: string,
  now: number = Date.now(),
): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return null;
  }
  const feedDay = Date.parse(`${date}T00:00:00.000Z`);
  if (Number.isNaN(feedDay)) {
    return null;
  }
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  return Math.round((today - feedDay) / DAY_MS);
}

export function resetFawazCache() {
  feedCache.clear();
  feedInFlight.clear();
}

/**
 * Represents the Fawaz Exchange Api data source.
 * Extends the generic Source class with the unique source name 'fawaz-exchange-api'.
 */
export class FawazExchangeApi extends Source<'fawaz-exchange-api'> {
  /**
   * Unique name of the source.
   */
  static sourceName = 'fawaz-exchange-api' as const;

  /**
   * Supported stablecoins for Fawaz Exchange Api.
   */
  static stablecoins: Stablecoin[] = ['USDT', 'USDC'];

  /**
   * Returns the Fawaz Ahmed currency API endpoint URL for a stablecoin.
   */
  private getEndpoint(stablecoin: Stablecoin): string {
    return `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${stablecoin.toLowerCase()}.json`;
  }

  private async getFeed(
    stablecoin: Stablecoin,
  ): Promise<FawazFeedEntry | null> {
    const key = stablecoin.toLowerCase();
    const cached = feedCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < FAWAZ_CACHE_TTL_MS) {
      return cached;
    }

    const existing = feedInFlight.get(key);
    if (existing) {
      return existing;
    }

    const promise = (async (): Promise<FawazFeedEntry | null> => {
      const endpoint = this.getEndpoint(stablecoin);
      const response = await axios.get(endpoint, { timeout: 10000 });

      if (!response.data || typeof response.data !== 'object') {
        logger.warn(
          `Invalid response structure from Fawaz Ahmed API for ${stablecoin}`,
        );
        return null;
      }

      const { date } = response.data;
      const ratesObj = response.data[key];

      if (!date || !ratesObj || typeof ratesObj !== 'object') {
        logger.warn(
          `Missing date or rates in response from Fawaz Ahmed API for ${stablecoin}`,
        );
        return null;
      }

      const entry: FawazFeedEntry = {
        date: String(date),
        rates: ratesObj as Record<string, unknown>,
        fetchedAt: Date.now(),
      };
      feedCache.set(key, entry);
      return entry;
    })().finally(() => {
      feedInFlight.delete(key);
    });

    feedInFlight.set(key, promise);
    return promise;
  }

  /**
   * Fetches rates from the Fawaz Ahmed currency API for the specified fiat currency.
   * Supports USDT and USDC stablecoins
   *
   * @param fiat - The fiat currency code to fetch the rate for (e.g., 'usd', 'eur').
   * @returns A promise that resolves to a ServiceResponse.
   */
  async fetchData(fiat: string): Promise<ServiceResponse> {
    try {
      const fiatCode = fiat.toLowerCase();
      const fiatCodeUpper = fiat.toUpperCase();
      const results = [];
      for (const stablecoin of FawazExchangeApi.stablecoins) {
        try {
          const feed = await this.getFeed(stablecoin);
          if (!feed) {
            continue;
          }

          const ageDays = getFawazFeedAgeDays(feed.date);
          // Allow one day ahead for timezone skew; anything else is treated as unusable.
          if (
            ageDays === null ||
            ageDays > FAWAZ_MAX_FEED_AGE_DAYS ||
            ageDays < -1
          ) {
            logger.warn(
              `Skipping stale or undated Fawaz Ahmed ${stablecoin} feed (date: ${feed.date}) for ${fiatCode}`,
            );
            continue;
          }

          const rate = feed.rates[fiatCode];
          if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
            logger.warn(
              `No valid rate found for ${stablecoin}/${fiatCode} from Fawaz Ahmed API`,
            );
            continue;
          }
          results.push({
            fiat: fiatCodeUpper,
            stablecoin,
            buyRate: rate,
            sellRate: rate,
            source: FawazExchangeApi.sourceName,
            date: feed.date,
          });
        } catch (error) {
          logger.error(
            `Fawaz Ahmed API error for ${stablecoin}/${fiatCode}:`,
            error,
          );
        }
      }

      if (results.length === 0) {
        return {
          success: false,
          message: `No rates found for ${fiatCode} from Fawaz Ahmed API`,
          statusCode: HttpStatus.NO_CONTENT,
        };
      }

      // Save to database
      const saved = await this.logData(results);
      if (!saved) {
        return {
          success: false,
          message: `Fetched rates for ${fiat} from Fawaz Ahmed API but failed to save them`,
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        };
      }

      return {
        success: true,
        message: `Successfully fetched ${results.length} rates for ${fiatCode} from Fawaz Ahmed API`,
        statusCode: HttpStatus.OK,
        data: results,
      };
    } catch (error) {
      logger.error(`Fawaz Ahmed API fetchData error for ${fiat}:`, error);
      return {
        success: false,
        message: `Failed to fetch data for ${fiat} from Fawaz Ahmed API: ${error.message}`,
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      };
    }
  }
}
