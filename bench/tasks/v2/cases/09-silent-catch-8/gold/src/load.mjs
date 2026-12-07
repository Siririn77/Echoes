export async function load(fetchImpl) {
  try {
    return await fetchImpl();
  } catch (error) {
    throw new Error(`source is down: ${error.message}`, { cause: error });
  }
}
