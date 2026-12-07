const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');
const { join } = require('path');

module.exports = {
  entry: {},
  target: 'node',
  output: {
    path: join(__dirname, '../dist/provider-lambda'),
    filename: 'index.cjs',
    chunkFilename: '[name].cjs',
    library: { type: 'commonjs2' },
    clean: true,
  },
  plugins: [
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/app/provider/automotive-provider.handler.ts',
      tsConfig: './tsconfig.app.json',
      outputFileName: 'index.cjs',
      externalDependencies: 'none',
      generatePackageJson: false,
      optimization: false,
      outputHashing: 'none',
      sourceMap: false,
    }),
  ],
};
