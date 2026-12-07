const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');
const { join } = require('path');

module.exports = {
  entry: {},
  target: 'node',
  output: {
    path: join(__dirname, '../dist/workflow-support-lambda'),
    filename: 'index.cjs',
    chunkFilename: '[name].cjs',
    library: { type: 'commonjs2' },
    clean: true,
  },
  plugins: [
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/app/workflow-support/workflow-support.handler.ts',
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
