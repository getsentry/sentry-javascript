import path from 'node:path';
import bytes from 'bytes-iec';
import { markdownTable } from 'markdown-table';
import { formatPercentageChange } from './results.mjs';

export const INSTALL_SIZES_FILE_PATH = path.resolve(import.meta.dirname, '../install-sizes.json');

const WARNING_THRESHOLD_BYTES = 1024 * 1024;
const MAX_LISTED_PACKAGES = 5;

const DESCRIPTION =
  'This is the total file size of a package and all its dependencies after `npm install`. A Docker image or an AWS ' +
  'Lambda function grows by about this size if you do not bundle your code. We measure for Linux x64 (glibc), without ' +
  'install scripts. New releases of third-party packages can also change these numbers. A larger install size does not ' +
  'fail this check.';

/**
 * Both `base` and `current` are optional, because a failed measurement must not affect the bundle size check.
 */
export function formatInstallSizeReport(base, current) {
  const heading = '### Install size';
  if (!current) {
    return [heading, 'We could not measure the install size. The log of the Size Check job shows the error.'];
  }

  return [
    heading,
    ...(base
      ? getWarnings(base, current)
      : ['There are no install sizes to compare with, so this table shows only the current values.']),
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
  return Object.values(current)
    .filter(({ name, size }) => base[name] && isLargeIncrease(size - base[name].size))
    .map(({ name, size, packages }) => {
      const increase = formatBinaryBytes(size - base[name].size);
      const largestIncreases = listLargestIncreases(base[name].packages, packages);
      return `⚠️ The install size of \`${name}\` is ${increase} larger than the baseline. Largest increases: ${largestIncreases}.`;
    });
}

function isLargeIncrease(difference) {
  return difference > WARNING_THRESHOLD_BYTES;
}

function listLargestIncreases(base, current) {
  return Object.entries(current)
    .map(([name, size]) => ({ name, increase: size - (base[name] ?? 0) }))
    .filter(({ increase }) => increase > 0)
    .sort((a, b) => b.increase - a.increase)
    .slice(0, MAX_LISTED_PACKAGES)
    .map(({ name, increase }) => `\`${name}\` (${formatDifference(increase)})`)
    .join(', ');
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
