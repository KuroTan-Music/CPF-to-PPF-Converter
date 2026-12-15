// Browser equivalents of the three checks used by the shared format parser.
function ok(condition, message) {
  if (!condition) throw new Error(message);
}

export default {
  ok,
  equal(actual, expected, message) {
    ok(actual === expected, message);
  },
  match(value, pattern, message) {
    ok(pattern.test(value), message);
  },
};
