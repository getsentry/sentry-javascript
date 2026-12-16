import { describe, expect, it } from 'vitest';
import { formatInstallSizeReport } from '../dev-packages/size-limit-gh-action/utils/install-size.mjs';

const MIB = 1024 * 1024;

function createSizes(packages) {
  const size = Object.values(packages).reduce((sum, packageSize) => sum + packageSize, 0);
  return { '@sentry/node': { name: '@sentry/node', size, files: 10, packages } };
}

function getCells(report) {
  const row = report
    .join('\n')
    .split('\n')
    .find(line => line.startsWith('| @sentry/node'));
  return row
    .split('|')
    .slice(2, -1)
    .map(cell => cell.trim());
}

describe('formatInstallSizeReport', () => {
  const base = createSizes({ '@sentry/core': 4 * MIB, glob: 2 * MIB });

  it('warns above 1 MiB of increase and names only the packages that grew', () => {
    const report = formatInstallSizeReport(base, createSizes({ '@sentry/core': 7 * MIB, glob: 1 * MIB }));

    expect(report[1]).toBe('⚠️ Grew the most: `@sentry/core` (+3 MiB)');
    expect(getCells(report)).toEqual(['8 MiB', '+33.34%', '+2 MiB ⚠️', '10']);
  });

  it('names a package once when several installs contain it', () => {
    const grown = createSizes({ '@sentry/core': 7 * MIB, glob: 2 * MIB })['@sentry/node'];
    const aws = { ...grown, name: '@sentry/aws-serverless' };
    const report = formatInstallSizeReport(
      { ...base, '@sentry/aws-serverless': base['@sentry/node'] },
      { '@sentry/node': grown, '@sentry/aws-serverless': aws },
    );

    expect(report[1]).toBe('⚠️ Grew the most: `@sentry/core` (+3 MiB)');
  });

  it('does not warn at 1 MiB of increase', () => {
    const report = formatInstallSizeReport(base, createSizes({ '@sentry/core': 5 * MIB, glob: 2 * MIB }));

    expect(report.join('\n')).not.toContain('⚠️');
  });

  it('shows a dash when the size did not change', () => {
    expect(getCells(formatInstallSizeReport(base, base))).toEqual(['6 MiB', '-', '-', '10']);
  });

  it('tells a missing baseline apart from a newly measured package', () => {
    const withoutBaseline = formatInstallSizeReport(undefined, base);

    expect(withoutBaseline[1]).toContain('the base run has no install size');
    expect(getCells(withoutBaseline)).toEqual(['6 MiB', '-', '-', '10']);
    expect(getCells(formatInstallSizeReport({}, base))).toEqual(['6 MiB', 'added', 'added', '10']);
  });

  it('reports a failed measurement', () => {
    expect(formatInstallSizeReport(base, undefined).join('\n')).toContain('Measurement failed');
  });
});
