const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');
const { join } = require('path');

module.exports = {
  entry: {},
  target: 'node',
  output: {
    path: join(__dirname, '../dist/request-validation-lambda'),
    filename: 'index.js',
    chunkFilename: '[name].cjs',
    library: { type: 'commonjs2' },
    clean: true,
  },
  plugins: [
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/app/requests/request-validation.handler.ts',
      tsConfig: './tsconfig.app.json',
      outputFileName: 'index.js',
      externalDependencies: 'none',
      generatePackageJson: false,
      optimization: false,
      outputHashing: 'none',
      sourceMap: false,
    }),
  ],
};
