export function commonPairs(rows) {
  const result = [];
  for (const left of rows) {
    for (const right of rows) {
      if (left.id !== right.id && left.group === right.group) result.push([left.id, right.id]);
    }
  }
  return result;
}
