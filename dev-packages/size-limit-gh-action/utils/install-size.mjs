import path from 'node:path';
import bytes from 'bytes-iec';
import { markdownTable } from 'markdown-table';
import { formatPercentageChange } from './results.mjs';

export const INSTALL_SIZES_FILE_PATH = path.resolve(import.meta.dirname, '../install-sizes.json');

const WARNING_THRESHOLD_BYTES = 1024 * 1024;
const MAX_LISTED_PACKAGES = 5;

const DESCRIPTION =
  'Sum of all file sizes after `npm install --ignore-scripts` into an empty project on linux-x64 (glibc). ' +
  'Packages of this repository come from the PR build, all others from npm, so their releases also change these ' +
  'numbers. This report never fails the check.';

/**
 * Both `base` and `current` are optional, because a failed measurement must not affect the bundle size check.
 */
export function formatInstallSizeReport(base, current) {
  const heading = '### Install size';
  if (!current) {
    return [heading, 'The install size could not be measured. See the "Measure install size" step of this job.'];
  }

  return [
    heading,
    ...(base ? getWarnings(base, current) : ['No baseline install sizes found, so there is no comparison.']),
    markdownTable([
      ['Package', 'Size', '% Change', 'Change', 'Files'],
      ...Object.values(current).map(({ name, size, files }) => [
        name,
        formatMebibytes(size),
        ...formatComparison(base?.[name], { size, files }),
      ]),
    ]),
    DESCRIPTION,
  ];
}

function formatComparison(base, { size, files }) {
  if (!base) {
    return ['', '', `${files}`];
  }

  const difference = size - base.size;
  const icon = difference > WARNING_THRESHOLD_BYTES ? ' ⚠️' : '';
  return [
    formatPercentageChange(base.size, size),
    difference === 0 ? '-' : `${formatDifference(difference)}${icon}`,
    files === base.files ? `${files}` : `${files} (${formatSign(files - base.files)}${files - base.files})`,
  ];
}

function getWarnings(base, current) {
  return Object.values(current)
    .filter(({ name, size }) => base[name] && size - base[name].size > WARNING_THRESHOLD_BYTES)
    .map(({ name, size, packages }) => {
      const increase = formatMebibytes(size - base[name].size);
      return `⚠️ A full install of \`${name}\` grows by ${increase}: ${listLargestIncreases(base[name].packages, packages)}`;
    });
}

function listLargestIncreases(base, current) {
  return Object.entries(current)
    .map(([name, size]) => ({ name, increase: size - (base[name] ?? 0) }))
    .filter(({ increase }) => increase > 0)
    .sort((a, b) => b.increase - a.increase)
    .slice(0, MAX_LISTED_PACKAGES)
    .map(({ name, increase }) => `\`${name}\` ${formatDifference(increase)}`)
    .join(', ');
}

function formatDifference(value) {
  return `${formatSign(value)}${formatMebibytes(value)}`;
}

function formatSign(value) {
  return value > 0 ? '+' : '';
}

function formatMebibytes(value) {
  return bytes.format(value, { mode: 'binary', unitSeparator: ' ' });
}
