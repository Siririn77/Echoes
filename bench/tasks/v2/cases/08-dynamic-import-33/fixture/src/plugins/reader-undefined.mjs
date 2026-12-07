export function read(text) {
  return text.split('\n').filter(Boolean);
}
