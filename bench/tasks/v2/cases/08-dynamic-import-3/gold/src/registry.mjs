export const plugins = {
  'xml': './plugins/reader-xml.mjs',
  tsv: './plugins/reader-tsv.mjs',
};

export async function loadReader(format) {
  const target = plugins[format];
  if (!target) throw new Error(`unknown format: ${format}`);
  const module = await import(target);
  return module.read;
}
