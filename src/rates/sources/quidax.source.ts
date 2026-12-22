import { HttpStatus } from '@nestjs/common';
import axios from 'axios';
import type { Stablecoin } from '../dto/get-rates.dto';
import { Source } from './source';
import { logger } from 'src/common';
import { describeHttpResponse } from './http-diagnostics';
import type { ServiceResponse } from '../../common/interfaces';

type QuidaxTicker = { buy?: unknown; sell?: unknown };

/**
 * Quidax ticker endpoints, tried in order. app.quidax.io is kept only as a
 * fallback: since 2026-12-18 its usdtngn book has been one-sided (sell "0.0"),
 * while openapi.quidax.io serves a live two-sided book for the same market.
 */
const QUIDAX_HOSTS = [
  {
    name: 'openapi.quidax.io',
    url: (market: string) =>
      `https://openapi.quidax.io/exchange-open-api/api/v1/markets/tickers/${market}`,
  },
  {
    name: 'app.quidax.io',
    url: (market: string) =>
      `https://app.quidax.io/api/v1/markets/tickers/${market}`,
  },
];

/**
 * Represents the Quidax data source.
 * Extends the generic Source class with the unique source name 'quidax'.
 */
export class Quidax extends Source<'quidax'> {
  /**
   * Unique name of the source.
   */
  static sourceName = 'quidax' as const;

  /**
   * Supported stablecoins for Quidax.
   */
  static stablecoins: Stablecoin[] = ['USDT'];

  /**
   * Parses a ticker price strictly: a finite number, or a string holding only a
   * decimal number. Anything else (missing, empty, boolean, "12abc") is NaN.
   */
  private static parsePrice(value: unknown): number {
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(value)) {
      return Number(value);
    }
    return NaN;
  }

  /**
   * Finds the ticker in either Quidax response shape: openapi.quidax.io nests it
   * under `data.<market>.ticker`, app.quidax.io under `data.ticker`.
   */
  static extractTicker(data: any, market: string): QuidaxTicker | null {
    const ticker = data?.[market]?.ticker ?? data?.ticker;
    return ticker && typeof ticker === 'object' ? ticker : null;
  }

  /**
   * Converts a Quidax ticker into this service's buy/sell convention.
   *
   * Quidax's ticker follows exchange order-book naming: `buy` is the best bid
   * (what a buyer offers, i.e. what a user receives when selling the
   * stablecoin) and `sell` is the best ask (what a seller wants, i.e. what a
   * user pays when buying the stablecoin). This service, like Monierate and
   * Binance P2P, names rates from the user's side: `buyRate` is the fiat price
   * paid to buy the stablecoin (higher) and `sellRate` is the fiat received when
   * selling it (lower). The two columns are therefore swapped here.
   *
   * Prices may be strings (app.quidax.io) or numbers (openapi.quidax.io).
   *
   * @returns The rates, or null if they are invalid or the book is crossed.
   */
  static toRates(
    ticker: QuidaxTicker,
  ): { buyRate: number; sellRate: number } | null {
    const bid = Quidax.parsePrice(ticker?.buy);
    const ask = Quidax.parsePrice(ticker?.sell);

    if (
      !Number.isFinite(bid) ||
      !Number.isFinite(ask) ||
      !(bid > 0) ||
      !(ask > 0) ||
      ask < bid
    ) {
      return null;
    }

    return { buyRate: ask, sellRate: bid };
  }

  /**
   * Fetches one host and returns valid rates, or null (with a warning) if the
   * host errors, answers unexpectedly, or has no usable two-sided ticker.
   */
  private async fetchFromHost(
    host: (typeof QUIDAX_HOSTS)[number],
    market: string,
    pair: string,
  ): Promise<{ buyRate: number; sellRate: number } | null> {
    try {
      const response = await axios.get(host.url(market), {
        timeout: 10000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; StablecoinRates/1.0)',
        },
        validateStatus: () => true,
      });

      const ticker =
        response.status === HttpStatus.OK && response.data?.status === 'success'
          ? Quidax.extractTicker(response.data?.data, market)
          : null;

      if (!ticker) {
        logger.warn(
          `Unexpected Quidax response for ${pair} from ${host.name}: ${JSON.stringify(
            describeHttpResponse(response),
          )}`,
        );
        return null;
      }

      const rates = Quidax.toRates(ticker);

      if (!rates) {
        logger.warn(
          `Invalid rates for ${pair} on Quidax (${host.name}): buy=${ticker.buy} sell=${ticker.sell}`,
        );
        return null;
      }

      return rates;
    } catch (error) {
      logger.error(
        `Error fetching ${pair} from Quidax (${host.name}):`,
        error.message,
      );
      return null;
    }
  }

  /**
   * Fetches data from the Quidax API for the specified fiat currency.
   *
   * @param fiat - The fiat currency to fetch data for.
   * @returns A promise that resolves to a ServiceResponse indicating success or failure.
   */
  async fetchData(fiat: string): Promise<ServiceResponse> {
    try {
      // Use the request queue to prevent rate limiting
      const result = await this.queuedRequest(async () => {
        const promises = Quidax.stablecoins.map(async (stablecoin) => {
          const market = `${stablecoin.toLowerCase()}${fiat.toLowerCase()}`;
          const pair = `${stablecoin}/${fiat}`;

          for (const host of QUIDAX_HOSTS) {
            const rates = await this.fetchFromHost(host, market, pair);
            if (rates) {
              return {
                fiat,
                stablecoin,
                ...rates,
                source: Quidax.sourceName,
              };
            }
          }
          return null;
        });

        return Promise.all(promises);
      });

      const validResults = result.filter(Boolean);

      if (validResults.length === 0) {
        return {
          success: false,
          message: `No data fetched for ${fiat} from Quidax`,
          statusCode: HttpStatus.NO_CONTENT,
        };
      }

      // Save to database
      const saved = await this.logData(validResults);
      if (!saved) {
        return {
          success: false,
          message: `Fetched rates for ${fiat} from Quidax but failed to save them`,
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        };
      }

      return {
        success: true,
        message: `Successfully fetched ${validResults.length} rates for ${fiat} from Quidax`,
        statusCode: HttpStatus.OK,
        data: validResults,
      };
    } catch (error) {
      logger.error(`Quidax fetchData error for ${fiat}:`, error);
      return {
        success: false,
        message: `Failed to fetch data for ${fiat} from Quidax: ${error.message}`,
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      };
    }
  }
}
