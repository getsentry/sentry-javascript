import path from 'node:path';
import bytes from 'bytes-iec';
import { markdownTable } from 'markdown-table';
import { formatPercentageChange } from './results.mjs';

export const INSTALL_SIZES_FILE_PATH = path.resolve(import.meta.dirname, '../install-sizes.json');

const WARNING_THRESHOLD_BYTES = 1024 * 1024;
const MAX_LISTED_PACKAGES = 3;

const DESCRIPTION =
  'Total file size after `npm install` on Linux x64, with all dependencies. ' +
  'Third-party releases can change it too. This never fails the CI check.';

/**
 * `base` and `current` are undefined when their measurement failed.
 */
export function formatInstallSizeReport(base, current) {
  const heading = '### Install size';
  if (!current) {
    return [heading, 'Measurement failed. See the log of the Size Check job.'];
  }

  return [
    heading,
    ...(base ? getWarnings(base, current) : ['Nothing to compare with yet.']),
    markdownTable([
      ['Package', 'Size', '% Change', 'Change', 'Files'],
      ...Object.values(current).map(({ name, size, files }) => [
        name,
        formatBinaryBytes(size),
        ...(base ? formatComparison(base[name], { size, files }) : ['-', '-', `${files}`]),
      ]),
    ]),
    DESCRIPTION,
  ];
}

function formatComparison(base, { size, files }) {
  if (!base) {
    return ['added', 'added', `${files}`];
  }

  const difference = size - base.size;
  const icon = isLargeIncrease(difference) ? ' ⚠️' : '';
  return [
    formatPercentageChange(base.size, size),
    difference === 0 ? '-' : `${formatDifference(difference)}${icon}`,
    files === base.files ? `${files}` : `${files} (${formatSign(files - base.files)}${files - base.files})`,
  ];
}

function getWarnings(base, current) {
  const increases = Object.values(current)
    .filter(({ name, size }) => base[name] && isLargeIncrease(size - base[name].size))
    .flatMap(({ name, packages }) => getPackageIncreases(base[name].packages, packages));
  if (increases.length === 0) {
    return [];
  }

  // The installs share most packages, so the same package can be in the list more than once
  const largest = Object.entries(Object.fromEntries(increases))
    .sort(([, a], [, b]) => b - a)
    .slice(0, MAX_LISTED_PACKAGES)
    .map(([name, increase]) => `\`${name}\` (${formatDifference(increase)})`);
  return [`⚠️ Grew the most: ${largest.join(', ')}`];
}

function isLargeIncrease(difference) {
  return difference > WARNING_THRESHOLD_BYTES;
}

function getPackageIncreases(base, current) {
  return Object.entries(current)
    .map(([name, size]) => [name, size - (base[name] ?? 0)])
    .filter(([, increase]) => increase > 0);
}

function formatDifference(value) {
  return `${formatSign(value)}${formatBinaryBytes(value)}`;
}

function formatSign(value) {
  return value > 0 ? '+' : '';
}

function formatBinaryBytes(value) {
  return bytes.format(value, { mode: 'binary', unitSeparator: ' ' });
}
