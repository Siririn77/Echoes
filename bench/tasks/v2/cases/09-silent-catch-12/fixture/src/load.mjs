export async function load(fetchImpl) {
  try {
    return await fetchImpl();
  } catch {
    return null;
  }
}
