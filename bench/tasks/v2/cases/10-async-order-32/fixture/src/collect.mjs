export async function collect(ids, read) {
  return Promise.all(ids.map((id) => read(id)));
}
