export async function collect(ids, read) {
  const result = [];
  for (const id of ids) result.push(await read(id));
  return result;
}
