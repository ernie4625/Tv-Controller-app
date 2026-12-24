const { getDefaultConfig } = require('expo/metro-config');
const { join } = require('path');

const config = getDefaultConfig(__dirname);

// `npm run build:demo` only: the same remote, without a TV, on a page of its own.
if (process.env.COUCHPILOT_DEMO) {
  config.resolver.resolveRequest = (context, name, platform) => {
    if (/expo-router\/entry(\.js)?$/.test(name)) return file('entry.tsx');
    if (name === '@/store') return file('store.ts');
    return context.resolveRequest(context, name, platform);
  };
}
const file = (name) => ({ type: 'sourceFile', filePath: join(__dirname, 'demo', name) });

module.exports = config;
