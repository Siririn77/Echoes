export const plugins = {
  'json': './plugins/reader-json.mjs',
  tsv: './plugins/reader-tsv.mjs',
};

export async function loadReader(format) {
  const target = plugins[format];
  if (!target) throw new Error(`unknown format: ${format}`);
  const module = await import(target);
  return module.read;
}
