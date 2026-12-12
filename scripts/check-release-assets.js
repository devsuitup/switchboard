'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { name, version, build } = require('../package.json');

function checkReleaseAssets(dist = 'dist') {
  const expand = (pattern, arch, ext) => pattern.replace(/\$\{(\w+)\}/g,
    (_, key) => ({ productName: build.productName, name, version, arch, ext })[key]);
  const installer = expand(build.nsis.artifactName, '', 'exe');
  const required = [installer, installer + '.blockmap', 'latest.yml'];
  for (const arch of ['x64', 'arm64']) {
    required.push(
      build.productName + '-' + version + (arch === 'x64' ? '' : '-' + arch) + '.AppImage',
      name + '_' + version + '_' + (arch === 'x64' ? 'amd64' : arch) + '.deb',
      expand(build.pacman.artifactName, arch === 'arm64' ? 'aarch64' : arch, 'pacman'),
      arch === 'x64' ? 'latest-linux.yml' : 'latest-linux-arm64.yml',
    );
  }
  const files = fs.readdirSync(dist);
  const present = file => {
    if (!files.includes(file)) return false;
    const stat = fs.statSync(path.join(dist, file));
    return stat.isFile() && stat.size > 0;
  };
  const missing = required.filter(file => !present(file));
  if (missing.length) throw new Error('Missing required Windows/Linux assets: ' + missing.join(', '));

  const macFiles = files.filter(file => /\.(dmg|zip)(\.blockmap)?$/.test(file) || file === 'latest-mac.yml');
  if (macFiles.length === 0) return { macos: false };
  const expectedMac = build.mac.target.flatMap(({ target, arch }) => arch.flatMap(architecture => {
    const file = expand(build.mac.artifactName, architecture, target);
    return [file, file + '.blockmap'];
  })).concat('latest-mac.yml');
  const missingMac = expectedMac.filter(file => !present(file));
  const unexpectedMac = macFiles.filter(file => !expectedMac.includes(file));
  if (missingMac.length || unexpectedMac.length) {
    throw new Error('Incomplete macOS assets; missing: ' + missingMac.join(', ') + '; unexpected: ' + unexpectedMac.join(', '));
  }
  return { macos: true };
}

module.exports = { checkReleaseAssets };

if (require.main === module) {
  try {
    const { macos } = checkReleaseAssets(process.env.DIST_DIR || 'dist');
    if (!macos) console.log('::warning::macOS is not part of this release.');
    fs.appendFileSync(process.env.GITHUB_OUTPUT, 'macos=' + macos + '\n');
  } catch (error) {
    console.error('::error::' + error.message);
    process.exitCode = 1;
  }
}
