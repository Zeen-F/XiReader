/** Desktop preview packaging. Reading data lives outside the application bundle. */
module.exports = {
  appId: 'com.paperdesk.desktop',
  productName: 'Paperdesk',
  directories: { output: 'release', buildResources: '.local/desktop-assets' },
  asar: false,
  // @napi-rs/canvas uses Node-API, so its platform binary needs no Electron rebuild.
  npmRebuild: false,
  electronDist: 'node_modules/electron/dist',
  publish: null,
  afterPack: async context => {
    const path = require('node:path');
    const { verifyDesktopPackage } = await import('./scripts/verify-desktop-package.mjs');
    const resources = context.electronPlatformName === 'darwin'
      ? path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
      : path.join(context.appOutDir, 'resources');
    verifyDesktopPackage(path.join(resources, 'app'));
  },
  files: [
    'package.json',
    'LICENSE',
    'desktop/**/*',
    'server/**/*',
    'shared/**/*',
    'dist/**/*',
    'plugins/paperdesk/**/*',
    'public/examples/reading-demo.pdf',
    '!tests{,/**/*}',
    '!**/{test,tests,__tests__}/**/*',
    '!data{,/**/*}',
    '!.local{,/**/*}',
    '!release{,/**/*}',
    '!**/{.env,.env.*}',
    '!**/*.{sqlite,sqlite-*,db,db-*,log}',
    '!**/*.map',
    '!**/*.d.ts',
    '!**/*.d.mts',
    '!node_modules/pdfjs-dist/types/**/*',
    '!node_modules/pdfjs-dist/web/**/*',
    '!node_modules/pdfjs-dist/build/**/*',
  ],
  artifactName: 'Paperdesk-${version}-mac-${arch}.${ext}',
  mac: {
    executableName: 'XiReader',
    target: [{ target: 'dmg', arch: ['arm64'] }, { target: 'zip', arch: ['arm64'] }],
    category: 'public.app-category.productivity',
    icon: '.local/desktop-assets/icon.icns',
    identity: null,
    hardenedRuntime: false,
    notarize: false,
    // Keep the existing plug-in executable path and Electron's default helper lookup name.
    extendInfo: { CFBundleDisplayName: 'XiReader', CFBundleExecutable: 'Paperdesk' },
  },
  win: {
    target: [{ target: 'portable', arch: ['x64'] }],
    artifactName: 'Paperdesk-${version}-win-${arch}.${ext}',
    icon: '.local/desktop-assets/icon.ico',
    signExecutable: false,
  },
  portable: {
    requestExecutionLevel: 'user',
  },
  dmg: {
    sign: false,
    title: 'XiReader ${version}',
    window: { width: 540, height: 360 },
    contents: [
      { x: 150, y: 170, type: 'file' },
      { x: 390, y: 170, type: 'link', path: '/Applications' },
    ],
  },
};
