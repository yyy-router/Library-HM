const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

module.exports = function compileClarityNative() {
  const root = process.cwd(), output = path.join(root, '.local/ci/native-clarity');
  fs.mkdirSync(output, { recursive: true });
  const source = path.join(root, 'entry/src/main/cpp'), driver = path.join(root, 'tests/native/pdf_clarity_driver.cpp');
  const executable = path.join(output, process.platform === 'win32' ? 'pdf_clarity_driver.exe' : 'pdf_clarity_driver');
  let result;
  if (process.platform === 'win32') {
    const vswhere = path.join(process.env['ProgramFiles(x86)'] ?? 'C:/Program Files (x86)', 'Microsoft Visual Studio/Installer/vswhere.exe');
    const found = spawnSync(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property', 'installationPath'], { encoding: 'utf8', windowsHide: true });
    const studio = found.stdout?.trim();
    if (!studio) throw new Error('Native comparison requires Visual Studio C++ Build Tools on Windows. See docs/ci.md.');
    const quote = value => '"' + value.replaceAll('%', '%%') + '"';
    const batch = path.join(output, 'build.cmd');
    fs.writeFileSync(batch, '@echo off\r\ncall ' + quote(path.join(studio, 'VC/Auxiliary/Build/vcvars64.bat')) + ' >nul\r\n' +
      'if errorlevel 1 exit /b 1\r\ncl /nologo /std:c++17 /O2 /EHsc /fp:strict /utf-8 ' +
      '/I' + quote(source) + ' /Fo' + quote(output.replaceAll('\\', '/') + '/') + ' /Fe' + quote(executable) + ' ' +
      quote(path.join(source, 'pdf_clarity.cpp')) + ' ' + quote(driver) + '\r\n');
    result = spawnSync('cmd.exe', ['/d', '/c', '.local\\ci\\native-clarity\\build.cmd'], { encoding: 'utf8', windowsHide: true });
  } else {
    result = spawnSync(process.env.CXX ?? 'c++', ['-std=c++17', '-O3', '-fno-fast-math', '-ffp-contract=off',
      '-Wall', '-Wextra', '-I', source, path.join(source, 'pdf_clarity.cpp'), driver, '-o', executable], { encoding: 'utf8' });
  }
  fs.writeFileSync(path.join(output, 'build.log'), (result.stdout ?? '') + (result.stderr ?? ''));
  if (result.status !== 0) throw new Error('Native comparison compilation failed: ' + (result.error?.message ?? '') +
    '\n' + (result.stdout ?? '') + (result.stderr ?? ''));
  return executable;
};
