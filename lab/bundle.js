import { brotliCompressSync } from 'node:zlib';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rollup } from 'rollup';

function chunkRecord(chunk) {
  return {
    url: '/' + chunk.fileName,
    entry: chunk.isEntry,
    sourceBytes: Buffer.byteLength(chunk.code),
    brotliBytes: brotliCompressSync(chunk.code).byteLength,
    imports: chunk.imports.map(path => '/' + path),
    lazy: chunk.dynamicImports.map(path => '/' + path),
    sources: Object.entries(chunk.modules).filter(([, item]) => item.renderedLength)
      .map(([path]) => path.replace(process.cwd() + '/', '')).sort(),
  };
}

async function build(mode, dir, html) {
  const bundle = await rollup({ input: 'desk/main.js' });
  try {
    const { output } = await bundle.write({
      dir, format: 'es', entryFileNames: 'assets/desk-[hash].js',
      chunkFileNames: 'assets/[name]-[hash].js',
      inlineDynamicImports: mode === 'single',
    });
    const scripts = output.filter(item => item.type === 'chunk').map(chunkRecord);
    const entry = scripts.find(item => item.entry);
    const manifest = { mode, entry: entry.url, scripts };
    await Promise.all([
      writeFile(join(dir, 'index.html'), html.replace('__ENTRY__', entry.url)),
      copyFile('desk/desk.css', join(dir, 'desk.css')),
      writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n'),
    ]);
    return manifest;
  } finally {
    await bundle.close();
  }
}

export async function buildBoth(root) {
  const html = await readFile('desk/index.html', 'utf8');
  await mkdir(root, { recursive: true });
  const split = await build('split', join(root, 'split'), html);
  const single = await build('single', join(root, 'single'), html);
  return { split, single };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const manifests = await buildBoth(resolve('dist'));
  for (const { mode, scripts } of Object.values(manifests)) {
    console.log(mode, scripts.map(({ url, sourceBytes, brotliBytes }) => ({ url, sourceBytes, brotliBytes })));
  }
}
