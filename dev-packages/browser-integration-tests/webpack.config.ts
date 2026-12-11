import type { Configuration } from 'webpack';
import path from 'path';

const config = function (userConfig: Record<string, unknown>): Configuration {
  return {
    ...userConfig,
    target: 'web',
    mode: 'none',
    ...(process.env.PW_BUNDLE === 'esm'
      ? {
          // Reuse compiled SDK modules across test pages; each test still builds into its own directory.
          // Each worker has its own cache to avoid concurrent writes.
          cache: {
            type: 'filesystem' as const,
            cacheDirectory: path.join(__dirname, 'tmp', 'webpack-cache'),
            name: `esm-${process.pid}`,
          },
        }
      : {}),
    resolve: {
      conditionNames: ['webpack', 'import', 'require', 'browser', 'default'],
    },
    module: {
      rules: [
        {
          test: /\.(js|ts)$/,
          exclude: /node_modules/,
          loader: 'babel-loader',
          options: { presets: [['@babel/preset-typescript', { allowNamespaces: true }]] },
        },
      ],
    },
    stats: 'errors-only',
  };
};

export default config;
