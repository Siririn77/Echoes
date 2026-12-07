export function read(text) {
  return text.split('\t').filter(Boolean);
}
