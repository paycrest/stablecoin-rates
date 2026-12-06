import { ConsoleLogger } from '@nestjs/common';
export * as config from './config';

export const logger = new ConsoleLogger();

export const calculateMedian = (numbers: number[]): number => {
  const adPrices = numbers
    .filter((n) => typeof n === 'number' && Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  const len = adPrices.length;
  if (len === 0) {
    return NaN;
  }
  const mid = Math.floor(len / 2);
  if (len % 2 === 0) {
    return (adPrices[mid - 1] + adPrices[mid]) / 2;
  }
  return adPrices[mid];
};
