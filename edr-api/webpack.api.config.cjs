const { NxAppWebpackPlugin } = require('@nx/webpack/app-plugin');
const { join } = require('path');
const { IgnorePlugin } = require('webpack');

// Nest loads these optional packages only when microservices/websockets are used.
const optionalNestPackages = /^@nestjs\/(microservices|websockets)(\/.*)?$/;

module.exports = {
  entry: {},
  target: 'node',
  output: {
    path: join(__dirname, '../dist/api-lambda'),
    filename: 'index.js',
    chunkFilename: '[name].cjs',
    library: { type: 'commonjs2' },
    clean: true,
  },
  plugins: [
    new IgnorePlugin({ resourceRegExp: optionalNestPackages }),
    new NxAppWebpackPlugin({
      target: 'node',
      compiler: 'tsc',
      main: './src/lambda.ts',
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
